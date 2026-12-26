// Git clone support for the directory-flow picker (0.6.0): URL parsing,
// credential stripping, and managed clone jobs — local (spawned git on
// the dsh host) and remote (detached job on the SSH host, polled).
// Credentials are never accepted or stored: userinfo in http(s) URLs is
// stripped before use and flagged so the UI can warn; authentication
// falls back to the machine's git credential helpers / SSH keys.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { scrubSecrets, shquote } from './ssh.js';

/** Validate one new folder name (single segment, native-picker rules). */
export function validateFolderName(name) {
  const value = String(name ?? '');
  if (value.trim() === '') throw new Error('folder name is required');
  if (value !== value.trim()) throw new Error('folder name must not start or end with spaces');
  if (value === '.' || value === '..') throw new Error(`"${value}" is not a folder name`);
  if (/[/\\\0-\x1f\x7f]/.test(value)) {
    throw new Error('folder name must be a single name (no slashes or control characters)');
  }
  if (value.length > 200) throw new Error('folder name too long (max 200 chars)');
  return value;
}

/** Expand ~ and resolve a local parent directory. */
export function resolveLocalDir(input) {
  let path = String(input ?? '~').trim() || '~';
  if (path === '~') path = homedir();
  else if (path.startsWith('~/')) path = join(homedir(), path.slice(2));
  return resolve(path);
}

const SCP_LIKE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+):(.+)$/;

/**
 * Parse a clone URL. Accepts https/http/ssh/git/file URLs and scp-like
 * git@host:path. Returns { url (credential-free), name, hadCredentials,
 * protocol }. Throws with a clear message on anything else — notably
 * leading-dash option injection and embedded whitespace.
 */
export function parseCloneUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('repository URL is required');
  if (raw.startsWith('-')) throw new Error('repository URL must not start with "-"');
  if (/[\s\0-\x1f\x7f]/.test(raw)) throw new Error('repository URL must not contain spaces');
  let url = raw;
  let protocol;
  let hadCredentials = false;
  let pathPart;
  const scp = SCP_LIKE.exec(raw);
  if (scp && !raw.includes('://')) {
    protocol = 'ssh';
    pathPart = scp[3];
  } else {
    let parsed;
    try { parsed = new URL(raw); } catch {
      throw new Error('not a valid repository URL (use https://…, git@host:owner/repo, ssh://… or file://…)');
    }
    protocol = parsed.protocol.replace(':', '');
    if (!['https', 'http', 'ssh', 'git', 'file'].includes(protocol)) {
      throw new Error(`unsupported clone protocol "${protocol}" (https, ssh, git, file)`);
    }
    if ((protocol === 'https' || protocol === 'http') && (parsed.username || parsed.password)) {
      // Never carry tokens/passwords into argv, logs, or job records.
      hadCredentials = true;
      parsed.username = '';
      parsed.password = '';
      url = parsed.toString();
    }
    pathPart = parsed.pathname;
  }
  const name = deriveCloneName(pathPart);
  if (!name) throw new Error('could not derive a folder name from that URL — set one explicitly');
  return { url, name, hadCredentials, protocol };
}

/** Repo folder name from a URL path: last segment minus a .git suffix. */
export function deriveCloneName(pathPart) {
  const clean = String(pathPart ?? '').replace(/\/+$/, '');
  const last = clean.split('/').filter(Boolean).pop() ?? '';
  const name = last.replace(/\.git$/i, '');
  try { return validateFolderName(decodeURIComponent(name)); }
  catch { return ''; }
}

/** Redact any credentials still present in a URL for logs/errors. */
export function redactCloneUrl(text) {
  return scrubSecrets(String(text ?? ''))
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@');
}

