// Remote workspaces without SSHFS (core idea adapted from
// flymysql/dsh-remote, MIT — architecture only, no code copied):
//
//   A remote workspace binds ONE SSH host + ONE remote directory.
//   dsh itself only knows local workspace dirs, so each remote
//   workspace gets a local placeholder dir under
//   $DSH_HOME/ssh/workspaces/<id>/ carrying a meta file
//   (.dsh-ssh-workspace.json: workspace id, host name, remotePath).
//   The placeholder is registered via ctx.workspaceRegistry.create
//   when available, so a dsh session opened in that workspace has
//   cwd = placeholder dir; tool calls resolve the binding from
//   exec.agent.session.header.cwd (the same seam dsh-remote uses)
//   and act on the remote host over SSH. Files are NOT mirrored or
//   mounted — reads/writes/search/exec run on the remote.
//
// Binding resolution order for ssh_ws_* tools:
//   1. explicit `workspace` argument (name or id)
//   2. session cwd inside a placeholder dir (meta file / registry)
//   3. active workspace (/ssh ws use <name>, Settings, or last created)
// A session cwd that is set but NOT a placeholder is a local session:
// explicit workspace arg still works, but we never silently guess a
// different binding from cwd alone beyond the documented active one.
//
// Remote operations are small POSIX sh scripts sent over the existing
// OpenSSH connection (ControlMaster reuse from lib/ssh.js). Every
// path is confined under the workspace root twice: lexically here,
// and remotely after symlink resolution (realpath/python3 fallback).
import fs from 'node:fs';
import path from 'node:path';
import { shquote } from './ssh.js';
import { validateFolderName } from './clone.js';

export const META_FILE = '.dsh-ssh-workspace.json';

/** Normalize a workspace-relative path; refuse escapes. '' = root. */
export function normalizeRelPath(value, { allowRoot = true } = {}) {
  let rel = String(value ?? '').trim();
  if (rel === '.' || rel === './') rel = '';
  if (/[\0-\x1f\x7f]/.test(rel)) throw new Error('path contains control characters');
  if (rel.startsWith('/') || rel.startsWith('~')) {
    throw new Error(`path must be workspace-relative, got "${rel}"`);
  }
  const parts = [];
  for (const part of rel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new Error(`path escapes the workspace root: "${value}"`);
    parts.push(part);
  }
  const out = parts.join('/');
  if (!out && !allowRoot) throw new Error('path must name a file inside the workspace');
  return out;
}

// Remote prologue: expand ~ in root, resolve root + target, confine.
// Sets ROOT (physical), TARGET (physical-or-lexical under ROOT), REL.
// Exits 42 on escape, 43 when root is not a directory.
// $1 = root as configured, $2 = relative path ('' for root itself).
const PROLOGUE = [
  'root=$1; rel=$2',
  'case "$root" in "~") root=$HOME;; "~/"*) root=$HOME/${root#\\~/};; esac',
  '[ -d "$root" ] || { echo "dsh-ssh: workspace root is not a directory: $root" >&2; exit 43; }',
  'ROOT=$(cd -- "$root" 2>/dev/null && pwd -P) || exit 43',
  'resolve_path() {',
  '  if command -v realpath >/dev/null 2>&1; then realpath -m -- "$1" 2>/dev/null && return 0; fi',
  '  if command -v python3 >/dev/null 2>&1; then python3 -c \'import os,sys; print(os.path.realpath(sys.argv[1]))\' "$1" && return 0; fi',
  '  printf %s "$1"',
  '}',
  'if [ -n "$rel" ]; then TARGET=$(resolve_path "$ROOT/$rel"); else TARGET=$ROOT; fi',
  'case "$TARGET" in "$ROOT"|"$ROOT"/*) ;; *) echo "dsh-ssh: path escapes workspace root: $rel" >&2; exit 42;; esac',
].join('\n');

function script(body) {
  return `set -u\n${PROLOGUE}\n${body}\n`;
}

export class RemoteWorkspaceManager {
  constructor({ store, runner, config, env = process.env, logger, getWorkspaceRegistry } = {}) {
    this.store = store;
    this.runner = runner;
    this.config = config;
    this.env = env;
    this.logger = logger;
    this.getWorkspaceRegistry = getWorkspaceRegistry ?? (() => undefined);
  }

