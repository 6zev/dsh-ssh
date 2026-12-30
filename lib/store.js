// Persistent store under $DSH_HOME/ssh/:
//   hosts.json   host definitions INCLUDING secrets (mode 0600)
//   jobs.json    offloaded-job records (survive dsh restart)
//   keys/<id>.key  pasted private keys (dir 0700, files 0600)
//   known_hosts  host keys pinned by this plugin
//   cm/          OpenSSH ControlMaster sockets
//   mounts/<id>  default SSHFS mountpoints (legacy mounts/<name> kept)
//   workspaces.json  remote workspaces (host + remote dir bindings)
//   tunnels.json     SSH tunnel definitions + runtime pids (0.5.0)
//   ssh-config-<hash>.conf  generated per-chain OpenSSH config for
//                    ProxyJump (0600, no secrets; see lib/ssh.js)
//   workspaces/<id>/ local placeholder dir per remote workspace (meta
//                    file binds a dsh session cwd to host+remotePath)
// Secrets never leave this module except into the ssh child process
// (key file path / askpass env). Every outward view is redacted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { homedir } from 'node:os';
import { trustedFingerprint, removeTrustedKeys } from './hostkey.js';

export function resolveDshHome(config = {}, env = process.env) {
  if (config.dshHome) return path.resolve(config.dshHome);
  const fromEnv = env.DSH_HOME;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.join(homedir(), '.dsh');
}

export const AUTH_METHODS = ['agent', 'keyPath', 'keyPaste', 'password'];
// Display names are free-form (0.3.4): "US 6-8 (107.175.127.199)",
// spaces, parentheses and unicode all work. Only control characters
// and path separators are refused, because the name is shown in UIs
// and logs (never used as a filesystem path — the stable `id` is).
export function validateDisplayName(value, what = 'name') {
  const raw = String(value ?? '');
  if (/[\0-\x1f\x7f/\\]/.test(raw)) {
    throw new Error(`${what} must not contain control characters or slashes`);
  }
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error(`${what} is required`);
  if (name.length > 80) throw new Error(`${what} must be at most 80 characters`);
  return name;
}

