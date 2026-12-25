// OpenSSH client wrapper. Everything runs the system ssh/scp binaries
// via child_process with argument arrays — host/user/port are never
// interpolated into a local shell string. The remote command IS a shell
// command by design (that's the tool's job); values the plugin itself
// splices into it (cwd, job paths) are single-quote escaped.
//
// ProxyJump (0.5.0): a host may name another configured host as its
// jump host, chains included. `-J` cannot carry per-hop user/port/key/
// password, so chains run through a generated OpenSSH config file
// ($DSH_HOME/ssh/ssh-config-<hash>.conf, 0600, no secrets): one Host
// block per hop with its own auth + host-key policy, linked by
// ProxyJump, addressed by alias `dsh-ssh-<id>`. Direct hosts keep the
// plain argv path unchanged.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId } from './store.js';
import {
  hostKeyName, hostKeyPolicyFor, strictValueFor, parseKnownHosts,
  primaryEntry, trustedEntries, trustedFingerprint,
  trustScannedKeys, removeTrustedKeys,
} from './hostkey.js';

export function shquote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Quote a value for a generated OpenSSH config file. Paths with
 * spaces (e.g. IdentityFile "/tmp/my keys/id") break unquoted;
 * OpenSSH config syntax accepts double-quoted arguments.
 */
