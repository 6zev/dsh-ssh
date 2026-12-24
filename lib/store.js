// Persistent store under $DSH_HOME/ssh/:
//   hosts.json   host definitions INCLUDING secrets (mode 0600)
//   jobs.json    offloaded-job records (survive dsh restart)
//   keys/<name>.key  pasted private keys (dir 0700, files 0600)
//   known_hosts  host keys pinned by this plugin
//   cm/          OpenSSH ControlMaster sockets
//   mounts/<name> default SSHFS mountpoints (workspace mounts)
//   workspaces.json  remote workspaces (host + remote dir bindings)
//   workspaces/<id>/ local placeholder dir per remote workspace (meta
//                    file binds a dsh session cwd to host+remotePath)
// Secrets never leave this module except into the ssh child process
// (key file path / askpass env). Every outward view is redacted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homedir } from 'node:os';

export function resolveDshHome(config = {}, env = process.env) {
  if (config.dshHome) return path.resolve(config.dshHome);
  const fromEnv = env.DSH_HOME;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.join(homedir(), '.dsh');
}

export const AUTH_METHODS = ['agent', 'keyPath', 'keyPaste', 'password'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/; // hostname / IPv4 / IPv6-ish, no shell chars
const USER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Remote workspace dir: absolute or ~/ only; leading dash = option injection. */
export function validateRemoteWorkspacePath(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (/[\0-\x1f\x7f]/.test(v)) throw new Error('remoteWorkspacePath contains control characters');
  if (v.startsWith('-')) throw new Error('remoteWorkspacePath must not start with "-"');
  if (!(v === '~' || v.startsWith('~/') || v.startsWith('/'))) {
    throw new Error('remoteWorkspacePath must be absolute (/...) or start with ~/');
  }
  if (v.includes(',')) throw new Error('remoteWorkspacePath must not contain commas');
  return v;
}

export function validateHostInput(input, { existing } = {}) {
  if (!input || typeof input !== 'object') throw new Error('host definition required');
  const name = String(input.name ?? existing?.name ?? '').trim();
  if (!NAME_RE.test(name)) throw new Error('name must be 1-64 chars: letters, digits, dot, dash, underscore');
  const host = String(input.host ?? existing?.host ?? '').trim();
  if (!HOST_RE.test(host)) throw new Error('host must be a hostname or IP without spaces or shell characters');
  const username = String(input.username ?? existing?.username ?? '').trim();
  if (!USER_RE.test(username)) throw new Error('username is required (letters, digits, dot, dash, underscore)');
  const portRaw = input.port ?? existing?.port ?? 22;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('port must be 1-65535');
  const auth = input.auth ?? existing?.auth ?? 'agent';
  if (!AUTH_METHODS.includes(auth)) throw new Error(`auth must be one of ${AUTH_METHODS.join('|')}`);
  const keyPath = String(input.keyPath ?? existing?.keyPath ?? '').trim();
  if (auth === 'keyPath' && !keyPath) throw new Error('keyPath is required for key-path auth');
  if (keyPath && /[\0\n]/.test(keyPath)) throw new Error('keyPath contains invalid characters');
  const defaultCwd = String(input.defaultCwd ?? existing?.defaultCwd ?? '').trim();
  if (/[\0\n]/.test(defaultCwd)) throw new Error('defaultCwd contains invalid characters');
  const remoteWorkspacePath = validateRemoteWorkspacePath(
    input.remoteWorkspacePath ?? existing?.remoteWorkspacePath ?? '');
  const mountpoint = String(input.mountpoint ?? existing?.mountpoint ?? '').trim();
  if (/[\0-\x1f\x7f]/.test(mountpoint)) throw new Error('mountpoint contains control characters');
  if (mountpoint && !(mountpoint.startsWith('/') || mountpoint === '~' || mountpoint.startsWith('~/')
    || /^[A-Za-z]:[\\/]/.test(mountpoint))) {
    throw new Error('mountpoint must be an absolute path (or ~/...)');
  }
  const tagsRaw = input.tags ?? existing?.tags ?? [];
  const tags = (Array.isArray(tagsRaw) ? tagsRaw : String(tagsRaw).split(','))
    .map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
    .map((t) => t.slice(0, 40));
  return {
    name,
    host,
    port,
    username,
    auth,
    keyPath: auth === 'keyPath' ? keyPath : '',
    defaultCwd,
    remoteWorkspacePath,
    mountpoint,
    autoMount: input.autoMount === undefined ? (existing?.autoMount ?? false) : input.autoMount === true,
    readOnly: input.readOnly === undefined ? (existing?.readOnly ?? false) : input.readOnly === true,
    tags,
    notes: String(input.notes ?? existing?.notes ?? '').slice(0, 500),
    enabled: input.enabled === undefined ? (existing?.enabled ?? true) : input.enabled === true,
    strictHostKeyChecking: ['accept-new', 'yes', 'no'].includes(input.strictHostKeyChecking)
      ? input.strictHostKeyChecking
      : (existing?.strictHostKeyChecking ?? undefined),
  };
}

/** Outward view: never carries password / pasted key material. */
export function redactHost(record) {
  if (!record) return undefined;
  const { password, keyPaste, ...rest } = record;
  return {
    ...rest,
    hasPassword: Boolean(password),
    hasPastedKey: Boolean(record.keyFile),
  };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, mode ? { mode } : undefined);
  if (mode) { try { fs.chmodSync(tmp, mode); } catch { /* best effort */ } }
  fs.renameSync(tmp, file);
  if (mode) { try { fs.chmodSync(file, mode); } catch { /* best effort */ } }
}