  // ---- registry / placeholder dirs -------------------------------------------
  localDirFor(ws) {
    return ws.localDir || path.join(this.store.workspacesDir, ws.id);
  }

  /** Create placeholder dir + meta only (no dsh workspace registration). */
  ensurePlaceholder(ws) {
    const localDir = this.localDirFor(ws);
    this.store.ensureDirs();
    fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
    const meta = {
      plugin: 'dsh-ssh', workspaceId: ws.id, name: ws.name,
      host: ws.host, hostId: ws.hostId, remotePath: ws.remotePath,
    };
    fs.writeFileSync(path.join(localDir, META_FILE), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
    const updated = this.store.updateWorkspaceState(ws.id, { localDir }) ?? ws;
    return { workspace: updated, localDir };
  }

  /** Create placeholder dir + meta, register with dsh when possible. */
  async ensureRegistered(ws) {
    const { localDir } = this.ensurePlaceholder(ws);
    let workspace = { registered: false, registryAvailable: false, localDir };
    try {
      const registry = this.getWorkspaceRegistry();
      if (registry && typeof registry.create === 'function') {
        workspace.registryAvailable = true;
        let existing;
        if (typeof registry.resolveByPath === 'function') {
          existing = await registry.resolveByPath(localDir).catch(() => undefined);
        }
        const title = `SSH: ${ws.name} (${ws.host}:${ws.remotePath})`;
        const created = existing ?? await registry.create(localDir, title);
        workspace = {
          registered: true, registryAvailable: true, localDir,
          workspaceId: created?.id != null ? String(created.id) : (ws.workspaceId || undefined),
          title: created?.title ?? title,
        };
      }
    } catch (error) {
      workspace.hint = `workspaceRegistry registration failed (${error?.message ?? error}); add ${localDir} as a workspace manually`;
    }
    if (!workspace.registryAvailable) {
      workspace.hint = `this dsh has no workspaceRegistry; add ${localDir} as a workspace manually, or use ssh_ws_* tools with workspace="${ws.name}"`;
    }
    const patch = { localDir };
    if (workspace.workspaceId) patch.workspaceId = workspace.workspaceId;
    const updated = this.store.updateWorkspaceState(ws.id, patch) ?? ws;
    return { workspace: updated, registration: workspace };
  }

  // register:false (dsh 0.4 EditProject "Add folder" pick): binding +
  // placeholder only — the host appends the placeholder as an extra
  // folder of the edited project, so registering a separate dsh
  // workspace would duplicate it. Existing project folders untouched.
  async create(input, { register = true } = {}) {
    const ws = this.store.upsertWorkspace(input);
    // Verify the remote dir exists before declaring success.
    const record = this.store.requireHost(ws.hostId ?? ws.host);
    const probe = await this.#run(record, ws, '', 'printf ok', { timeoutSeconds: 30 });
    if (probe.exitCode !== 0) {
      throw new Error(
        `remote workspace dir check failed on ${ws.host}:${ws.remotePath} `
        + `(exit ${probe.exitCode}): ${(probe.stderr || probe.stdout).trim().slice(0, 300)}`,
      );
    }
    const { workspace, registration } = register
      ? await this.ensureRegistered(ws)
      : (() => {
        const placed = this.ensurePlaceholder(ws);
        return {
          workspace: placed.workspace,
          registration: { registered: false, registryAvailable: false, localDir: placed.localDir },
        };
      })();
    this.store.setActiveWorkspace(workspace.id);
    return { ...workspace, active: true, registration };
  }

  list() {
    return this.store.listWorkspaces().map((ws) => {
      const record = this.store.getHostRecord(ws.hostId ?? ws.host)
        ?? (() => { try { return this.store.resolveHost(ws.hostId ?? ws.host); } catch { return undefined; } })();
      return {
        ...ws,
        host: record?.name ?? ws.host,
        hostId: record?.id ?? ws.hostId,
        localDir: this.localDirFor(ws),
        hostEnabled: record?.enabled !== false,
        hostKnown: Boolean(record),
      };
    });
  }

  /** Rename a workspace (manage list); placeholder meta follows. */
  async rename(idOrName, newName) {
    const renamed = this.store.renameWorkspace(idOrName, newName);
    try { await this.ensureRegistered(renamed); } catch { /* meta refresh best effort */ }
    return this.list().find((w) => w.id === renamed.id) ?? renamed;
  }

  async remove(idOrName) {
    const ws = this.store.getWorkspace(idOrName);
    if (!ws) throw new Error(`unknown remote workspace "${idOrName}"`);
    let unregistered = false;
    try {
      const registry = this.getWorkspaceRegistry();
      if (registry && typeof registry.delete === 'function' && ws.workspaceId) {
        await registry.delete(ws.workspaceId);
        unregistered = true;
      }
    } catch { /* best effort */ }
    const localDir = this.localDirFor(ws);
    // Remove only our placeholder (meta file proves ownership).
    try {
      if (fs.existsSync(path.join(localDir, META_FILE))) {
        fs.rmSync(localDir, { recursive: true, force: true });
      }
    } catch { /* leave it; reported below */ }
    this.store.deleteWorkspace(ws.id);
    return { deleted: ws.name, id: ws.id, unregistered, localDir };
  }

  /** Re-register all placeholders (registry arrived late / startup). */
  async registerAll() {
    const out = [];
    for (const ws of this.store.listWorkspaces()) {
      try { out.push(await this.ensureRegistered(ws)); }
      catch (error) { this.logger?.warn?.(`dsh-ssh: register workspace ${ws.name} failed: ${error?.message ?? error}`); }
    }
    return out;
  }

  // ---- binding resolution ------------------------------------------------------
  /** Resolve from a local cwd: placeholder dir (or subdir) -> workspace. */
  resolveFromCwd(cwd) {
    if (!cwd) return undefined;
    const base = path.resolve(String(cwd));
    const root = path.resolve(this.store.workspacesDir);
    if (base !== root && !base.startsWith(root + path.sep)) return undefined;
    // Walk up to the placeholder dir carrying our meta file.
    let dir = base;
    while (dir === root || dir.startsWith(root + path.sep)) {
      const metaPath = path.join(dir, META_FILE);
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const ws = this.store.getWorkspace(meta.workspaceId) ?? this.store.getWorkspace(meta.name);
          if (ws) return ws;
        } catch { return undefined; }
      }
      if (dir === root) break;
      dir = path.dirname(dir);
    }
    return undefined;
  }

  /**
   * Pick the workspace for a tool call.
   * execCtx: tool run context; execCtx.agent.session.header.cwd binds.
   */
  resolveBinding({ workspace, execCtx } = {}) {
    if (workspace) {
      const ws = this.store.getWorkspace(String(workspace));
      if (!ws) {
        const known = this.store.listWorkspaces().map((w) => w.name).join(', ') || '(none)';
        throw new Error(`unknown remote workspace "${workspace}". Known: ${known}. Create one in Settings > SSH or /ssh ws create <name> <host> <remotePath>.`);
      }
      return { ws, via: 'explicit' };
    }
    const cwd = execCtx?.agent?.session?.header?.cwd;
    const fromCwd = this.resolveFromCwd(cwd);
    if (fromCwd) return { ws: fromCwd, via: 'session-cwd' };
    const active = this.store.activeWorkspace();
    if (active) return { ws: active, via: cwd ? 'active-fallback' : 'active' };
    throw new Error('no remote workspace configured. Create one in Settings > SSH (Remote workspaces) or /ssh ws create <name> <host> <remotePath>.');
  }

  // ---- remote execution helpers --------------------------------------------------
  async #run(record, ws, rel, body, { input, timeoutSeconds, collectBytes } = {}) {
    // Script via sh -c (not heredoc) so stdin stays free for payloads
    // such as base64 file content in write().
    const full = `sh -c ${shquote(script(body))} dsh-ssh-ws ${shquote(ws.remotePath)} ${shquote(rel)}`;
    return this.runner.execScript(record, full, { input, timeoutSeconds, collectBytes });
  }

  #hostFor(ws) {
    return this.store.requireHost(ws.hostId ?? ws.host);
  }

  #failIfError(op, ws, rel, result) {
    if (result.timedOut) throw new Error(`ssh_ws_${op} timed out on ${ws.host}:${ws.remotePath}/${rel}`);
    if (result.exitCode === 42) throw new Error(`path escapes the workspace root: "${rel}"`);
    if (result.exitCode === 43) throw new Error(`workspace root is not a directory on ${ws.host}: ${ws.remotePath}`);
    if (result.exitCode !== 0) {
      throw new Error(`ssh_ws_${op} failed on ${ws.host} (exit ${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`);
    }
  }

  // ---- file operations -------------------------------------------------------------
  async read(ws, relPath, { startLine, endLine } = {}) {
    const rel = normalizeRelPath(relPath, { allowRoot: false });
    const cap = this.config.maxWorkspaceFileBytes;
    const body = [
      '[ -f "$TARGET" ] || { echo "dsh-ssh: not a file: $rel" >&2; exit 44; }',
      'size=$(wc -c < "$TARGET" | tr -d " ")',
      'if [ "$size" -gt 0 ] && ! grep -Iq \'\' "$TARGET" 2>/dev/null; then echo "dsh-ssh: binary file ($size bytes); use ssh_download" >&2; exit 45; fi',
      `printf 'DSHSSH size=%s\\n' "$size"`,
      `head -c ${cap} -- "$TARGET"`,
    ].join('\n');
    const result = await this.#run(this.#hostFor(ws), ws, rel, body, {
      timeoutSeconds: 60, collectBytes: cap + 4096,
    });
    if (result.exitCode === 45) throw new Error(`"${rel}" is a binary file on ${ws.host}; use ssh_download instead`);
    if (result.exitCode === 44) throw new Error(`not a file in workspace ${ws.name}: "${rel}"`);
    this.#failIfError('read', ws, rel, result);
    const nl = result.stdout.indexOf('\n');
    const header = nl >= 0 ? result.stdout.slice(0, nl) : '';
    const size = Number(/size=(\d+)/.exec(header)?.[1] ?? NaN);
    let content = nl >= 0 ? result.stdout.slice(nl + 1) : '';
    const truncated = Number.isFinite(size) && size > cap;
    let lineRange;
    if (startLine || endLine) {
      const lines = content.split('\n');
      const from = Math.max(1, Number(startLine) || 1);
      const to = Math.min(lines.length, Number(endLine) || lines.length);
      content = lines.slice(from - 1, to).join('\n');
      lineRange = { startLine: from, endLine: to, totalLinesShown: lines.length };
    }
    return {
      workspace: ws.name, host: ws.host, path: rel,
      size: Number.isFinite(size) ? size : undefined,
      truncated, ...(truncated ? { note: `file exceeds maxWorkspaceFileBytes=${cap}; showing first ${cap} bytes` } : {}),
      ...(lineRange ?? {}),
      content,
    };
  }

  async write(ws, relPath, content) {
    const rel = normalizeRelPath(relPath, { allowRoot: false });
    const text = String(content ?? '');
    const bytes = Buffer.byteLength(text, 'utf8');
    const cap = this.config.maxWorkspaceFileBytes;
    if (bytes > cap) throw new Error(`content is ${bytes} bytes, over maxWorkspaceFileBytes=${cap}; use ssh_upload for large files`);
    const body = [
      'dir=$(dirname -- "$TARGET")',
      'mkdir -p -- "$dir" || exit 46',
      // Re-confine after mkdir: a pre-existing symlink dir must not
      // redirect the write outside the root.
      'realdir=$(cd -- "$dir" 2>/dev/null && pwd -P) || exit 46',
      'case "$realdir" in "$ROOT"|"$ROOT"/*) ;; *) echo "dsh-ssh: path escapes workspace root: $rel" >&2; exit 42;; esac',
      '[ -L "$TARGET" ] && { echo "dsh-ssh: refusing to write through symlink: $rel" >&2; exit 47; }',
      'tmp="$dir/.dsh-ssh-write-$$"',
      'base64 -d > "$tmp" || { rm -f "$tmp"; exit 48; }',
      'mv -- "$tmp" "$TARGET" || { rm -f "$tmp"; exit 48; }',
      `printf 'wrote %s bytes\\n' ${bytes}`,
    ].join('\n');
    const result = await this.#run(this.#hostFor(ws), ws, rel, body, {
      input: Buffer.from(text, 'utf8').toString('base64'),
      timeoutSeconds: 60,
    });
    if (result.exitCode === 47) throw new Error(`refusing to write through symlink "${rel}" in workspace ${ws.name}`);
    this.#failIfError('write', ws, rel, result);
    return { workspace: ws.name, host: ws.host, path: rel, bytes, ok: true };
  }

  async edit(ws, relPath, oldText, newText) {
    const rel = normalizeRelPath(relPath, { allowRoot: false });
    if (!oldText) throw new Error('oldText is required');
    const current = await this.read(ws, rel);
    if (current.truncated) {
      throw new Error(`"${rel}" exceeds maxWorkspaceFileBytes; edit via ssh_ws_exec or raise the cap`);
    }
    const occurrences = current.content.split(oldText).length - 1;
    if (occurrences === 0) throw new Error(`oldText not found in "${rel}" (workspace ${ws.name})`);
    if (occurrences > 1) throw new Error(`oldText occurs ${occurrences} times in "${rel}"; include more context to make it unique`);
    const next = current.content.replace(oldText, String(newText ?? ''));
    const written = await this.write(ws, rel, next);
    return { ...written, edited: true };
  }

  async listFiles(ws, relPath = '', { depth = 2, maxEntries = 500 } = {}) {
    const rel = normalizeRelPath(relPath);
    const d = Math.min(6, Math.max(1, Number(depth) || 2));
    const cap = Math.min(2000, Math.max(1, Number(maxEntries) || 500));
    const ignores = (this.config.workspaceIgnoreDirs ?? [])
      .map((name) => `-name ${shquote(name)}`).join(' -o ');
    const prune = ignores ? `\\( ${ignores} \\) -prune -o` : '';
    const body = [
      '[ -d "$TARGET" ] || { echo "dsh-ssh: not a directory: $rel" >&2; exit 44; }',
      'cd -- "$TARGET" || exit 44',
      `find . -maxdepth ${d} ${prune} -print 2>/dev/null | sort | head -n ${cap + 1} | while IFS= read -r p; do`,
      '  [ "$p" = "." ] && continue',
      '  if [ -d "$p" ]; then printf \'dir\\t%s\\n\' "${p#./}";',
      '  elif [ -L "$p" ]; then printf \'link\\t%s\\n\' "${p#./}";',
      '  else printf \'file\\t%s\\n\' "${p#./}"; fi',
      'done',
    ].join('\n');
    const result = await this.#run(this.#hostFor(ws), ws, rel, body, {
      timeoutSeconds: 60, collectBytes: 1024 * 1024,
    });
    if (result.exitCode === 44) throw new Error(`not a directory in workspace ${ws.name}: "${rel || '.'}"`);
    this.#failIfError('list', ws, rel, result);
    const lines = result.stdout.split('\n').filter(Boolean);
    const truncated = lines.length > cap;
    const entries = lines.slice(0, cap).map((line) => {
      const tab = line.indexOf('\t');
      return { type: line.slice(0, tab), path: line.slice(tab + 1) };
    });
    return {
      workspace: ws.name, host: ws.host, path: rel || '.',
      depth: d, entries, truncated,
      ...(truncated ? { note: `more than ${cap} entries; narrow the path or depth` } : {}),
    };
  }

  async search(ws, query, { mode = 'content', regex = false, maxMatches = 200, relPath = '' } = {}) {
    const rel = normalizeRelPath(relPath);
    const q = String(query ?? '');
    if (!q) throw new Error('query is required');
    if (/[\0\n]/.test(q)) throw new Error('query must be a single line');
    const cap = Math.min(1000, Math.max(1, Number(maxMatches) || 200));
    const ignores = (this.config.workspaceIgnoreDirs ?? []);
    let body;
    if (mode === 'name') {
      const prune = ignores.length
        ? `\\( ${ignores.map((n) => `-name ${shquote(n)}`).join(' -o ')} \\) -prune -o`
        : '';
      body = [
        '[ -d "$TARGET" ] || exit 44',
        'cd -- "$TARGET" || exit 44',
        `find . ${prune} -iname ${shquote(`*${q}*`)} -print 2>/dev/null | sort | head -n ${cap + 1}`,
      ].join('\n');
    } else if (mode === 'content') {
      const exclude = ignores.map((n) => `--exclude-dir=${shquote(n)}`).join(' ');
      body = [
        '[ -d "$TARGET" ] || exit 44',
        'cd -- "$TARGET" || exit 44',
        // -I skips binary, -n line numbers; exit 1 = no matches (ok).
        `grep -rnI ${regex ? '-E' : '-F'} ${exclude} -e ${shquote(q)} -- . 2>/dev/null | head -n ${cap + 1} | cut -c1-300`,
        'exit 0',
      ].join('\n');
    } else {
      throw new Error('mode must be "content" or "name"');
    }
    const result = await this.#run(this.#hostFor(ws), ws, rel, body, {
      timeoutSeconds: 120, collectBytes: 1024 * 1024,
    });
    if (result.exitCode === 44) throw new Error(`not a directory in workspace ${ws.name}: "${rel || '.'}"`);
    this.#failIfError('search', ws, rel, result);
    const lines = result.stdout.split('\n').filter(Boolean);
    const truncated = lines.length > cap;
    const matches = lines.slice(0, cap).map((line) => {
      const clean = line.replace(/^\.\//, '');
      if (mode === 'name') return { path: clean };
      const m = /^([^:]+):(\d+):(.*)$/.exec(clean);
      return m ? { path: m[1], line: Number(m[2]), text: m[3].trim() } : { text: clean };
    });
    return {
      workspace: ws.name, host: ws.host, query: q, mode,
      matches, truncated,
      ...(truncated ? { note: `more than ${cap} matches; narrow the query` } : {}),
    };
  }

  /** Short command with cwd inside the workspace (rel subdir confined). */
  async exec(ws, command, { cwd = '', timeoutSeconds } = {}) {
    const rel = normalizeRelPath(cwd);
    if (!command || !String(command).trim()) throw new Error('command is required');
    // Verify confinement + resolve the absolute remote cwd first, then
    // run the user's command there via the normal exec path.
    const probe = await this.#run(this.#hostFor(ws), ws, rel, [
      '[ -d "$TARGET" ] || { echo "dsh-ssh: not a directory: $rel" >&2; exit 44; }',
      'printf %s "$TARGET"',
    ].join('\n'), { timeoutSeconds: 30 });
    if (probe.exitCode === 44) throw new Error(`not a directory in workspace ${ws.name}: "${rel || '.'}"`);
    this.#failIfError('exec', ws, rel, probe);
    const remoteCwd = probe.stdout.trim();
    const result = await this.runner.exec(this.#hostFor(ws), command, {
      cwd: remoteCwd, timeoutSeconds,
    });
    return { workspace: ws.name, remoteCwd, ...result };
  }

  /** Heavy/long job detached on the workspace host, cwd = workspace. */
  async jobStart(ws, command, { cwd = '', label } = {}) {
    const rel = normalizeRelPath(cwd);
    const probe = await this.#run(this.#hostFor(ws), ws, rel, [
      '[ -d "$TARGET" ] || { echo "dsh-ssh: not a directory: $rel" >&2; exit 44; }',
      'printf %s "$TARGET"',
    ].join('\n'), { timeoutSeconds: 30 });
    if (probe.exitCode === 44) throw new Error(`not a directory in workspace ${ws.name}: "${rel || '.'}"`);
    this.#failIfError('job', ws, rel, probe);
    const job = await this.runner.jobStart(this.#hostFor(ws), command, {
      cwd: probe.stdout.trim(), label: label || `ws:${ws.name}`,
    });
    return { workspace: ws.name, ...job };
  }

  /**
   * Browse remote directories for the Settings folder picker.
   * User-initiated (Settings route), so any absolute/~/ path is
   * allowed — confinement applies to agent workspace tools, not to
   * the user choosing a workspace root.
   */
  async browse(record, remotePath = '~') {
    const target = String(remotePath ?? '~').trim() || '~';
    if (/[\0-\x1f\x7f]/.test(target) || target.startsWith('-')) {
      throw new Error('invalid remote path');
    }
    const body = [
      'p=$1',
      'case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#\\~/};; esac',
      '[ -d "$p" ] || { echo "dsh-ssh: not a directory: $p" >&2; exit 44; }',
      'cd -- "$p" || exit 44',
      'printf \'DSHSSH cwd=%s\\n\' "$(pwd -P)"',
      'for e in .* *; do',
      '  [ "$e" = "." ] || [ "$e" = ".." ] && continue',
      '  [ -d "$e" ] && printf \'dir\\t%s\\n\' "$e"',
      'done | sort | head -n 500',
    ].join('\n');
    const full = `sh -c ${shquote(`set -u\n${body}`)} dsh-ssh-browse ${shquote(target)}`;
    const result = await this.runner.execScript(record, full, {
      timeoutSeconds: 30, collectBytes: 512 * 1024,
    });
    if (result.exitCode === 44) throw new Error(`not a directory on ${record.name}: ${target}`);
    if (result.exitCode !== 0) {
      throw new Error(`browse failed on ${record.name} (exit ${result.exitCode}): ${(result.stderr || '').trim().slice(0, 300)}`);
    }
    const lines = result.stdout.split('\n').filter(Boolean);
    const cwd = /^DSHSSH cwd=(.*)$/.exec(lines[0] ?? '')?.[1] ?? target;
    const dirs = lines.slice(1)
      .filter((l) => l.startsWith('dir\t'))
      .map((l) => l.slice(4));
    const parent = cwd === '/' ? '/' : cwd.replace(/\/[^/]+\/?$/, '') || '/';
    const entries = dirs.map((name) => ({
      name,
      path: `${cwd.replace(/\/$/, '')}/${name}`,
      hidden: name.startsWith('.'),
    }));
    return { host: record.name, path: cwd, parent, dirs, entries, truncated: dirs.length >= 500 };
  }

  /**
   * Create one folder inside a remote parent (picker "New folder").
   * Name is a single validated segment; parent is user-chosen like
   * browse(). Trust/jump gates ride the normal exec path.
   */
  async mkdir(record, parentPath, name) {
    const folder = validateFolderName(name);
    const target = String(parentPath ?? '~').trim() || '~';
    if (/[\0-\x1f\x7f]/.test(target) || target.startsWith('-')) {
      throw new Error('invalid remote path');
    }
    const body = [
      'p=$1',
      'case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#\\~/};; esac',
      '[ -d "$p" ] || { echo "dsh-ssh: not a directory: $p" >&2; exit 44; }',
      // Folder name travels as $2, never interpolated into the script:
      // a name like x$(id>pwned)z must stay a literal folder name.
      '[ -e "$p/$2" ] && { echo "dsh-ssh: already exists" >&2; exit 45; }',
      'mkdir -- "$p/$2" || exit 46',
      'printf \'DSHSSH created=%s/%s\\n\' "$(cd -- "$p" && pwd -P)" "$2"',
    ].join('\n');
    const full = `sh -c ${shquote(`set -u\n${body}`)} dsh-ssh-mkdir ${shquote(target)} ${shquote(folder)}`;
    const result = await this.runner.execScript(record, full, { timeoutSeconds: 30 });
    if (result.exitCode === 45) {
      throw new Error(`"${folder}" already exists in ${target} on ${record.name}`);
    }
    if (result.exitCode === 44) throw new Error(`not a directory on ${record.name}: ${target}`);
    if (result.exitCode !== 0) {
      throw new Error(`create folder failed on ${record.name} (exit ${result.exitCode}): ${(result.stderr || '').trim().slice(0, 300)}`);
    }
    const created = /^DSHSSH created=(.*)$/m.exec(result.stdout)?.[1]
      ?? `${target.replace(/\/$/, '')}/${folder}`;
    return { host: record.name, parent: target, name: folder, path: created };
  }
}