/** Filesystem-safe slug from a display name (for ids/paths only). */
export function slugifyName(name) {
  const slug = String(name ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug || 'host';
}

/**
 * Stable internal id for a host: slug + short hash. Deterministic for
 * a given display name so pre-0.3.4 records migrate to the same id on
 * every read; once stored, the id never changes (renames keep it).
 */
export function hostIdFor(name) {
  const hash = crypto.createHash('sha256').update(String(name)).digest('hex').slice(0, 6);
  return `${slugifyName(name)}-${hash}`;
}
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/; // hostname / IPv4 / IPv6-ish, no shell chars
const USER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// ---- host reference resolution (0.5.3) -------------------------------------
// Agents (and users) refer to a configured host however it was
// mentioned to them: display name "US 6-8 (107.175.127.199)", the
// shortened "US 6-8", the bare address, user@host:port, the stable
// id, a differently-cased/spaced variant, or a unique fragment.
// Resolution is tiered, strongest first; a tier matching several
// hosts is an ambiguity error listing the candidates — never a guess:
//   1 exact id            2 exact display name
//   3 exact endpoint (host, user@host, host:port, user@host:port,
//     bracketed variants; user/port must match the configured ones)
//   4 exact name with parenthetical suffix stripped, or the
//     parenthetical content alone
//   5 case-insensitive + whitespace-normalized match on any alias
//     (endpoint forms also ignore spaces around @ and :)
//   6 unique prefix of name / stripped name / id / address / endpoint
//   7 unique substring of the same fields
// Identity operations (create/edit/import-merge) deliberately keep
// exact id/name matching: creating "US 6-8" must not overwrite the
// existing "US 6-8 (107.175.127.199)".
export function normalizeHostRef(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** "US 6-8 (107.175.127.199)" -> "US 6-8" (trailing groups stripped). */
export function stripParenSuffix(name) {
  let out = String(name ?? '').trim();
  for (;;) {
    const next = out.replace(/\s*\([^()]*\)\s*$/, '').trim();
    if (next === out || !next) return out;
    out = next;
  }
}

/** Contents of every (...) group in a display name. */
export function parenContents(name) {
  return [...String(name ?? '').matchAll(/\(([^()]*)\)/g)]
    .map((m) => m[1].trim()).filter(Boolean);
}

function endpointForms(record, { bracketed = false } = {}) {
  const host = String(record.host ?? '');
  const user = String(record.username ?? '');
  const port = record.port ?? 22;
  const bracket = `[${host}]`;
  const forms = bracketed
    ? [`${bracket}:${port}`, `${user}@${bracket}:${port}`]
    : [host, `${user}@${host}`, `${host}:${port}`, `${user}@${host}:${port}`];
  return [...new Set(forms.filter(Boolean))];
}

/**
 * Aliases an agent may pass as the host argument (shown by ssh_hosts):
 * name, id, shortened name, parenthetical content, address forms.
 */
export function hostAliases(record) {
  if (!record) return [];
  const stripped = stripParenSuffix(record.name);
  const host = String(record.host ?? '');
  const user = String(record.username ?? '');
  const port = record.port ?? 22;
  const hostPort = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  const userHostPort = host.includes(':') ? `${user}@[${host}]:${port}` : `${user}@${host}:${port}`;
  return [...new Set([
    record.name,
    record.id,
    ...(stripped && stripped !== record.name ? [stripped] : []),
    ...parenContents(record.name),
    host,
    `${user}@${host}`,
    hostPort,
    userHostPort,
  ].filter(Boolean))];
}

export function hostCandidateLabel(record) {
  const host = String(record.host ?? '');
  const endpoint = host.includes(':')
    ? `${record.username}@[${host}]:${record.port ?? 22}`
    : `${record.username}@${host}:${record.port ?? 22}`;
  return `"${record.name}" (${record.id}, ${endpoint})`;
}

export function unknownHostMessage(input, hosts) {
  const known = hosts.length
    ? hosts.map(hostCandidateLabel).join(', ')
    : '(none configured)';
  return `unknown SSH host "${input}". Configured: ${known}. `
    + 'Use a name, id, or address from ssh_hosts, or add hosts in Settings > SSH.';
}

/**
 * Resolve a host reference against a record list. Returns the record,
 * undefined when nothing matches, and throws on ambiguity (several
 * hosts at the same tier) listing the candidates.
 */
export function resolveHostRecord(hosts, input) {
  const raw = String(input ?? '').trim();
  if (!raw) return undefined;
  const norm = normalizeHostRef(raw);
  const noSpace = norm.replace(/\s+/g, '');
  // Prefix/substring fields are name-like only: an address-like input
  // (full IPv4, user@host, host:port) that failed the exact/normalized
  // endpoint tiers names a different machine or account, so it must
  // error instead of fragment-matching a configured host (e.g.
  // "10.0.0.1" inside "110.0.0.1", or port 22 inside port 2222).
  const addressLike = /^\d{1,3}(\.\d{1,3}){3}$/.test(raw)
    || (!/\s/.test(raw) && (raw.includes('@') || /:\d{1,5}$/.test(raw)));
  const fields = (h) => [
    h.name, stripParenSuffix(h.name), h.id, ...parenContents(h.name),
  ].filter(Boolean);
  const tiers = [
    (h) => h.id === raw,
    (h) => h.name === raw,
    (h) => endpointForms(h).includes(raw) || endpointForms(h, { bracketed: true }).includes(raw),
    (h) => stripParenSuffix(h.name) === raw || parenContents(h.name).includes(raw),
    (h) => hostAliases(h).some((a) => normalizeHostRef(a) === norm)
      || endpointForms(h, { bracketed: true })
        .some((a) => normalizeHostRef(a).replace(/\s+/g, '') === noSpace)
      || endpointForms(h).some((a) => normalizeHostRef(a).replace(/\s+/g, '') === noSpace),
    (h) => !addressLike && norm.length >= 2
      && fields(h).some((f) => normalizeHostRef(f).startsWith(norm)),
    (h) => !addressLike && norm.length >= 2
      && fields(h).some((f) => normalizeHostRef(f).includes(norm)),
  ];
  for (const tier of tiers) {
    const matches = hosts.filter(tier);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        `ambiguous SSH host "${raw}": matches ${matches.map(hostCandidateLabel).join(', ')}. `
        + 'Use the exact name or id from ssh_hosts.');
    }
  }
  return undefined;
}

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
  const name = validateDisplayName(input.name ?? existing?.name ?? '', 'host name');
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
  // One "Remote directory" (0.3.4) replaces the old pair
  // defaultCwd + remoteWorkspacePath: it is both the default cwd for
  // commands/jobs and the SSHFS mount source. Legacy fields are still
  // written (mirrored) so older readers keep working, and a legacy
  // relative defaultCwd with no workspace path is preserved as-is.
  let remoteDir;
  let defaultCwd;
  let remoteWorkspacePath;
  if (input.remoteDir !== undefined) {
    remoteDir = validateRemoteWorkspacePath(input.remoteDir);
    defaultCwd = remoteDir;
    remoteWorkspacePath = remoteDir;
  } else if (input.remoteWorkspacePath !== undefined || input.defaultCwd !== undefined) {
    remoteWorkspacePath = validateRemoteWorkspacePath(
      input.remoteWorkspacePath ?? existing?.remoteWorkspacePath ?? '');
    defaultCwd = String(input.defaultCwd ?? existing?.defaultCwd ?? '').trim();
    if (/[\0\n]/.test(defaultCwd)) throw new Error('defaultCwd contains invalid characters');
    remoteDir = remoteWorkspacePath
      || (/^(~|\/)/.test(defaultCwd) ? validateRemoteWorkspacePath(defaultCwd) : '');
    if (remoteDir && !defaultCwd) defaultCwd = remoteDir;
  } else {
    remoteWorkspacePath = existing?.remoteWorkspacePath ?? '';
    defaultCwd = existing?.defaultCwd ?? '';
    remoteDir = existing?.remoteDir ?? remoteWorkspacePath
      ?? (/^(~|\/)/.test(defaultCwd) ? defaultCwd : '');
    if (remoteDir && !remoteWorkspacePath) remoteWorkspacePath = remoteDir;
    if (remoteDir && !defaultCwd) defaultCwd = remoteDir;
  }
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
    remoteDir,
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
    hostKeyPolicy: ['prompt', 'accept-new', 'off'].includes(input.hostKeyPolicy)
      ? input.hostKeyPolicy
      : (existing?.hostKeyPolicy ?? undefined),
    // ProxyJump (0.5.0): id of another configured host to jump
    // through ('' = direct). Existence/cycle/depth are checked in
    // upsertHost, which can see the whole host list.
    jumpHostId: input.jumpHostId === undefined
      ? (existing?.jumpHostId ?? '')
      : String(input.jumpHostId ?? '').trim(),
  };
}