export function quoteConfigValue(value) {
  const text = String(value ?? '');
  if (!/[\s"\\]/.test(text)) return text;
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Remote `cd` for a configured dir; `~` must expand on the remote. */
export function remoteCd(dir) {
  const value = String(dir ?? '');
  if (value === '~') return 'cd -- "$HOME"';
  if (value.startsWith('~/')) return `cd -- "$HOME"/${shquote(value.slice(2))}`;
  return `cd -- ${shquote(value)}`;
}

export function capOutput(text, maxBytes) {
  const buf = Buffer.from(String(text ?? ''), 'utf8');
  if (buf.length <= maxBytes) return { text: buf.toString('utf8'), truncated: false, bytes: buf.length };
  const headBytes = Math.floor(maxBytes * 0.4);
  const tailBytes = maxBytes - headBytes;
  const head = buf.subarray(0, headBytes).toString('utf8');
  const tail = buf.subarray(buf.length - tailBytes).toString('utf8');
  return {
    text: `${head}\n…[truncated ${buf.length - maxBytes} of ${buf.length} bytes]…\n${tail}`,
    truncated: true,
    bytes: buf.length,
  };
}

/** Scrub anything secret-shaped before text reaches model/UI/logs. */
export function scrubSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]');
  return out;
}

export class SshRunner {
  constructor(store, config, env = process.env) {
    this.store = store;
    this.config = config;
    this.env = env;
    this.sshBinary = config.sshBinary || env.DSH_SSH_BINARY || 'ssh';
    this.scpBinary = config.scpBinary || env.DSH_SCP_BINARY || 'scp';
    this.keyscanBinary = config.sshKeyscanBinary || env.DSH_SSH_KEYSCAN_BINARY || 'ssh-keyscan';
  }

  /** Jump chain in traversal order [outermost hop, ..., target]. */
  chainOf(record) {
    return this.store.jumpChain(record);
  }

  #secretsOf(record) {
    try {
      return this.chainOf(record).map((h) => h.password).filter(Boolean);
    } catch {
      return [record?.password].filter(Boolean);
    }
  }

  #askpassEnv(record, { alias } = {}) {
    // Password auth without sshpass: OpenSSH >= 8.4 honours
    // SSH_ASKPASS_REQUIRE=force. The helper echoes the password from the
    // child env only — it never appears in argv or on disk. With a jump
    // chain each hop may have its own password: ssh invokes the helper
    // with the prompt ("user@host's password: ") as $1, and the helper
    // looks the destination up in a JSON map passed via env.
    const chain = this.chainOf(record);
    const passwords = chain.filter((h) => h.auth === 'password' && h.password);
    if (!passwords.length) return undefined;
    this.store.ensureDirs();
    const helper = path.join(this.store.dataDir, 'askpass.sh');
    const script = [
      '#!/bin/sh',
      'if [ -n "$DSH_SSH_ASKPASS_MAP" ]; then',
      '  exec node -e \'',
      '    const fs = require("node:fs");',
      '    const { execFileSync } = require("node:child_process");',
      '    const map = JSON.parse(process.env.DSH_SSH_ASKPASS_MAP || "{}");',
      '    const prompt = process.argv[1] || "";',
      '    const dest = (prompt.match(/([^\\s@]+@[^\\s]+?)\\x27s password/) || [])[1] || "";',
      '    const host = dest.split("@").pop() || "";',
      '    // The prompt carries no port, so two hops with the same',
      '    // user@host on different ports are indistinguishable by',
      '    // prompt alone. The parent ssh process cmdline carries the',
      '    // hop alias (dsh-ssh-<id>) — that is the unique identity.',
      '    let parentCmd = "";',
      '    try { parentCmd = fs.readFileSync("/proc/" + process.ppid + "/cmdline", "utf8"); } catch {}',
      '    if (!parentCmd) {',
      '      try { parentCmd = execFileSync("ps", ["-o", "command=", "-p", String(process.ppid)], { encoding: "utf8" }); } catch {}',
      '    }',
      '    const alias = (parentCmd.match(/dsh-ssh-[A-Za-z0-9_-]+/g) || [])',
      '      .find((a) => Object.hasOwn(map, a));',
      '    process.stdout.write((alias && map[alias]) || map[dest] || map[host] || map["*"] || "");',
      '  \' "$1"',
      'fi',
      'printf %s "$DSH_SSH_ASKPASS_PASSWORD"',
      '',
    ].join('\n');
    let current = '';
    try { current = fs.readFileSync(helper, 'utf8'); } catch { /* new */ }
    if (current !== script) {
      fs.writeFileSync(helper, script, { mode: 0o700 });
      try { fs.chmodSync(helper, 0o700); } catch { /* best effort */ }
    }
    const map = {};
    for (const hop of passwords) {
      // Primary key: the hop alias, matched against the parent ssh
      // cmdline by the helper (unique even for same user@host on
      // different ports). Prompt keys only when unambiguous.
      map[this.aliasFor(hop)] = hop.password;
    }
    const destCounts = {};
    const hostCounts = {};
    for (const hop of passwords) {
      const dest = `${hop.username}@${hop.host}`;
      destCounts[dest] = (destCounts[dest] ?? 0) + 1;
      hostCounts[hop.host] = (hostCounts[hop.host] ?? 0) + 1;
    }
    for (const hop of passwords) {
      const dest = `${hop.username}@${hop.host}`;
      if (destCounts[dest] === 1) map[dest] = hop.password;
      if (hostCounts[hop.host] === 1) map[hop.host] = hop.password;
    }
    if (passwords.length === 1) map['*'] = passwords[0].password;
    // A forced destination alias (tunnels) replaces the target hop's
    // alias in argv/config, so map it to the target's password too.
    if (alias && record.auth === 'password' && record.password) {
      map[alias] = record.password;
    }
    return {
      SSH_ASKPASS: helper,
      SSH_ASKPASS_REQUIRE: 'force',
      DSH_SSH_ASKPASS_PASSWORD: record.password ?? '',
      DSH_SSH_ASKPASS_MAP: JSON.stringify(map),
      DISPLAY: this.env.DISPLAY || ':0',
    };
  }

  /** Config alias for a host record (safe: id is slug+hash). */
  aliasFor(record) {
    return `dsh-ssh-${record.id ?? record.name}`;
  }

  /**
   * Generated OpenSSH config for a jump chain (or a forced alias, used
   * by tunnels so the process cmdline carries a tunnel marker).
   * One Host block per hop: own HostName/Port/User/auth/host-key
   * policy, HostKeyAlias pinned to the known_hosts lookup name, and
   * ProxyJump to the previous hop. No secrets in the file (0600);
   * passwords ride the askpass env. Deterministic name = hash of the
   * chain definition; stale files are pruned after a week.
   */
  configFileFor(record, { alias } = {}) {
    const chain = this.chainOf(record);
    const cfg = this.config;
    const blocks = chain.map((hop, index) => {
      const isTarget = index === chain.length - 1;
      const hopAlias = isTarget && alias ? alias : this.aliasFor(hop);
      const lines = [
        `Host ${hopAlias}`,
        `  HostName ${hop.host}`,
        `  Port ${hop.port}`,
        `  User ${hop.username}`,
        `  HostKeyAlias ${hostKeyName(hop)}`,
        `  StrictHostKeyChecking ${strictValueFor(hop, cfg)}`,
        `  UserKnownHostsFile ${quoteConfigValue(this.store.knownHostsFile)}`,
        `  ConnectTimeout ${cfg.connectTimeoutSeconds}`,
        '  ServerAliveInterval 15',
        '  ServerAliveCountMax 4',
      ];
      if (hop.auth === 'password') {
        lines.push('  PreferredAuthentications password,keyboard-interactive',
          '  PubkeyAuthentication no');
      } else {
        lines.push('  BatchMode yes');
      }
      if (hop.auth === 'keyPath' && hop.keyPath) {
        lines.push(`  IdentityFile ${quoteConfigValue(hop.keyPath)}`, '  IdentitiesOnly yes');
      }
      if (hop.auth === 'keyPaste' && hop.keyFile) {
        lines.push(`  IdentityFile ${quoteConfigValue(hop.keyFile)}`, '  IdentitiesOnly yes');
      }
      if (index > 0) lines.push(`  ProxyJump ${this.aliasFor(chain[index - 1])}`);
      return lines.join('\n');
    });
    const text = `# Generated by dsh-ssh — ProxyJump chain for "${record.name}". Do not edit.\n`
      + `${blocks.join('\n\n')}\n`;
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    this.store.ensureDirs();
    const file = path.join(this.store.dataDir, `ssh-config-${hash}.conf`);
    let current = '';
    try { current = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
    if (current !== text) {
      fs.writeFileSync(file, text, { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    }
    // Rotate: drop generated configs untouched for a week.
    try {
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
      for (const name of fs.readdirSync(this.store.dataDir)) {
        if (!/^ssh-config-[0-9a-f]+\.conf$/.test(name)) continue;
        const candidate = path.join(this.store.dataDir, name);
        if (candidate !== file && fs.statSync(candidate).mtimeMs < cutoff) {
          fs.unlinkSync(candidate);
        }
      }
    } catch { /* rotation is best effort */ }
    return file;
  }

  /**
   * Common ssh/scp options for a host record. portFlag: '-p' ssh,
   * '-P' scp. Jump chains (or a forced alias) go through the
   * generated config; direct hosts keep plain argv.
   */
  connectionArgs(record, portFlag = '-p', { alias, reuse = true } = {}) {
    const cfg = this.config;
    const chain = this.chainOf(record);
    if (chain.length > 1 || alias) {
      const args = [
        '-F', this.configFileFor(record, { alias }),
        '-o', `ConnectTimeout=${cfg.connectTimeoutSeconds}`,
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=4',
      ];
      if (reuse && cfg.connectionReuse && process.platform !== 'win32' && portFlag === '-p') {
        this.store.ensureDirs();
        const key = crypto.createHash('sha256')
          .update(chain.map((h) => `${h.username}@${h.host}:${h.port}`).join('>'))
          .digest('hex').slice(0, 16);
        args.push(
          '-o', 'ControlMaster=auto',
          '-o', `ControlPath=${path.join(this.store.controlDir, key)}`,
          '-o', 'ControlPersist=60',
        );
      }
      return args;
    }
    const args = [
      portFlag, String(record.port),
      '-o', `ConnectTimeout=${cfg.connectTimeoutSeconds}`,
      '-o', `StrictHostKeyChecking=${strictValueFor(record, cfg)}`,
      '-o', `UserKnownHostsFile=${this.store.knownHostsFile}`,
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4',
    ];
    if (record.auth === 'password') {
      args.push('-o', 'PreferredAuthentications=password,keyboard-interactive', '-o', 'PubkeyAuthentication=no');
    } else {
      args.push('-o', 'BatchMode=yes');
    }
    if (record.auth === 'keyPath' && record.keyPath) {
      args.push('-i', record.keyPath, '-o', 'IdentitiesOnly=yes');
    }
    if (record.auth === 'keyPaste' && record.keyFile) {
      args.push('-i', record.keyFile, '-o', 'IdentitiesOnly=yes');
    }
    if (reuse && cfg.connectionReuse && process.platform !== 'win32' && portFlag === '-p') {
      this.store.ensureDirs();
      const key = crypto.createHash('sha256')
        .update(`${record.username}@${record.host}:${record.port}`).digest('hex').slice(0, 16);
      args.push(
        '-o', 'ControlMaster=auto',
        '-o', `ControlPath=${path.join(this.store.controlDir, key)}`,
        '-o', 'ControlPersist=60',
      );
    }
    return args;
  }

  destination(record, alias) {
    if (alias || this.chainOf(record).length > 1) return alias ?? this.aliasFor(record);
    return `${record.username}@${record.host}`;
  }

  // ---- host-key trust ---------------------------------------------------------
  /**
   * Fetch the server's current host keys (no auth). Direct hosts use
   * ssh-keyscan. A host behind a jump chain is usually unreachable
   * directly, so its key is fetched through the chain: ssh with
   * accept-new into a throwaway known_hosts — authentication is
   * expected to fail, the pinned key in the temp file is the point.
   * Earlier hops must already be trusted (prompt policy) and able to
   * authenticate; the walk in testConnection guarantees the order.
   */
  async fetchHostKeys(record) {
    const chain = this.chainOf(record);
    if (chain.length > 1) return this.#fetchHostKeysViaChain(record, chain);
    const args = ['-p', String(record.port), '-T', String(this.config.connectTimeoutSeconds), record.host];
    let result;
    try {
      result = await this.run(this.keyscanBinary, args, {
        timeoutMs: (this.config.connectTimeoutSeconds + 5) * 1000,
      });
    } catch (error) {
      if (/not found/.test(error.message)) {
        throw new Error('ssh-keyscan binary not found on the dsh host — install OpenSSH client (openssh-client) to verify host fingerprints');
      }
      throw error;
    }
    const entries = parseKnownHosts(result.stdout).filter((e) => !e.opaque);
    if (!entries.length) {
      throw new Error(
        `could not fetch host key from ${record.host}:${record.port} `
        + `(ssh-keyscan exit ${result.exitCode}): ${(result.stderr || '').trim().slice(0, 200) || 'no key returned — is the host reachable?'}`,
      );
    }
    return entries;
  }

  async #fetchHostKeysViaChain(record, chain) {
    for (const hop of chain.slice(0, -1)) this.assertHostKeyTrusted(hop);
    this.store.ensureDirs();
    const tmpKnownHosts = path.join(
      this.store.dataDir, `.keyscan-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
    try {
      const args = [
        ...this.connectionArgs(record, '-p', { reuse: false }),
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${tmpKnownHosts}`,
        '-o', 'BatchMode=yes',
        '-o', 'PreferredAuthentications=none',
        this.destination(record),
        'exit',
      ];
      const result = await this.run(this.sshBinary, args, {
        timeoutMs: (this.config.connectTimeoutSeconds + 15) * 1000,
        extraEnv: this.#envFor(record),
        secrets: this.#secretsOf(record),
      });
      let entries = [];
      try {
        entries = parseKnownHosts(fs.readFileSync(tmpKnownHosts, 'utf8'))
          .filter((e) => !e.opaque
            && (e.names.includes(hostKeyName(record))
              || e.names.includes(this.aliasFor(record))));
      } catch { entries = []; }
      if (!entries.length) {
        throw new Error(
          `could not fetch host key for "${record.name}" through jump chain `
          + `${chain.map((h) => h.name).join(' -> ')}: `
          + `${(result.stderr || '').trim().slice(0, 300) || 'no key returned — check jump host auth/reachability'}`,
        );
      }
      return entries;
    } finally {
      try { fs.unlinkSync(tmpKnownHosts); } catch { /* already gone */ }
    }
  }

  /**
   * Trust state without connecting: trusted fingerprint (from the
   * plugin known_hosts) plus, when fetch=true, the fingerprint the
   * server presents now. state: trusted | untrusted | changed.
   */
  async hostKeyStatus(record, { fetch = false } = {}) {
    const trusted = primaryEntry(trustedEntries(this.store.knownHostsFile, record));
    const base = {
      host: record.name,
      policy: hostKeyPolicyFor(record, this.config),
      trustedFingerprint: trusted?.fingerprint,
      trustedKeyType: trusted?.keyType,
    };
    if (!fetch) return { ...base, state: trusted ? 'trusted' : 'untrusted' };
    const scanned = await this.fetchHostKeys(record);
    const current = primaryEntry(scanned);
    const sameKey = trusted
      && scanned.some((e) => e.keyType === trusted.keyType && e.blob === trusted.blob);
    return {
      ...base,
      state: !trusted ? 'untrusted' : sameKey ? 'trusted' : 'changed',
      currentFingerprint: current?.fingerprint,
      currentKeyType: current?.keyType,
      scannedTypes: scanned.map((e) => e.keyType),
    };
  }

  /** Explicit user trust: pin the currently presented keys. */
  async trustHostKey(record) {
    const scanned = await this.fetchHostKeys(record);
    this.store.ensureDirs();
    const primary = trustScannedKeys(this.store.knownHostsFile, record, scanned);
    const trustedAt = new Date().toISOString();
    this.store.updateHostState(record.id ?? record.name, {
      hostKeyFingerprint: primary?.fingerprint ?? '',
      hostKeyType: primary?.keyType ?? '',
      hostKeyTrustedAt: trustedAt,
    });
    return {
      host: record.name, state: 'trusted',
      fingerprint: primary?.fingerprint, keyType: primary?.keyType, trustedAt,
    };
  }

  /** Explicit reset: forget the pinned key (next connect re-trusts). */
  resetHostKey(record) {
    this.store.ensureDirs();
    const removed = removeTrustedKeys(this.store.knownHostsFile, record);
    this.store.updateHostState(record.id ?? record.name, {
      hostKeyFingerprint: '', hostKeyType: '', hostKeyTrustedAt: '',
    });
    return { host: record.name, state: 'untrusted', removed };
  }

  /**
   * Gate every real connection under policy=prompt: no pinned key,
   * no connection — the user confirms the fingerprint in Settings
   * first. Agent tools therefore never silently accept a first key.
   */
  assertHostKeyTrusted(record) {
    const chain = this.chainOf(record);
    for (const hop of chain) {
      if (hostKeyPolicyFor(hop, this.config) !== 'prompt') continue;
      if (trustedEntries(this.store.knownHostsFile, hop).length) continue;
      const via = chain.length > 1
        ? ` (hop in chain ${chain.map((h) => h.name).join(' -> ')})` : '';
      throw new Error(
        `host key for "${hop.name}" (${hostKeyName(hop)})${via} is not trusted yet. `
        + 'Open Settings > SSH, click Test, and confirm the SHA256 fingerprint '
        + 'before the agent can use this host.',
      );
    }
  }

  /** Turn ssh's changed-key banner into an actionable message. */
  async #annotateHostKeyFailure(record, result) {
    const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
    if (!/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/.test(text)) {
      return result;
    }
    const trusted = trustedFingerprint(this.store.knownHostsFile, record);
    let current;
    try { current = primaryEntry(await this.fetchHostKeys(record))?.fingerprint; }
    catch { current = undefined; }
    const note = [
      `dsh-ssh: host key verification failed for "${record.name}" (${hostKeyName(record)}).`,
      trusted ? `Trusted fingerprint: ${trusted}` : 'No trusted fingerprint on file.',
      current ? `Server now presents: ${current}` : 'Could not fetch the current key.',
      'If the server was legitimately rebuilt/rekeyed, use "Reset host key" in Settings > SSH, then Test and confirm the new fingerprint. Otherwise treat this as a possible man-in-the-middle and do not connect.',
    ].join(' ');
    return { ...result, stderr: `${result.stderr ? `${result.stderr.trim()}\n` : ''}${note}` };
  }

  /**
   * Spawn a binary, collect capped output, enforce timeout.
   * Resolves {exitCode, stdout, stderr, timedOut, durationMs} — never
   * rejects for non-zero exit; rejects only for spawn failure (missing
   * binary) with a clear message.
   */
  run(binary, args, { timeoutMs, input, extraEnv, secrets, collectBytes, exactStdout = false } = {}) {
    const maxBytes = this.config.maxOutputBytes;
    const keepLimit = Math.max(maxBytes * 2, Number(collectBytes) || 0);
    return new Promise((resolve, reject) => {
      const started = Date.now();
      let child;
      try {
        child = spawn(binary, args, {
          env: { ...this.env, ...(extraEnv ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(new Error(`cannot run ${binary}: ${error.message}`));
        return;
      }
      const outChunks = [];
      const errChunks = [];
      let outBytes = 0;
      let errBytes = 0;
      const keep = keepLimit; // cap at render; bound memory here
      child.stdout.on('data', (chunk) => {
        if (outBytes < keep) { outChunks.push(chunk); outBytes += chunk.length; }
      });
      child.stderr.on('data', (chunk) => {
        if (errBytes < keep) { errChunks.push(chunk); errBytes += chunk.length; }
      });
      let timedOut = false;
      let killTimer;
      const timer = timeoutMs
        ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
          killTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
          killTimer.unref?.();
        }, timeoutMs)
        : undefined;
      timer?.unref?.();
      child.on('error', (error) => {
        clearTimeout(timer);
        clearTimeout(killTimer);
        if (error.code === 'ENOENT') {
          reject(new Error(`"${binary}" binary not found on the dsh host — install OpenSSH client (openssh-client) or set sshBinary in plugin config`));
        } else {
          reject(new Error(`cannot run ${binary}: ${error.message}`));
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        clearTimeout(killTimer);
        const rawStdout = scrubSecrets(Buffer.concat(outChunks).toString('utf8'), secrets);
        const stdout = exactStdout
          ? { text: rawStdout, truncated: outBytes > keepLimit, bytes: outBytes }
          : capOutput(rawStdout, maxBytes);
        const stderr = capOutput(scrubSecrets(Buffer.concat(errChunks).toString('utf8'), secrets), maxBytes);
        resolve({
          exitCode: timedOut ? null : code,
          timedOut,
          stdout: stdout.text,
          stderr: stderr.text,
          truncated: stdout.truncated || stderr.truncated,
          durationMs: Date.now() - started,
        });
      });
      if (input !== undefined) child.stdin.end(input);
      else child.stdin.end();
    });
  }

  /** For lib/mount.js: same askpass/secret handling as ssh/scp. */
  envFor(record, options) { return this.#envFor(record, options); }
  secretsOf(record) { return this.#secretsOf(record); }

  #envFor(record, options) {
    return this.#askpassEnv(record, options);
  }

  /** Run one remote shell command. Returns run() result + host echo. */
  async exec(record, command, { cwd, timeoutSeconds } = {}) {
    this.assertHostKeyTrusted(record);
    if (!command || !String(command).trim()) throw new Error('command is required');
    const timeout = Math.min(
      Math.max(1, Number(timeoutSeconds) || this.config.defaultTimeoutSeconds),
      this.config.maxTimeoutSeconds,
    );
    const workdir = cwd || record.defaultCwd || '';
    const remote = workdir
      ? `${remoteCd(workdir)} && { ${command}\n}`
      : String(command);
    const args = [...this.connectionArgs(record), this.destination(record), remote];
    const raw = await this.run(this.sshBinary, args, {
      timeoutMs: timeout * 1000,
      extraEnv: this.#envFor(record),
      secrets: this.#secretsOf(record),
    });
    const result = await this.#annotateHostKeyFailure(record, raw);
    return { host: record.name, command: String(command), cwd: workdir || undefined, timeoutSeconds: timeout, ...result };
  }

  /**
   * Run a plugin-generated POSIX sh script on the remote, optionally
   * feeding stdin (e.g. base64 file content) and collecting exact,
   * un-truncated stdout up to collectBytes. Used by lib/workspace.js;
   * callers embed only shquote()d literals in the script.
   */
  async execScript(record, script, { input, timeoutSeconds = 60, collectBytes } = {}) {
    this.assertHostKeyTrusted(record);
    const timeout = Math.min(
      Math.max(1, Number(timeoutSeconds) || 60),
      this.config.maxTimeoutSeconds,
    );
    const args = [...this.connectionArgs(record), this.destination(record), String(script)];
    const raw = await this.run(this.sshBinary, args, {
      timeoutMs: timeout * 1000,
      input,
      extraEnv: this.#envFor(record),
      secrets: this.#secretsOf(record),
      collectBytes: collectBytes ?? this.config.maxOutputBytes * 4,
      exactStdout: true,
    });
    const result = await this.#annotateHostKeyFailure(record, raw);
    return { host: record.name, timeoutSeconds: timeout, ...result };
  }

  async testConnection(record) {
    // Walk the jump chain in traversal order: every hop's fingerprint
    // is confirmed before the next hop is even contacted. First
    // untrusted/changed hop stops the walk and names itself.
    const chain = this.chainOf(record);
    for (const hop of chain) {
      if (hostKeyPolicyFor(hop, this.config) !== 'prompt') continue;
      const status = await this.hostKeyStatus(hop, { fetch: true });
      const chainInfo = chain.length > 1
        ? { chain: chain.map((h) => h.name), trustHost: { id: hop.id, name: hop.name } }
        : {};
      if (status.state === 'untrusted') {
        return {
          host: record.name, ok: false, needsTrust: true, ...chainInfo,
          fingerprint: status.currentFingerprint, keyType: status.currentKeyType,
          detail: `new host key for "${hop.name}" ${status.currentKeyType} ${status.currentFingerprint} — confirm trust to continue`,
          durationMs: 0,
        };
      }
      if (status.state === 'changed') {
        return {
          host: record.name, ok: false, needsReset: true, ...chainInfo,
          fingerprint: status.currentFingerprint, keyType: status.currentKeyType,
          trustedFingerprint: status.trustedFingerprint,
          detail: `host key CHANGED for "${hop.name}": trusted ${status.trustedFingerprint}, server now presents ${status.currentFingerprint}`,
          durationMs: 0,
        };
      }
    }
    // One round-trip health probe: hostname, uname, free disk on $HOME.
    const probe = [
      'printf "dsh-ssh-ok %s\\n" "$(hostname)"',
      'printf "uname=%s\\n" "$(uname -srm 2>/dev/null)"',
      'printf "disk=%s\\n" "$(df -h "$HOME" 2>/dev/null | tail -n 1 | awk \'{print $4" free of "$2" ("$5" used)"}\')"',
      'printf "uptime=%s\\n" "$(uptime 2>/dev/null | sed \'s/^ *//\')"',
    ].join('; ');
    const result = await this.exec(record, probe, {
      timeoutSeconds: Math.max(15, this.config.connectTimeoutSeconds + 5),
    });
    const ok = result.exitCode === 0 && result.stdout.includes('dsh-ssh-ok');
    const field = (key) => new RegExp(`^${key}=(.*)$`, 'm').exec(result.stdout)?.[1]?.trim() || '';
    const hostname = /dsh-ssh-ok (\S+)/.exec(result.stdout)?.[1] ?? '';
    const health = {
      hostname,
      uname: field('uname'),
      diskFree: field('disk'),
      uptime: field('uptime'),
    };
    const summary = [health.uname, health.diskFree && `disk ${health.diskFree}`]
      .filter(Boolean).join(' · ');
    const testedAt = new Date().toISOString();
    // Persist the snapshot on the saved record (not for unsaved drafts
    // pointing at a different endpoint).
    const saved = record.id ? this.store.getHostRecord(record.id) : undefined;
    if (saved && saved.host === record.host && saved.port === record.port) {
      this.store.updateHostState(record.id, {
        lastTestAt: testedAt,
        lastTestOk: ok,
        lastLatencyMs: result.durationMs,
        lastHealth: ok ? summary : (result.stderr || '').trim().slice(0, 200),
      });
    }
    return {
      host: record.name,
      ok,
      exitCode: result.exitCode,
      fingerprint: trustedFingerprint(this.store.knownHostsFile, record),
      detail: ok
        ? [hostname && `dsh-ssh-ok ${hostname}`, summary].filter(Boolean).join(' · ')
        : (result.stdout || result.stderr).trim().slice(0, 300),
      health,
      latencyMs: result.durationMs,
      durationMs: result.durationMs,
      testedAt,
    };
  }

  // ---- offloaded jobs ---------------------------------------------------------
  // Remote layout: ~/<remoteJobDir>/<jobId>/{cmd.sh,run.sh,log,pid,exit}
  // run.sh is the setsid session leader, so its pid == process group id;
  // kill targets the whole group after a /proc cmdline marker check.
  async jobStart(record, command, { cwd, label } = {}) {
    if (!command || !String(command).trim()) throw new Error('command is required');
    const jobId = newId('job');
    const workdir = cwd || record.defaultCwd || '';
    const cmdScript = workdir
      ? `${remoteCd(workdir)} || exit 127\n${command}\n`
      : `${command}\n`;
    const runScriptFinal = [
      '#!/bin/sh',
      `D="$HOME/${this.config.remoteJobDir}/${jobId}"`,
      'echo $$ > "$D/pid"',
      'sh "$D/cmd.sh" > "$D/log" 2>&1',
      'echo $? > "$D/exit"',
      '',
    ].join('\n');
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
    const bootstrap = [
      `D="$HOME/${this.config.remoteJobDir}/${jobId}"`,
      'mkdir -p "$D" || exit 1',
      `printf %s ${shquote(b64(cmdScript))} | base64 -d > "$D/cmd.sh"`,
      `printf %s ${shquote(b64(runScriptFinal))} | base64 -d > "$D/run.sh"`,
      'setsid nohup sh "$D/run.sh" >/dev/null 2>&1 < /dev/null &',
      'for i in 1 2 3 4 5 6 7 8 9 10; do [ -s "$D/pid" ] && break; sleep 0.2; done',
      'cat "$D/pid" 2>/dev/null || echo unknown',
    ].join('\n');
    const result = await this.exec(record, bootstrap, { timeoutSeconds: 30 });
    if (result.exitCode !== 0) {
      throw new Error(`job start failed on ${record.name} (exit ${result.exitCode}): ${result.stderr.trim().slice(0, 300)}`);
    }
    const pid = Number(result.stdout.trim().split(/\s+/).pop());
    const job = {
      id: jobId,
      host: record.name,
      hostId: record.id,
      label: String(label ?? '').slice(0, 120),
      command: String(command).slice(0, 2000),
      cwd: workdir || undefined,
      pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
      remoteDir: `~/${this.config.remoteJobDir}/${jobId}`,
      logPath: `~/${this.config.remoteJobDir}/${jobId}/log`,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    this.store.addJob(job);
    return job;
  }

  async #jobProbe(record, job) {
    const script = [
      `D="$HOME/${this.config.remoteJobDir}/${job.id}"`,
      'if [ -f "$D/exit" ]; then echo "state=finished exit=$(cat "$D/exit")";',
      'elif [ -f "$D/pid" ] && kill -0 "$(cat "$D/pid")" 2>/dev/null; then echo "state=running pid=$(cat "$D/pid")";',
      'elif [ -d "$D" ]; then echo "state=dead";',
      'else echo "state=missing"; fi',
    ].join('\n');
    const result = await this.exec(record, script, { timeoutSeconds: 30 });
    if (result.exitCode !== 0) {
      return { state: 'unreachable', detail: result.stderr.trim().slice(0, 300) };
    }
    const line = result.stdout.trim();
    const state = /state=(\w+)/.exec(line)?.[1] ?? 'unknown';
    const exitCode = /exit=(-?\d+)/.exec(line)?.[1];
    const pid = /pid=(\d+)/.exec(line)?.[1];
    return {
      state,
      exitCode: exitCode === undefined ? undefined : Number(exitCode),
      pid: pid === undefined ? undefined : Number(pid),
    };
  }

  async jobStatus(record, job) {
    const probe = await this.#jobProbe(record, job);
    const patch = { status: probe.state };
    if (probe.exitCode !== undefined) patch.exitCode = probe.exitCode;
    if (probe.pid !== undefined) patch.pid = probe.pid;
    if (probe.state === 'finished' && !job.finishedAt) patch.finishedAt = new Date().toISOString();
    const updated = this.store.updateJob(job.id, patch) ?? { ...job, ...patch };
    return { ...updated, ...(probe.detail ? { detail: probe.detail } : {}) };
  }

  async jobLogs(record, job, lines = 100) {
    const n = Math.min(2000, Math.max(1, Number(lines) || 100));
    const script = `D="$HOME/${this.config.remoteJobDir}/${job.id}"; tail -n ${n} "$D/log" 2>/dev/null || echo "(no log yet)"`;
    const result = await this.exec(record, script, { timeoutSeconds: 30 });
    return {
      id: job.id, host: job.host, lines: n,
      log: result.stdout, exitCode: result.exitCode,
      ...(result.stderr.trim() ? { stderr: result.stderr.trim().slice(0, 300) } : {}),
    };
  }

  async jobKill(record, job, signal = 'TERM') {
    const sig = ['TERM', 'KILL', 'INT'].includes(String(signal).toUpperCase())
      ? String(signal).toUpperCase() : 'TERM';
    // Marker check: only kill if /proc/<pid>/cmdline references this job's
    // run.sh — never a recycled pid belonging to something else.
    const script = [
      `D="$HOME/${this.config.remoteJobDir}/${job.id}"`,
      '[ -f "$D/exit" ] && { echo "state=finished"; exit 0; }',
      'PID=$(cat "$D/pid" 2>/dev/null)',
      '[ -n "$PID" ] || { echo "state=no-pid"; exit 0; }',
      'if [ -r "/proc/$PID/cmdline" ]; then',
      `  tr '\\0' ' ' < "/proc/$PID/cmdline" | grep -q "${job.id}/run.sh" || { echo "state=marker-mismatch pid=$PID"; exit 0; }`,
      'fi',
      `kill -${sig} -"$PID" 2>/dev/null || kill -${sig} "$PID" 2>/dev/null || { echo "state=not-running pid=$PID"; exit 0; }`,
      `echo "state=killed pid=$PID signal=${sig}"`,
    ].join('\n');
    const result = await this.exec(record, script, { timeoutSeconds: 30 });
    const line = result.stdout.trim();
    const state = /state=([\w-]+)/.exec(line)?.[1] ?? 'unknown';
    if (state === 'killed') this.store.updateJob(job.id, { status: 'killed' });
    return { id: job.id, host: job.host, state, detail: line, exitCode: result.exitCode };
  }

  // ---- file transfer ------------------------------------------------------------
  #validateRemotePath(p) {
    const value = String(p ?? '').trim();
    if (!value || /[\0\n]/.test(value)) throw new Error('remote path is required (no newlines)');
    return value;
  }

  async upload(record, localPath, remotePath, { recursive = false, timeoutSeconds } = {}) {
    this.assertHostKeyTrusted(record);
    const local = String(localPath ?? '');
    if (!local || /[\0\n]/.test(local)) throw new Error('localPath is required');
    const stat = fs.existsSync(local) ? fs.statSync(local) : undefined;
    if (!stat) throw new Error(`local path not found: ${local}`);
    if (stat.isDirectory() && !recursive) throw new Error('localPath is a directory; pass recursive=true');
    if (stat.isFile() && stat.size > this.config.maxTransferBytes) {
      throw new Error(`file is ${stat.size} bytes, over maxTransferBytes=${this.config.maxTransferBytes}`);
    }
    const remote = this.#validateRemotePath(remotePath);
    const args = [
      ...this.connectionArgs(record, '-P'),
      ...(recursive ? ['-r'] : []),
      '--', local, `${this.destination(record)}:${remote}`,
    ];
    const timeout = Math.min(Math.max(10, Number(timeoutSeconds) || 600), this.config.maxTimeoutSeconds);
    const raw = await this.run(this.scpBinary, args, {
      timeoutMs: timeout * 1000, extraEnv: this.#envFor(record), secrets: this.#secretsOf(record),
    });
    const result = await this.#annotateHostKeyFailure(record, raw);
    return { host: record.name, localPath: local, remotePath: remote, bytes: stat.isFile() ? stat.size : undefined, ...result };
  }

  async download(record, remotePath, localPath, { recursive = false, timeoutSeconds } = {}) {
    this.assertHostKeyTrusted(record);
    const remote = this.#validateRemotePath(remotePath);
    const local = String(localPath ?? '');
    if (!local || /[\0\n]/.test(local)) throw new Error('localPath is required');
    const parent = path.dirname(path.resolve(local));
    if (!fs.existsSync(parent)) throw new Error(`local parent directory does not exist: ${parent}`);
    const args = [
      ...this.connectionArgs(record, '-P'),
      ...(recursive ? ['-r'] : []),
      '--', `${this.destination(record)}:${remote}`, local,
    ];
    const timeout = Math.min(Math.max(10, Number(timeoutSeconds) || 600), this.config.maxTimeoutSeconds);
    const raw = await this.run(this.scpBinary, args, {
      timeoutMs: timeout * 1000, extraEnv: this.#envFor(record), secrets: this.#secretsOf(record),
    });
    const result = await this.#annotateHostKeyFailure(record, raw);
    let bytes;
    try { if (fs.statSync(local).isFile()) bytes = fs.statSync(local).size; } catch { /* dir/missing */ }
    if (bytes !== undefined && bytes > this.config.maxTransferBytes) {
      return {
        host: record.name, remotePath: remote, localPath: local, bytes,
        ...result, warning: `downloaded file exceeds maxTransferBytes=${this.config.maxTransferBytes}`,
      };
    }
    return { host: record.name, remotePath: remote, localPath: local, bytes, ...result };
  }
}