let counter = 0;
export function newId(prefix) {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

export class Store {
  constructor(config, env = process.env) {
    this.config = config;
    this.dshHome = resolveDshHome(config, env);
    this.dataDir = config.dataDir ? path.resolve(config.dataDir) : path.join(this.dshHome, 'ssh');
    this.hostsFile = path.join(this.dataDir, 'hosts.json');
    this.jobsFile = path.join(this.dataDir, 'jobs.json');
    this.keysDir = path.join(this.dataDir, 'keys');
    this.knownHostsFile = path.join(this.dataDir, 'known_hosts');
    this.controlDir = path.join(this.dataDir, 'cm');
    this.mountsDir = path.join(this.dataDir, 'mounts');
    this.workspacesFile = path.join(this.dataDir, 'workspaces.json');
    this.workspacesDir = path.join(this.dataDir, 'workspaces');
  }

  ensureDirs() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.controlDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.mountsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.workspacesDir, { recursive: true, mode: 0o700 });
    for (const dir of [this.dataDir, this.keysDir, this.controlDir, this.mountsDir, this.workspacesDir]) {
      try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    }
  }

  // ---- hosts ---------------------------------------------------------------
  #readHosts() {
    const data = readJson(this.hostsFile, { hosts: [] });
    return Array.isArray(data?.hosts) ? data.hosts : [];
  }

  #writeHosts(hosts) {
    this.ensureDirs();
    writeJsonAtomic(this.hostsFile, { hosts }, 0o600);
  }

  listHosts() {
    return this.#readHosts().map(redactHost);
  }

  /** Internal records WITH secrets (auto-mount). Never expose outward. */
  listHostRecords() {
    return this.#readHosts();
  }

  /** Internal record WITH secrets. Never return this to model/UI. */
  getHostRecord(name) {
    return this.#readHosts().find((h) => h.name === name);
  }

  requireHost(name) {
    const record = this.getHostRecord(String(name ?? ''));
    if (!record) {
      const known = this.#readHosts().map((h) => h.name).join(', ') || '(none configured)';
      throw new Error(`unknown SSH host "${name}". Configured: ${known}. Add hosts in Settings > SSH.`);
    }
    if (record.enabled === false) throw new Error(`SSH host "${record.name}" is disabled in Settings > SSH`);
    return record;
  }

  /**
   * Create or update. Secret fields: non-empty password/keyPaste replaces,
   * empty/omitted keeps the existing secret (so the UI never round-trips it).
   * clearPassword/clearKey explicitly wipe.
   */
  upsertHost(input) {
    const hosts = this.#readHosts();
    const existing = hosts.find((h) => h.name === String(input?.name ?? '').trim());
    const clean = validateHostInput(input, { existing });
    const now = new Date().toISOString();
    const record = {
      ...clean,
      keyFile: existing?.keyFile ?? '',
      workspaceId: existing?.workspaceId ?? '',
      password: existing?.password ?? '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (typeof input.password === 'string' && input.password.length > 0) {
      record.password = input.password;
    }
    if (input.clearPassword === true) record.password = '';
    if (typeof input.keyPaste === 'string' && input.keyPaste.trim().length > 0) {
      this.ensureDirs();
      const keyFile = path.join(this.keysDir, `${clean.name}.key`);
      const material = input.keyPaste.endsWith('\n') ? input.keyPaste : `${input.keyPaste}\n`;
      fs.writeFileSync(keyFile, material, { mode: 0o600 });
      try { fs.chmodSync(keyFile, 0o600); } catch { /* best effort */ }
      record.keyFile = keyFile;
    }
    if (input.clearKey === true && record.keyFile) {
      try { fs.unlinkSync(record.keyFile); } catch { /* already gone */ }
      record.keyFile = '';
    }
    if (clean.auth === 'keyPaste' && !record.keyFile) {
      throw new Error('pasted private key is required for key-paste auth');
    }
    if (clean.auth === 'password' && !record.password) {
      throw new Error('password is required for password auth');
    }
    const idx = hosts.findIndex((h) => h.name === clean.name);
    if (idx >= 0) hosts[idx] = record; else hosts.push(record);
    this.#writeHosts(hosts);
    return redactHost(record);
  }

  /** Patch internal state (e.g. workspaceId) without touching secrets/config. */
  updateHostState(name, patch) {
    const hosts = this.#readHosts();
    const record = hosts.find((h) => h.name === name);
    if (!record) return undefined;
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    this.#writeHosts(hosts);
    return redactHost(record);
  }

  deleteHost(name) {
    const hosts = this.#readHosts();
    const record = hosts.find((h) => h.name === name);
    if (!record) throw new Error(`unknown SSH host "${name}"`);
    if (record.keyFile) {
      try { fs.unlinkSync(record.keyFile); } catch { /* already gone */ }
    }
    this.#writeHosts(hosts.filter((h) => h.name !== name));
    return { deleted: name };
  }

  // ---- jobs ------------------------------------------------------------------
  #readJobs() {
    const data = readJson(this.jobsFile, { jobs: [] });
    return Array.isArray(data?.jobs) ? data.jobs : [];
  }

  #writeJobs(jobs) {
    this.ensureDirs();
    writeJsonAtomic(this.jobsFile, { jobs: jobs.slice(-200) }, 0o600);
  }

  addJob(job) {
    const jobs = this.#readJobs();
    jobs.push(job);
    this.#writeJobs(jobs);
    return job;
  }

  getJob(id) {
    return this.#readJobs().find((j) => j.id === id);
  }

  listJobs(hostName) {
    const jobs = this.#readJobs();
    return (hostName ? jobs.filter((j) => j.host === hostName) : jobs)
      .slice().reverse();
  }

  updateJob(id, patch) {
    const jobs = this.#readJobs();
    const job = jobs.find((j) => j.id === id);
    if (!job) return undefined;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.#writeJobs(jobs);
    return job;
  }

  // ---- remote workspaces -----------------------------------------------------
  // A remote workspace binds one SSH host + one remote directory. The
  // record carries no secrets (auth stays on the host record).
  #readWorkspaces() {
    const data = readJson(this.workspacesFile, { workspaces: [], activeId: '' });
    return {
      workspaces: Array.isArray(data?.workspaces) ? data.workspaces : [],
      activeId: typeof data?.activeId === 'string' ? data.activeId : '',
    };
  }

  #writeWorkspaces(state) {
    this.ensureDirs();
    writeJsonAtomic(this.workspacesFile, state, 0o600);
  }

  listWorkspaces() {
    const { workspaces, activeId } = this.#readWorkspaces();
    return workspaces.map((w) => ({ ...w, active: w.id === activeId }));
  }

  getWorkspace(idOrName) {
    const key = String(idOrName ?? '');
    return this.#readWorkspaces().workspaces.find((w) => w.id === key || w.name === key);
  }

  activeWorkspace() {
    const { workspaces, activeId } = this.#readWorkspaces();
    return workspaces.find((w) => w.id === activeId) ?? workspaces[workspaces.length - 1];
  }

  upsertWorkspace(input) {
    const name = String(input?.name ?? '').trim();
    if (!NAME_RE.test(name)) throw new Error('workspace name must be 1-64 chars: letters, digits, dot, dash, underscore');
    const host = String(input?.host ?? '').trim();
    if (!this.getHostRecord(host)) throw new Error(`unknown SSH host "${host}". Add hosts in Settings > SSH.`);
    const remotePath = validateRemoteWorkspacePath(input?.remotePath ?? '');
    if (!remotePath) throw new Error('remotePath is required (absolute /... or ~/...)');
    const state = this.#readWorkspaces();
    const existing = state.workspaces.find((w) => w.name === name);
    const now = new Date().toISOString();
    const record = {
      id: existing?.id ?? newId('ws'),
      name,
      host,
      remotePath,
      localDir: existing?.localDir ?? '',
      workspaceId: existing?.workspaceId ?? '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const idx = state.workspaces.findIndex((w) => w.name === name);
    if (idx >= 0) state.workspaces[idx] = record; else state.workspaces.push(record);
    if (!state.activeId) state.activeId = record.id;
    this.#writeWorkspaces(state);
    return { ...record, active: state.activeId === record.id };
  }

  updateWorkspaceState(id, patch) {
    const state = this.#readWorkspaces();
    const record = state.workspaces.find((w) => w.id === id);
    if (!record) return undefined;
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    this.#writeWorkspaces(state);
    return { ...record, active: state.activeId === record.id };
  }

  setActiveWorkspace(idOrName) {
    const state = this.#readWorkspaces();
    const record = state.workspaces.find((w) => w.id === idOrName || w.name === idOrName);
    if (!record) throw new Error(`unknown remote workspace "${idOrName}"`);
    state.activeId = record.id;
    this.#writeWorkspaces(state);
    return { ...record, active: true };
  }

  deleteWorkspace(idOrName) {
    const state = this.#readWorkspaces();
    const record = state.workspaces.find((w) => w.id === idOrName || w.name === idOrName);
    if (!record) throw new Error(`unknown remote workspace "${idOrName}"`);
    state.workspaces = state.workspaces.filter((w) => w.id !== record.id);
    if (state.activeId === record.id) {
      state.activeId = state.workspaces[state.workspaces.length - 1]?.id ?? '';
    }
    this.#writeWorkspaces(state);
    return record;
  }
}