export function validateBranch(branch) {
  const value = String(branch ?? '').trim();
  if (!value) return '';
  if (value.startsWith('-') || value.includes('..') || /[\s~^:?*[\\\0-\x1f\x7f]/.test(value)
    || value.endsWith('/') || value.endsWith('.lock')) {
    throw new Error(`invalid branch name "${value}"`);
  }
  return value;
}

function cloneArgs({ url, name, branch, shallow }) {
  const args = ['clone', '--progress'];
  if (branch) args.push('--branch', branch);
  if (shallow) args.push('--depth', '1');
  args.push('--', url, name);
  return args;
}

function authHint(log) {
  if (/authentication failed|permission denied|403|401|could not read username|terminal prompts disabled/i.test(log)) {
    return ' Authentication failed — the clone uses this machine\'s git credentials / SSH keys; '
      + 'tokens embedded in the URL are stripped and never stored.';
  }
  if (/repository not found|does not exist|not found/i.test(log)) {
    return ' Repository not found (or no access with the configured credentials).';
  }
  return '';
}

let cloneSeq = 0;

/**
 * Managed clone jobs for the picker dialog. Local clones are spawned
 * git processes; remote clones are detached SSH jobs (runner.jobStart)
 * polled through jobStatus/jobLogs, so they honour ProxyJump and the
 * host-key trust gate exactly like ssh_exec.
 */
export class CloneManager {
  constructor({ runner, gitBin = process.env.DSH_SSH_GIT_BIN || 'git' } = {}) {
    this.runner = runner;
    this.gitBin = gitBin;
    this.jobs = new Map();
  }

  #public(job) {
    const { child, record, remoteJob, ...rest } = job;
    return { ...rest, log: redactCloneUrl(job.log ?? '').split('\n').slice(-40).join('\n') };
  }

  async start({ kind, hostRecord, parentPath, url, name, branch, shallow } = {}) {
    const parsed = parseCloneUrl(url);
    const folder = validateFolderName(name ? String(name).trim() : parsed.name);
    const cleanBranch = validateBranch(branch);
    const id = `clone-${Date.now().toString(36)}-${++cloneSeq}`;
    const base = {
      id, kind, status: 'running',
      url: redactCloneUrl(parsed.url), hadCredentials: parsed.hadCredentials,
      name: folder, branch: cleanBranch, shallow: shallow === true,
      parentPath: String(parentPath ?? ''), log: '',
      startedAt: new Date().toISOString(),
    };
    if (kind === 'remote') return this.#startRemote(base, hostRecord, parsed);
    if (kind !== 'local') throw new Error(`unknown clone kind "${kind}" (local|remote)`);
    return this.#startLocal(base, parsed);
  }

  #startLocal(base, parsed) {
    const parent = resolveLocalDir(base.parentPath || '~');
    let info;
    try { info = statSync(parent); } catch { throw new Error(`parent folder does not exist: ${parent}`); }
    if (!info.isDirectory()) throw new Error(`not a directory: ${parent}`);
    const targetPath = join(parent, base.name);
    if (existsSync(targetPath)) {
      throw new Error(`target already exists: ${targetPath} — pick another folder name`);
    }
    const job = { ...base, parentPath: parent, targetPath };
    const child = spawn(this.gitBin, cloneArgs({ ...base, url: parsed.url }), {
      cwd: parent, detached: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.child = child;
    const append = (chunk) => {
      job.log = `${job.log}${chunk.toString('utf8')}`.slice(-16384);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => {
      job.status = 'failed';
      job.exitCode = -1;
      job.error = `could not run git (${error.message}) — is git installed on the dsh host?`;
      job.finishedAt = new Date().toISOString();
    });
    child.on('close', (code) => {
      if (job.status === 'cancelled') return;
      job.exitCode = code ?? -1;
      job.finishedAt = new Date().toISOString();
      if (code === 0) job.status = 'done';
      else {
        job.status = 'failed';
        job.error = `git clone failed (exit ${code}).${authHint(job.log)}`;
      }
    });
    this.jobs.set(job.id, job);
    return this.#public(job);
  }

  async #startRemote(base, record, parsed) {
    if (!record) throw new Error('remote clone needs a host');
    if (!this.runner) throw new Error('remote clone unavailable in this build');
    const parent = String(base.parentPath ?? '~').trim() || '~';
    if (/[\0-\x1f\x7f]/.test(parent) || parent.startsWith('-')) throw new Error('invalid remote parent path');
    // Target-exists + parent check up front (also enforces trust/jump).
    const probe = [
      `p=${shquote(parent)}`,
      'case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#\\~/};; esac',
      '[ -d "$p" ] || { echo "dsh-ssh: parent not a directory: $p" >&2; exit 44; }',
      `if [ -e "$p"/${shquote(base.name)} ]; then echo "dsh-ssh: target exists" >&2; exit 45; fi`,
      'printf \'DSHSSH parent=%s\\n\' "$(cd -- "$p" && pwd -P)"',
    ].join('\n');
    const checked = await this.runner.execScript(record, `sh -c ${shquote(`set -u\n${probe}`)} dsh-ssh-clone-check`, {
      timeoutSeconds: 30,
    });
    if (checked.exitCode === 45) {
      throw new Error(`target already exists on ${record.name}: ${parent.replace(/\/$/, '')}/${base.name} — pick another folder name`);
    }
    if (checked.exitCode === 44) throw new Error(`parent folder does not exist on ${record.name}: ${parent}`);
    if (checked.exitCode !== 0) {
      throw new Error(`clone check failed on ${record.name} (exit ${checked.exitCode}): ${redactCloneUrl((checked.stderr || '').trim()).slice(0, 300)}`);
    }
    const parentAbs = /^DSHSSH parent=(.*)$/m.exec(checked.stdout)?.[1] ?? parent;
    const args = cloneArgs({ ...base, url: parsed.url }).map(shquote).join(' ');
    const command = `GIT_TERMINAL_PROMPT=0 git ${args}`;
    const remoteJob = await this.runner.jobStart(record, command, {
      cwd: parentAbs, label: `clone ${base.name}`,
    });
    const job = {
      ...base, parentPath: parentAbs, targetPath: `${parentAbs.replace(/\/$/, '')}/${base.name}`,
      host: record.name, hostId: record.id, record, remoteJob,
    };
    this.jobs.set(job.id, job);
    return this.#public(job);
  }

  async status(id) {
    const job = this.jobs.get(String(id ?? ''));
    if (!job) throw new Error(`unknown clone job "${id}"`);
    if (job.kind === 'remote' && job.status === 'running') {
      const [status, logs] = await Promise.all([
        this.runner.jobStatus(job.record, job.remoteJob),
        this.runner.jobLogs(job.record, job.remoteJob, 60),
      ]);
      job.log = logs.log ?? job.log;
      if (status.status === 'finished') {
        job.exitCode = status.exitCode ?? -1;
        job.finishedAt = new Date().toISOString();
        if (job.exitCode === 0) job.status = 'done';
        else {
          job.status = 'failed';
          job.error = `git clone failed on ${job.host} (exit ${job.exitCode}).${authHint(job.log)}`;
        }
      } else if (status.status === 'dead' || status.status === 'missing') {
        job.status = 'failed';
        job.error = `clone job ${status.status} on ${job.host} — see log tail`;
        job.finishedAt = new Date().toISOString();
      }
    }
    return this.#public(job);
  }

  async cancel(id) {
    const job = this.jobs.get(String(id ?? ''));
    if (!job) throw new Error(`unknown clone job "${id}"`);
    if (job.status !== 'running') return this.#public(job);
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
    if (job.kind === 'local' && job.child) {
      try { process.kill(-job.child.pid, 'SIGTERM'); }
      catch { try { job.child.kill('SIGTERM'); } catch { /* already gone */ } }
    } else if (job.kind === 'remote') {
      await this.runner.jobKill(job.record, job.remoteJob, 'TERM').catch(() => {});
    }
    return this.#public(job);
  }
}