export const MAX_JUMP_DEPTH = 5;
export const TUNNEL_TYPES = ['local', 'remote', 'dynamic'];
const BIND_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/;

export function isLoopbackBind(host) {
  const value = String(host ?? '').toLowerCase();
  return value === 'localhost' || value === '::1' || value.startsWith('127.');
}

/**
 * Validate a tunnel definition. listenPort 0 = auto-pick a free port
 * at start (local/dynamic only; a remote listen port must be exact).
 * Binding a non-loopback address exposes the forwarded service to the
 * network, so it requires an explicit publicBindConfirmed flag.
 */
export function validateTunnelInput(input, { existing } = {}) {
  if (!input || typeof input !== 'object') throw new Error('tunnel definition required');
  const name = validateDisplayName(input.name ?? existing?.name ?? '', 'tunnel name');
  const hostId = String(input.hostId ?? input.host ?? existing?.hostId ?? '').trim();
  if (!hostId) throw new Error('tunnel host is required');
  const type = input.type ?? existing?.type ?? 'local';
  if (!TUNNEL_TYPES.includes(type)) {
    throw new Error(`tunnel type must be one of ${TUNNEL_TYPES.join('|')}`);
  }
  const listenHost = String(input.listenHost ?? existing?.listenHost ?? '127.0.0.1').trim()
    || '127.0.0.1';
  if (!BIND_HOST_RE.test(listenHost)) {
    throw new Error('listenHost must be an IP or hostname without spaces');
  }
  const listenPort = Number(input.listenPort ?? existing?.listenPort ?? 0);
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    throw new Error('listenPort must be 0-65535 (0 = auto-pick)');
  }
  if (type === 'remote' && listenPort === 0) {
    throw new Error('remote tunnels need an exact listenPort (auto-pick only works locally)');
  }
  let targetHost = '';
  let targetPort = 0;
  if (type !== 'dynamic') {
    targetHost = String(input.targetHost ?? existing?.targetHost ?? '').trim();
    if (!BIND_HOST_RE.test(targetHost)) {
      throw new Error('targetHost must be an IP or hostname without spaces');
    }
    targetPort = Number(input.targetPort ?? existing?.targetPort ?? 0);
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error('targetPort must be 1-65535');
    }
  }
  const publicBindConfirmed = input.publicBindConfirmed === undefined
    ? (existing?.publicBindConfirmed ?? false)
    : input.publicBindConfirmed === true;
  const warnings = [];
  if (!isLoopbackBind(listenHost)) {
    if (!publicBindConfirmed) {
      throw new Error(
        `listenHost ${listenHost} is not loopback: the forwarded `
        + `${type === 'dynamic' ? 'SOCKS proxy' : 'port'} would be reachable from the network. `
        + 'Confirm the public bind explicitly (publicBindConfirmed) to allow it.',
      );
    }
    warnings.push(`listening on ${listenHost} exposes this tunnel beyond this machine`);
    if (type === 'remote') {
      warnings.push('remote non-loopback bind also needs GatewayPorts clientspecified on the server');
    }
  }
  return {
    name, hostId, type, listenHost, listenPort, targetHost, targetPort,
    autoStart: input.autoStart === undefined
      ? (existing?.autoStart ?? false) : input.autoStart === true,
    enabled: input.enabled === undefined
      ? (existing?.enabled ?? true) : input.enabled === true,
    publicBindConfirmed,
    warnings,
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
    this.tunnelsFile = path.join(this.dataDir, 'tunnels.json');
    this.tunnelLogsDir = path.join(this.dataDir, 'tunnel-logs');
  }

  ensureDirs() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.controlDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.mountsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.workspacesDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.tunnelLogsDir, { recursive: true, mode: 0o700 });
    for (const dir of [this.dataDir, this.keysDir, this.controlDir, this.mountsDir, this.workspacesDir, this.tunnelLogsDir]) {
      try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    }
  }

  // ---- hosts ---------------------------------------------------------------
  #readHosts() {
    const data = readJson(this.hostsFile, { hosts: [] });
    const hosts = Array.isArray(data?.hosts) ? data.hosts : [];
    // Migration (0.3.4): pre-id records get a deterministic id;
    // remoteDir derives from the legacy field pair. In-memory only
    // until the next write — ids are stable either way.
    for (const host of hosts) {
      if (!host.id) host.id = hostIdFor(host.name);
      if (host.remoteDir === undefined) {
        host.remoteDir = host.remoteWorkspacePath
          || (/^(~|\/)/.test(host.defaultCwd ?? '') ? host.defaultCwd : '');
      }
    }
    return hosts;
  }

  /** Redacted view + live host-key trust state from known_hosts. */
  #redact(record) {
    if (!record) return undefined;
    const fingerprint = trustedFingerprint(this.knownHostsFile, record);
    let jumpChain;
    try {
      const chain = this.jumpChain(record, undefined, { allowDisabled: true });
      if (chain.length > 1) jumpChain = chain.map((h) => h.name);
    } catch { jumpChain = undefined; }
    return {
      ...redactHost(record),
      aliases: hostAliases(record),
      jumpHostId: record.jumpHostId ?? '',
      ...(jumpChain ? { jumpChain } : {}),
      hostKeyTrusted: Boolean(fingerprint),
      hostKeyFingerprint: fingerprint ?? record.hostKeyFingerprint ?? undefined,
    };
  }

  /**
   * Resolve the ProxyJump chain for a record in traversal order:
   * [outermost jump, ..., target]. Direct hosts return [record].
   * Throws on missing/disabled hop, cycle, or depth > MAX_JUMP_DEPTH.
   * `override` = { id, jumpHostId } to validate a not-yet-saved edit.
   */
  jumpChain(record, override, { allowDisabled = false } = {}) {
    const hosts = this.#readHosts();
    const byId = new Map(hosts.map((h) => [h.id, h]));
    const chain = [record];
    const seen = new Set([record.id ?? record.name]);
    let current = record;
    for (;;) {
      const jumpId = (override && (current.id === override.id
        || (!override.id && current === record)))
        ? override.jumpHostId
        : (current.jumpHostId ?? '');
      if (!jumpId) break;
      if (chain.length > MAX_JUMP_DEPTH) {
        throw new Error(
          `ProxyJump chain for "${record.name}" exceeds ${MAX_JUMP_DEPTH} hops`);
      }
      const hop = byId.get(jumpId) ?? resolveHostRecord(hosts, jumpId);
      if (!hop) {
        throw new Error(
          `jump host "${jumpId}" for "${current.name}" is not configured; `
          + 'pick an existing host in Settings > SSH');
      }
      if (!allowDisabled && hop.enabled === false) {
        throw new Error(`jump host "${hop.name}" is disabled in Settings > SSH`);
      }
      if (seen.has(hop.id)) {
        throw new Error(
          `ProxyJump cycle detected: ${[...chain].reverse().map((h) => h.name).join(' -> ')}`
          + ` -> ${hop.name}`);
      }
      seen.add(hop.id);
      chain.push(hop);
      current = hop;
    }
    return chain.reverse();
  }

  #writeHosts(hosts) {
    this.ensureDirs();
    writeJsonAtomic(this.hostsFile, { hosts }, 0o600);
  }

  listHosts() {
    return this.#readHosts().map((h) => this.#redact(h));
  }

  /** Internal records WITH secrets (auto-mount). Never expose outward. */
  listHostRecords() {
    return this.#readHosts();
  }

  /**
   * Internal record WITH secrets. Never return this to model/UI.
   * EXACT identity lookup only (stable id, then exact display name):
   * used where the reference is already canonical (stored ids, job /
   * workspace / tunnel bindings) or where fuzzy matching would merge
   * into the wrong record (edit/import identity). Anything a human or
   * agent typed goes through resolveHost/requireHost instead.
   */
  getHostRecord(idOrName) {
    const key = String(idOrName ?? '');
    const hosts = this.#readHosts();
    return hosts.find((h) => h.id === key) ?? hosts.find((h) => h.name === key);
  }

  /**
   * Tiered host-reference resolution (see resolveHostRecord): exact
   * id/name, endpoint forms, stripped/parenthetical name, normalized
   * variants, unique prefix/substring. Undefined when unknown;
   * throws listing candidates when ambiguous.
   */
  resolveHost(input) {
    return resolveHostRecord(this.#readHosts(), input);
  }

  requireHost(name, { allowDisabled = false } = {}) {
    const hosts = this.#readHosts();
    const record = resolveHostRecord(hosts, name);
    if (!record) throw new Error(unknownHostMessage(String(name ?? ''), hosts));
    if (!allowDisabled && record.enabled === false) {
      throw new Error(`SSH host "${record.name}" is disabled in Settings > SSH`);
    }
    return record;
  }

  /**
   * Create or update. Secret fields: non-empty password/keyPaste replaces,
   * empty/omitted keeps the existing secret (so the UI never round-trips it).
   * clearPassword/clearKey explicitly wipe.
   */
  upsertHost(input) {
    const hosts = this.#readHosts();
    const existing = (input?.id ? hosts.find((h) => h.id === String(input.id)) : undefined)
      ?? hosts.find((h) => h.name === String(input?.name ?? '').trim());
    const clean = validateHostInput(input, { existing });
    // Display names must stay unique (case-insensitive) so name-based
    // lookup is never ambiguous; the id is the stable identity.
    const clash = hosts.find((h) => h !== existing
      && h.name.toLowerCase() === clean.name.toLowerCase());
    if (clash) throw new Error(`a host named "${clash.name}" already exists; pick another name`);
    const now = new Date().toISOString();
    const endpointChanged = existing
      && (existing.host !== clean.host || existing.port !== clean.port);
    const record = {
      ...clean,
      id: existing?.id ?? hostIdFor(clean.name),
      keyFile: existing?.keyFile ?? '',
      workspaceId: existing?.workspaceId ?? '',
      password: existing?.password ?? '',
      // Trust state belongs to host:port; a new endpoint starts untrusted.
      hostKeyFingerprint: endpointChanged ? '' : (existing?.hostKeyFingerprint ?? ''),
      hostKeyType: endpointChanged ? '' : (existing?.hostKeyType ?? ''),
      hostKeyTrustedAt: endpointChanged ? '' : (existing?.hostKeyTrustedAt ?? ''),
      // Health snapshot (0.4.0): last test result survives edits,
      // resets when the endpoint changes.
      lastTestAt: endpointChanged ? '' : (existing?.lastTestAt ?? ''),
      lastTestOk: endpointChanged ? undefined : existing?.lastTestOk,
      lastLatencyMs: endpointChanged ? undefined : existing?.lastLatencyMs,
      lastHealth: endpointChanged ? '' : (existing?.lastHealth ?? ''),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (typeof input.password === 'string' && input.password.length > 0) {
      record.password = input.password;
    }
    if (input.clearPassword === true) record.password = '';
    if (typeof input.keyPaste === 'string' && input.keyPaste.trim().length > 0) {
      this.ensureDirs();
      const keyFile = path.join(this.keysDir, `${record.id}.key`);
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
    if (record.jumpHostId) {
      if (record.jumpHostId === record.id) {
        throw new Error('a host cannot be its own jump host');
      }
      // Validates existence, disabled hops, cycles and depth against
      // the saved host list with this edit applied.
      this.jumpChain(record, { id: record.id, jumpHostId: record.jumpHostId },
        { allowDisabled: true });
      const hop = resolveHostRecord(hosts, record.jumpHostId);
      record.jumpHostId = hop.id; // normalize any reference -> stable id
    }
    const idx = existing ? hosts.indexOf(existing) : -1;
    if (idx >= 0) hosts[idx] = record; else hosts.push(record);
    this.#writeHosts(hosts);
    return this.#redact(record);
  }

  /** Patch internal state (e.g. workspaceId) without touching secrets/config. */
  updateHostState(idOrName, patch) {
    const hosts = this.#readHosts();
    const key = String(idOrName ?? '');
    const record = hosts.find((h) => h.id === key) ?? hosts.find((h) => h.name === key);
    if (!record) return undefined;
    Object.assign(record, patch, { updatedAt: new Date().toISOString() });
    this.#writeHosts(hosts);
    return this.#redact(record);
  }

  /** Duplicate a host under a fresh unique name/id (secrets copied locally). */
  duplicateHost(idOrName) {
    const hosts = this.#readHosts();
    const source = resolveHostRecord(hosts, idOrName);
    if (!source) throw new Error(unknownHostMessage(String(idOrName ?? ''), hosts));
    let name = `${source.name} copy`;
    for (let n = 2; hosts.some((h) => h.name.toLowerCase() === name.toLowerCase()); n += 1) {
      name = `${source.name} copy ${n}`;
    }
    name = validateDisplayName(name.slice(0, 80), 'host name');
    const now = new Date().toISOString();
    const record = {
      ...source,
      id: hostIdFor(name),
      name,
      keyFile: '',
      workspaceId: '',
      lastTestAt: '', lastTestOk: undefined, lastLatencyMs: undefined, lastHealth: '',
      createdAt: now, updatedAt: now,
    };
    if (source.keyFile && fs.existsSync(source.keyFile)) {
      this.ensureDirs();
      const keyFile = path.join(this.keysDir, `${record.id}.key`);
      fs.copyFileSync(source.keyFile, keyFile);
      try { fs.chmodSync(keyFile, 0o600); } catch { /* best effort */ }
      record.keyFile = keyFile;
    }
    hosts.push(record);
    this.#writeHosts(hosts);
    return this.#redact(record);
  }

  /** Export view: portable host definitions, secrets NEVER included. */
  exportHosts() {
    return {
      plugin: 'dsh-ssh',
      kind: 'hosts-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      hosts: this.#readHosts().map((h) => ({
        name: h.name, host: h.host, port: h.port, username: h.username,
        auth: h.auth, keyPath: h.keyPath || '',
        remoteDir: h.remoteDir || '', notes: h.notes || '',
        tags: h.tags ?? [], enabled: h.enabled !== false,
        autoMount: h.autoMount === true, readOnly: h.readOnly === true,
        jumpHost: h.jumpHostId
          ? (this.getHostRecord(h.jumpHostId)?.name ?? '') : '',
        // password / pasted key deliberately omitted; re-enter after import
        needsSecret: h.auth === 'password' || h.auth === 'keyPaste',
      })),
    };
  }

  /**
   * Import host definitions (export shape or ssh-config entries),
   * merging by display name: existing hosts keep id + secrets and get
   * non-secret fields updated; new hosts are created. Password/pasted
   * -key auth without a secret downgrades to agent with a warning.
   */
  importHosts(list) {
    if (!Array.isArray(list)) throw new Error('hosts list required');
    const created = []; const updated = []; const skipped = []; const warnings = [];
    const items = list.slice(0, 200);
    // Pass 1: create/update every host without its jump reference, so
    // pass 2 can link ProxyJump by name regardless of list order.
    const landed = [];
    for (const item of items) {
      try {
        const name = validateDisplayName(item?.name ?? '', 'host name');
        const existing = this.getHostRecord(name);
        let auth = item.auth ?? (item.identityFile ? 'keyPath' : 'agent');
        if ((auth === 'password' || auth === 'keyPaste')
          && !(existing && existing.auth === auth
            && (existing.password || existing.keyFile))) {
          warnings.push(`${name}: ${auth} secret not imported — set to agent auth, re-enter the secret in Settings`);
          auth = 'agent';
        }
        const host = this.upsertHost({
          id: existing?.id,
          name,
          host: item.host ?? item.hostname ?? name,
          port: item.port ?? 22,
          username: item.username ?? item.user ?? existing?.username ?? '',
          auth,
          keyPath: item.keyPath ?? item.identityFile ?? existing?.keyPath ?? '',
          remoteDir: item.remoteDir ?? existing?.remoteDir ?? '',
          notes: item.notes ?? existing?.notes ?? '',
          tags: item.tags ?? existing?.tags ?? [],
          enabled: item.enabled ?? existing?.enabled ?? true,
          autoMount: item.autoMount ?? existing?.autoMount ?? false,
          readOnly: item.readOnly ?? existing?.readOnly ?? false,
          // Keep an existing jump link when the import says nothing.
          jumpHostId: (item.jumpHost || item.proxyJump)
            ? (existing?.jumpHostId ?? '') : (existing?.jumpHostId ?? ''),
        });
        (existing ? updated : created).push(host.name);
        landed.push({ item, host });
      } catch (error) {
        skipped.push({ name: String(item?.name ?? '(unnamed)'), error: error.message });
      }
    }
    // Pass 2: link jump hosts (export shape jumpHost=<name>, or raw
    // ssh_config ProxyJump spec). Unknown spec hops become placeholder
    // hosts so trust/auth can be reviewed in Settings.
    const aliasToName = new Map();
    for (const { item } of landed) {
      for (const alias of item.aliases ?? []) aliasToName.set(String(alias), item.name);
    }
    for (const { item, host } of landed) {
      const jumpName = String(item.jumpHost ?? '').trim();
      const spec = String(item.proxyJump ?? '').trim();
      if (!jumpName && !spec) continue;
      try {
        let jumpId = '';
        if (jumpName) {
          const target = this.getHostRecord(jumpName)
            ?? this.getHostRecord(aliasToName.get(jumpName) ?? '')
            ?? this.resolveHost(jumpName);
          if (!target) {
            warnings.push(`${host.name}: jump host "${jumpName}" not found — imported as direct; set Jump host in Settings`);
            continue;
          }
          jumpId = target.id;
        } else {
          jumpId = this.#linkProxyJumpSpec(spec, item, warnings, aliasToName);
          if (!jumpId) continue;
        }
        const record = this.getHostRecord(host.id);
        this.upsertHost({ ...record, jumpHostId: jumpId });
      } catch (error) {
        warnings.push(`${host.name}: ProxyJump not linked (${error.message}) — imported as direct`);
      }
    }
    return { created, updated, skipped, warnings, hosts: this.listHosts() };
  }

  /**
   * Resolve a raw ProxyJump spec ("[user@]host[:port][,...]") to a
   * host id, creating placeholder hosts for hops that match nothing
   * configured/imported. Chain specs nest: a,b means jump via a then b.
   */
  #linkProxyJumpSpec(spec, item, warnings, aliasToName = new Map()) {
    if (!spec || /^none$/i.test(spec)) return '';
    const hops = spec.split(',').map((h) => h.trim()).filter(Boolean);
    if (!hops.length || hops.length > MAX_JUMP_DEPTH) {
      warnings.push(`ProxyJump "${spec}" ignored (empty or over ${MAX_JUMP_DEPTH} hops)`);
      return '';
    }
    let previousId = '';
    for (const hopSpec of hops) {
      const match = /^(?:([A-Za-z0-9][A-Za-z0-9._-]*)@)?(\[[^\]]+\]|[A-Za-z0-9][A-Za-z0-9._-]*)(?::(\d{1,5}))?$/.exec(hopSpec);
      if (!match) {
        warnings.push(`ProxyJump hop "${hopSpec}" could not be parsed — chain not linked`);
        return '';
      }
      const [, user, rawHost, rawPort] = match;
      const hostname = rawHost.replace(/^\[|\]$/g, '');
      const known = this.getHostRecord(hopSpec)
        ?? this.getHostRecord(hostname)
        ?? this.getHostRecord(aliasToName.get(hostname) ?? '')
        ?? this.resolveHost(hopSpec)
        ?? this.resolveHost(hostname);
      let hopId;
      if (known && !user && !rawPort) {
        hopId = known.id;
      } else if (known && known.host === hostname
        && (!user || known.username === user)
        && (!rawPort || known.port === Number(rawPort))) {
        hopId = known.id;
      } else {
        const username = user || item.username || item.user || '';
        if (!username) {
          warnings.push(`ProxyJump hop "${hopSpec}" has no username and none to inherit — chain not linked`);
          return '';
        }
        let name = hostname;
        for (let n = 2; this.getHostRecord(name); n += 1) name = `${hostname} (${n})`;
        const placeholder = this.upsertHost({
          name, host: hostname, port: rawPort ? Number(rawPort) : 22,
          username, auth: 'agent',
          notes: 'Placeholder created from an imported ProxyJump — review auth and trust its host key.',
          jumpHostId: previousId,
        });
        warnings.push(`ProxyJump hop "${hopSpec}" imported as placeholder host "${name}" — review its auth and trust its fingerprint`);
        hopId = placeholder.id;
      }
      if (previousId && hopId) {
        const record = this.getHostRecord(hopId);
        if (record && !record.jumpHostId) {
          this.upsertHost({ ...record, jumpHostId: previousId });
        }
      }
      previousId = hopId;
    }
    return previousId;
  }

  /** Records that reference a host: jobs, tunnels, workspace bindings. */
  relatedToHost(record) {
    const mine = (r) => r.hostId === record.id || r.host === record.name;
    return {
      jobs: this.#readJobs().filter(mine),
      tunnels: this.#readTunnels().tunnels
        .filter((t) => t.hostId === record.id || t.hostId === record.name),
      workspaces: this.#readWorkspaces().workspaces.filter(mine),
    };
  }

  /**
   * Jump dependents still block deletion: silently clearing another
   * host's jumpHostId would reroute its traffic direct. Everything
   * else cascades (0.6.4). Route checks this BEFORE stopping
   * tunnels/unmounting so a blocked delete changes nothing.
   */
  assertHostDeletable(record) {
    const dependents = this.#readHosts().filter((h) => h.jumpHostId === record.id);
    if (dependents.length) {
      throw new Error(
        `"${record.name}" is the jump host for ${dependents.map((h) => `"${h.name}"`).join(', ')}; `
        + 'change their Jump host first');
    }
  }

  /**
   * Delete a host AND its related records (0.6.4): job records,
   * tunnel definitions+runtime+logs, remote-workspace bindings,
   * pasted key, and the pinned host key (unless another configured
   * host shares the endpoint). Process-level cleanup (stopping
   * tunnel processes, unmounting SSHFS, unregistering workspaces,
   * removing placeholder/mountpoint dirs) is the route's job before
   * calling this; remote files are never touched. A still-running
   * remote job process is not killed — its record is removed.
   */
  deleteHost(idOrName) {
    const hosts = this.#readHosts();
    const record = resolveHostRecord(hosts, idOrName);
    if (!record) throw new Error(unknownHostMessage(String(idOrName ?? ''), hosts));
    this.assertHostDeletable(record);
    const related = this.relatedToHost(record);
    const removed = {
      jobs: related.jobs.length,
      runningJobs: related.jobs.filter((j) => j.status === 'running').length,
      tunnels: related.tunnels.length,
      workspaces: related.workspaces.length,
    };
    if (related.jobs.length) {
      const ids = new Set(related.jobs.map((j) => j.id));
      this.#writeJobs(this.#readJobs().filter((j) => !ids.has(j.id)));
    }
    if (related.tunnels.length) {
      const state = this.#readTunnels();
      const ids = new Set(related.tunnels.map((t) => t.id));
      state.tunnels = state.tunnels.filter((t) => !ids.has(t.id));
      for (const id of ids) {
        delete state.runtime[id];
        try { fs.unlinkSync(path.join(this.tunnelLogsDir, `${id}.log`)); }
        catch { /* already gone */ }
      }
      this.#writeTunnels(state);
    }
    if (related.workspaces.length) {
      const state = this.#readWorkspaces();
      const ids = new Set(related.workspaces.map((w) => w.id));
      state.workspaces = state.workspaces.filter((w) => !ids.has(w.id));
      if (ids.has(state.activeId)) {
        state.activeId = state.workspaces[state.workspaces.length - 1]?.id ?? '';
      }
      this.#writeWorkspaces(state);
    }
    if (record.keyFile) {
      try { fs.unlinkSync(record.keyFile); } catch { /* already gone */ }
    }
    const endpointShared = hosts.some((h) => h !== record
      && h.host === record.host && h.port === record.port);
    if (!endpointShared) {
      try { removeTrustedKeys(this.knownHostsFile, record); } catch { /* best effort */ }
    }
    this.#writeHosts(hosts.filter((h) => h !== record));
    return { deleted: record.name, id: record.id, removed };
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

  listJobs(hostKey) {
    const jobs = this.#readJobs();
    if (!hostKey) return jobs.slice().reverse();
    // Any host reference form filters; an unknown one falls back to a
    // raw match so jobs of a deleted/renamed host stay listable.
    const record = this.resolveHost(hostKey);
    const match = record
      ? (j) => j.hostId === record.id || j.host === record.name
      : (j) => j.host === hostKey || j.hostId === hostKey;
    return jobs.filter(match).slice().reverse();
  }

  updateJob(id, patch) {
    const jobs = this.#readJobs();
    const job = jobs.find((j) => j.id === id);
    if (!job) return undefined;
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.#writeJobs(jobs);
    return job;
  }

  /**
   * A job is orphaned when neither its stable hostId nor its stored
   * host name matches a configured host (host deleted; legacy
   * name-only records included). Rename keeps the id, so renamed
   * hosts' jobs are never orphaned. Disabled hosts still exist.
   */
  #orphanPredicate() {
    const hosts = this.#readHosts();
    const ids = new Set(hosts.map((h) => h.id));
    const names = new Set(hosts.map((h) => h.name));
    return (job) => !(job.hostId && ids.has(job.hostId))
      && !(job.host && names.has(job.host));
  }

  /** Jobs annotated with hostDeleted for the Settings panel. */
  annotateJobs(jobs) {
    const isOrphan = this.#orphanPredicate();
    return jobs.map((job) => ({ ...job, hostDeleted: isOrphan(job) }));
  }

  orphanedJobs() {
    const isOrphan = this.#orphanPredicate();
    return this.#readJobs().filter(isOrphan);
  }

  /**
   * Remove orphaned job RECORDS only (0.6.4 Clear button). The
   * server computes the orphan set itself; no client-supplied ids
   * are honoured. A still-running remote process on the deleted
   * host is not killed — there is no host left to reach it through.
   */
  clearOrphanedJobs() {
    const isOrphan = this.#orphanPredicate();
    const jobs = this.#readJobs();
    const kept = jobs.filter((job) => !isOrphan(job));
    const removedJobs = jobs.filter(isOrphan);
    if (removedJobs.length) this.#writeJobs(kept);
    return {
      removed: removedJobs.length,
      runningRemoved: removedJobs.filter((j) => j.status === 'running').length,
    };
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
    const name = validateDisplayName(input?.name ?? '', 'workspace name');
    const hostInput = String(input?.host ?? '').trim();
    const hostRecord = this.resolveHost(hostInput);
    if (!hostRecord) throw new Error(unknownHostMessage(hostInput, this.#readHosts()));
    const host = hostRecord.name;
    const remotePath = validateRemoteWorkspacePath(input?.remotePath ?? '');
    if (!remotePath) throw new Error('remotePath is required (absolute /... or ~/...)');
    const state = this.#readWorkspaces();
    const existing = state.workspaces.find((w) => w.name === name);
    const now = new Date().toISOString();
    const record = {
      id: existing?.id ?? newId('ws'),
      name,
      host,
      hostId: hostRecord.id,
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

  renameWorkspace(idOrName, newName) {
    const name = validateDisplayName(newName ?? '', 'workspace name');
    const state = this.#readWorkspaces();
    const record = state.workspaces.find((w) => w.id === idOrName || w.name === idOrName);
    if (!record) throw new Error(`unknown remote workspace "${idOrName}"`);
    const clash = state.workspaces.find((w) => w !== record
      && w.name.toLowerCase() === name.toLowerCase());
    if (clash) throw new Error(`a workspace named "${clash.name}" already exists`);
    record.name = name;
    record.updatedAt = new Date().toISOString();
    this.#writeWorkspaces(state);
    return { ...record, active: state.activeId === record.id };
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

  // ---- SSH tunnels (0.5.0) ---------------------------------------------------
  // Definitions + runtime pids in tunnels.json (0600). A tunnel binds
  // one host; forwarding itself is an `ssh -N` process managed by
  // lib/tunnel.js. No secrets here (auth stays on the host record).
  #readTunnels() {
    const data = readJson(this.tunnelsFile, { tunnels: [], runtime: {} });
    return {
      tunnels: Array.isArray(data?.tunnels) ? data.tunnels : [],
      runtime: (data?.runtime && typeof data.runtime === 'object') ? data.runtime : {},
    };
  }

  #writeTunnels(state) {
    this.ensureDirs();
    writeJsonAtomic(this.tunnelsFile, state, 0o600);
  }

  listTunnels() {
    const { tunnels, runtime } = this.#readTunnels();
    return tunnels.map((t) => {
      const host = this.getHostRecord(t.hostId)
        ?? (() => { try { return this.resolveHost(t.hostId); } catch { return undefined; } })();
      return {
        ...t,
        hostName: host?.name ?? '(host deleted)',
        hostKnown: Boolean(host),
        runtime: runtime[t.id] ?? { state: 'stopped' },
      };
    });
  }

  getTunnel(idOrName) {
    const key = String(idOrName ?? '');
    const { tunnels, runtime } = this.#readTunnels();
    const tunnel = tunnels.find((t) => t.id === key || t.name === key);
    if (!tunnel) return undefined;
    const host = this.getHostRecord(tunnel.hostId)
      ?? (() => { try { return this.resolveHost(tunnel.hostId); } catch { return undefined; } })();
    return {
      ...tunnel,
      hostName: host?.name ?? '(host deleted)',
      hostKnown: Boolean(host),
      runtime: runtime[tunnel.id] ?? { state: 'stopped' },
    };
  }

  upsertTunnel(input) {
    const state = this.#readTunnels();
    const existing = (input?.id
      ? state.tunnels.find((t) => t.id === String(input.id)) : undefined)
      ?? state.tunnels.find((t) => t.name === String(input?.name ?? '').trim());
    const clean = validateTunnelInput(input, { existing });
    const host = this.resolveHost(clean.hostId);
    if (!host) throw new Error(unknownHostMessage(clean.hostId, this.#readHosts()));
    clean.hostId = host.id;
    const clash = state.tunnels.find((t) => t !== existing
      && t.name.toLowerCase() === clean.name.toLowerCase());
    if (clash) throw new Error(`a tunnel named "${clash.name}" already exists; pick another name`);
    // Local/dynamic listen sockets live on this machine: two tunnels
    // cannot claim the same listen host:port (auto-pick 0 exempt).
    if (clean.type !== 'remote' && clean.listenPort !== 0) {
      const conflict = state.tunnels.find((t) => t !== existing
        && t.type !== 'remote' && t.listenPort === clean.listenPort
        && (t.listenHost === clean.listenHost
          || !isLoopbackBind(t.listenHost) || !isLoopbackBind(clean.listenHost)));
      if (conflict) {
        throw new Error(
          `listen port ${clean.listenPort} is already used by tunnel "${conflict.name}"`);
      }
    }
    const now = new Date().toISOString();
    const { warnings, ...fields } = clean;
    const record = {
      ...fields,
      id: existing?.id ?? newId('tun'),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const idx = existing ? state.tunnels.indexOf(existing) : -1;
    if (idx >= 0) state.tunnels[idx] = record; else state.tunnels.push(record);
    this.#writeTunnels(state);
    return { ...this.getTunnel(record.id), warnings };
  }

  deleteTunnel(idOrName) {
    const state = this.#readTunnels();
    const key = String(idOrName ?? '');
    const record = state.tunnels.find((t) => t.id === key || t.name === key);
    if (!record) throw new Error(`unknown tunnel "${idOrName}"`);
    state.tunnels = state.tunnels.filter((t) => t.id !== record.id);
    delete state.runtime[record.id];
    this.#writeTunnels(state);
    return record;
  }

  /** Persist runtime state (pid, desired state, restarts, last error). */
  updateTunnelRuntime(id, patch) {
    const state = this.#readTunnels();
    state.runtime[id] = {
      ...(state.runtime[id] ?? {}), ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.#writeTunnels(state);
    return state.runtime[id];
  }
}
