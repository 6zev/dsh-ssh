// Workspace mounts: SSHFS-mount a host's remote directory onto a local
// mountpoint, then register that mountpoint as a dsh workspace
// (ctx.workspaceRegistry.create) when the running dsh provides it.
// dsh workspaces are durable records over LOCAL directories only —
// there is no remote filesystem backend — so SSHFS is the bridge.
// Everything spawns via argument arrays; secrets go through the same
// SSH_ASKPASS env as ssh/scp, never argv/logs.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import os from 'node:os';
import crypto from 'node:crypto';
import { validateRemoteWorkspacePath } from './store.js';
import { strictValueFor } from './hostkey.js';

export const MARKER_FILE = '.dsh-ssh-mount.json';

const SYSTEM_DIRS = ['/', '/etc', '/usr', '/bin', '/sbin', '/proc', '/sys', '/dev',
  '/boot', '/lib', '/lib64', '/var', '/opt', '/root'];
const SYSTEM_PREFIXES = ['/etc/', '/usr/', '/bin/', '/sbin/', '/proc/', '/sys/', '/dev/', '/boot/'];

export function sshfsInstallHint(platform = process.platform) {
  if (platform === 'darwin') {
    return 'install macFUSE (https://macfuse.github.io) then sshfs (brew install --cask macfuse && brew install gromgit/fuse/sshfs-mac), allow the system extension, and restart dsh';
  }
  if (platform === 'win32') {
    return 'install WinFsp + SSHFS-Win (https://github.com/winfsp/sshfs-win); note SSHFS-Win mounts drive letters/UNC paths, so workspace registration on Windows is best-effort — prefer running dsh on Linux/macOS for mounts';
  }
  return 'install sshfs: Debian/Ubuntu `sudo apt install sshfs`, Arch `sudo pacman -S sshfs`, Fedora `sudo dnf install fuse-sshfs`';
}

function expandHome(p) {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return path.join(homedir(), p.slice(2));
  return p;
}

export class MountManager {
  /**
   * deps: { store, runner, config, env, logger, getWorkspaceRegistry }
   * getWorkspaceRegistry: () => ctx.workspaceRegistry | undefined
   * (feature-detected per call; older dsh may not have it).
   */
  constructor({ store, runner, config, env = process.env, logger, getWorkspaceRegistry } = {}) {
    this.store = store;
    this.runner = runner;
    this.config = config;
    this.env = env;
    this.logger = logger;
    this.getWorkspaceRegistry = getWorkspaceRegistry ?? (() => undefined);
    this.sshfsBinary = config.sshfsBinary || env.DSH_SSHFS_BINARY || 'sshfs';
    this.fusermountBinary = config.fusermountBinary || env.DSH_FUSERMOUNT_BINARY || 'fusermount';
    this.umountBinary = config.umountBinary || env.DSH_UMOUNT_BINARY || 'umount';
    this.mountBinary = config.mountBinary || env.DSH_MOUNT_BINARY || 'mount';
    this.procMountsFile = config.procMountsFile || env.DSH_PROC_MOUNTS_FILE || '/proc/mounts';
    this.platform = env.DSH_SSH_PLATFORM || process.platform;
  }

  resolveMountpoint(record) {
    if (record.mountpoint) return path.resolve(expandHome(record.mountpoint));
    // Default derives from the stable id (display names may contain
    // spaces/parentheses). A pre-0.3.4 mounts/<name> dir keeps being
    // used so existing mounts/registrations do not move.
    const byId = path.join(this.store.mountsDir, record.id ?? record.name);
    const legacy = path.join(this.store.mountsDir, record.name);
    if (legacy !== byId && fs.existsSync(legacy)) return legacy;
    return byId;
  }

  /** Throws with a clear reason when the mountpoint is unsafe to use. */
  validateMountpoint(record, mountpoint = this.resolveMountpoint(record)) {
    const mp = path.resolve(mountpoint);
    if (SYSTEM_DIRS.includes(mp) || SYSTEM_PREFIXES.some((p) => mp.startsWith(p))) {
      throw new Error(`mountpoint ${mp} is a system directory; pick a dedicated empty directory`);
    }
    if (mp === path.resolve(homedir())) {
      throw new Error('mountpoint must not be your home directory itself');
    }
    if (mp === path.resolve(this.store.dshHome) || mp === path.resolve(this.store.dataDir)) {
      throw new Error('mountpoint must not be $DSH_HOME or the plugin data dir itself');
    }
    let stat;
    try { stat = fs.lstatSync(mp); } catch { stat = undefined; }
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error(`mountpoint ${mp} is a symlink; use the real path`);
      if (!stat.isDirectory()) throw new Error(`mountpoint ${mp} exists and is not a directory`);
      const entries = fs.readdirSync(mp).filter((e) => e !== MARKER_FILE);
      if (entries.length > 0) {
        // Non-empty: only acceptable when it is a live mount (checked by
        // caller) — never mount over someone's files.
        throw new Error(`mountpoint ${mp} is a non-empty directory not created by dsh-ssh; pick an empty/dedicated directory`);
      }
      const marker = this.#readMarker(mp);
      if (marker && ((marker.hostId && record.id && marker.hostId !== record.id)
        || (!marker.hostId && marker.host && marker.host !== record.name))) {
        throw new Error(`mountpoint ${mp} belongs to host "${marker.host}"; pick another mountpoint`);
      }
    }
    return mp;
  }

  #readMarker(mp) {
    try { return JSON.parse(fs.readFileSync(path.join(mp, MARKER_FILE), 'utf8')); }
    catch { return undefined; }
  }

  #ensureMountpoint(record, mp) {
    fs.mkdirSync(mp, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(mp, 0o700); } catch { /* best effort */ }
    try {
      fs.writeFileSync(path.join(mp, MARKER_FILE),
        `${JSON.stringify({ host: record.name, hostId: record.id, createdBy: 'dsh-ssh' })}\n`, { mode: 0o600 });
    } catch { /* marker is bookkeeping only */ }
  }

  /** Is `mp` currently a mountpoint? /proc/mounts first, `mount` fallback. */
  async isMounted(mp) {
    const target = path.resolve(mp);
    try {
      const text = fs.readFileSync(this.procMountsFile, 'utf8');
      for (const line of text.split('\n')) {
        const fields = line.split(' ');
        if (fields.length < 2) continue;
        const mountpoint = fields[1].replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\');
        if (path.resolve(mountpoint) === target) return true;
      }
      // proc file readable and authoritative on Linux: no match = not mounted.
      if (this.platform === 'linux') return false;
    } catch { /* fall through to `mount` */ }
    try {
      const result = await this.runner.run(this.mountBinary, [], { timeoutMs: 5000 });
      if (result.exitCode !== 0) return false;
      return result.stdout.split('\n').some((line) => {
        const m = / on (.+?) \(/.exec(line) ?? / on (.+?) type /.exec(line);
        return m && path.resolve(m[1]) === target;
      });
    } catch {
      return false;
    }
  }

  async #statOk(mp, timeoutMs = 2500) {
    let timer;
    try {
      const stat = await Promise.race([
        fs.promises.stat(mp),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('stat timeout')), timeoutMs); }),
      ]);
      return stat.isDirectory();
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  #registry() {
    try {
      const registry = this.getWorkspaceRegistry();
      return registry && typeof registry.create === 'function' ? registry : undefined;
    } catch {
      return undefined;
    }
  }

  #workspaceInfo(record, mp) {
    const registry = this.#registry();
    const title = `SSH: ${record.name}`;
    if (!registry) {
      return {
        registered: Boolean(record.workspaceId),
        id: record.workspaceId || undefined,
        title,
        registryAvailable: false,
        hint: `this dsh has no workspaceRegistry; add ${mp} as a workspace/project manually in the dsh UI (title "${title}"), or just use the path directly`,
      };
    }
    let found;
    try {
      const list = typeof registry.list === 'function' ? registry.list() : [];
      found = (list ?? []).find((w) => w && (w.id === record.workspaceId
        || (w.path && path.resolve(w.path) === path.resolve(mp))));
    } catch { found = undefined; }
    return {
      registered: Boolean(found),
      id: found?.id ?? (record.workspaceId || undefined),
      title: found?.title ?? title,
      registryAvailable: true,
    };
  }

  async status(record) {
    const mp = this.resolveMountpoint(record);
    const base = {
      host: record.name,
      hostId: record.id,
      remoteWorkspacePath: record.remoteWorkspacePath || undefined,
      mountpoint: mp,
      readOnly: record.readOnly === true,
      autoMount: record.autoMount === true,
      workspace: this.#workspaceInfo(record, mp),
    };
    if (!record.remoteWorkspacePath) return { ...base, state: 'unconfigured' };
    const mounted = await this.isMounted(mp);
    if (!mounted) return { ...base, state: 'not-mounted' };
    const ok = await this.#statOk(mp);
    return { ...base, state: ok ? 'mounted' : 'stale' };
  }

  async statusAll(records) {
    return Promise.all(records.map((r) => this.status(r)));
  }

  #sshfsArgs(record, mp) {
    const remote = validateRemoteWorkspacePath(record.remoteWorkspacePath);
    const chain = this.runner.chainOf(record);
    const options = [
      'reconnect',
      'ServerAliveInterval=15',
      'ServerAliveCountMax=3',
      `ConnectTimeout=${this.config.connectTimeoutSeconds}`,
      'cache_timeout=5',
      'dir_cache=yes',
      // follow_symlinks deliberately off (default): remote symlinks stay
      // remote-side instead of escaping the mount on the dsh host.
    ];
    if (record.readOnly) options.push('ro');
    if (chain.length > 1) {
      // ProxyJump: sshfs drives ssh itself, so hand it the generated
      // chain config via ssh_command and address the target by alias.
      // Per-hop auth/trust/port live in the config blocks; passing the
      // direct-host options here would override them for every hop.
      let configFile = this.runner.configFileFor(record);
      if (/[\s,]/.test(configFile)) {
        // sshfs -o parsing cannot carry spaces/commas in ssh_command;
        // link the config to a plain temp path instead.
        const link = path.join(os.tmpdir(),
          `dsh-ssh-${crypto.createHash('sha256').update(configFile).digest('hex').slice(0, 12)}.conf`);
        try { fs.unlinkSync(link); } catch { /* new */ }
        fs.symlinkSync(configFile, link);
        configFile = link;
      }
      options.push(`ssh_command=ssh -F ${configFile}`);
      return [`${this.runner.destination(record)}:${remote}`, mp, '-o', options.join(',')];
    }
    options.push(
      `StrictHostKeyChecking=${strictValueFor(record, this.config)}`,
      `UserKnownHostsFile=${this.store.knownHostsFile}`,
      `port=${record.port}`,
    );
    if (record.auth === 'password') {
      options.push('PreferredAuthentications=password,keyboard-interactive', 'PubkeyAuthentication=no');
    } else {
      options.push('BatchMode=yes');
    }
    if (record.auth === 'keyPath' && record.keyPath) {
      options.push(`IdentityFile=${expandHome(record.keyPath)}`, 'IdentitiesOnly=yes');
    }
    if (record.auth === 'keyPaste' && record.keyFile) {
      options.push(`IdentityFile=${record.keyFile}`, 'IdentitiesOnly=yes');
    }
    return [`${this.runner.destination(record)}:${remote}`, mp, '-o', options.join(',')];
  }

  async #registerWorkspace(record, mp) {
    const registry = this.#registry();
    if (!registry) return this.#workspaceInfo(record, mp);
    const workspace = await registry.create(mp, `SSH: ${record.name}`);
    const id = workspace?.id ? String(workspace.id) : '';
    if (id && id !== record.workspaceId) {
      this.store.updateHostState(record.id ?? record.name, { workspaceId: id });
      record.workspaceId = id;
    }
    return {
      registered: true, id: id || undefined,
      title: workspace?.title ?? `SSH: ${record.name}`, registryAvailable: true,
    };
  }

  async mount(record) {
    this.runner.assertHostKeyTrusted(record);
    if (record.enabled === false) throw new Error(`SSH host "${record.name}" is disabled in Settings > SSH`);
    if (!record.remoteWorkspacePath) {
      throw new Error(`host "${record.name}" has no remoteWorkspacePath; set it in Settings > SSH first`);
    }
    validateRemoteWorkspacePath(record.remoteWorkspacePath);
    const mp = this.resolveMountpoint(record);
    const current = await this.status(record);
    if (current.state === 'mounted') {
      return { ...current, alreadyMounted: true, workspace: await this.#registerWorkspace(record, mp) };
    }
    if (current.state === 'stale') {
      throw new Error(`mountpoint ${mp} is stale (mounted but not responding); use remount`);
    }
    this.validateMountpoint(record, mp);
    this.store.ensureDirs();
    this.#ensureMountpoint(record, mp);
    let result;
    try {
      result = await this.runner.run(this.sshfsBinary, this.#sshfsArgs(record, mp), {
        timeoutMs: Math.max(15000, (this.config.connectTimeoutSeconds + 10) * 1000),
        extraEnv: this.runner.envFor(record),
        secrets: this.runner.secretsOf(record),
      });
    } catch (error) {
      if (/not found/.test(error.message)) {
        throw new Error(`sshfs binary not found on the dsh host — ${sshfsInstallHint(this.platform)}`);
      }
      throw error;
    }
    if (result.exitCode !== 0) {
      throw new Error(`sshfs mount failed for ${record.name} (exit ${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`);
    }
    const workspace = await this.#registerWorkspace(record, mp);
    this.logger?.info?.(`dsh-ssh: mounted ${record.name}:${record.remoteWorkspacePath} at ${mp}`);
    return { ...(await this.status(record)), workspace };
  }

  async unmount(record, { force = false, unregister } = {}) {
    const mp = this.resolveMountpoint(record);
    if (!(await this.isMounted(mp))) {
      return { ...(await this.status(record)), alreadyUnmounted: true };
    }
    const attempts = this.platform === 'darwin'
      ? [[this.umountBinary, [mp]]]
      : [
        [this.fusermountBinary, force ? ['-uz', mp] : ['-u', mp]],
        [`${this.fusermountBinary}3`, force ? ['-uz', mp] : ['-u', mp]],
        [this.umountBinary, force ? ['-l', mp] : [mp]],
      ];
    let lastError = '';
    let done = false;
    for (const [binary, args] of attempts) {
      try {
        const result = await this.runner.run(binary, args, { timeoutMs: 15000 });
        if (result.exitCode === 0) { done = true; break; }
        lastError = (result.stderr || result.stdout).trim().slice(0, 300);
        if (/busy/i.test(lastError) && !force) break; // report, never kill processes
      } catch (error) {
        lastError = error.message; // missing binary: try next
      }
    }
    if (!done) {
      throw new Error(`unmount ${mp} failed${/busy/i.test(lastError) ? ' (busy: close files/sessions using it, or retry with force=true for a lazy unmount)' : ''}: ${lastError}`);
    }
    // Default: keep the workspace registration so sessions stay grouped
    // under it while unmounted. Opt out per call or via config.
    const shouldUnregister = unregister ?? this.config.unregisterWorkspaceOnUnmount;
    let workspace = this.#workspaceInfo(record, mp);
    if (shouldUnregister) {
      const registry = this.#registry();
      if (registry && typeof registry.delete === 'function' && record.workspaceId) {
        await registry.delete(record.workspaceId);
        this.store.updateHostState(record.id ?? record.name, { workspaceId: '' });
        record.workspaceId = '';
        workspace = { ...workspace, registered: false, id: undefined };
      }
    }
    this.logger?.info?.(`dsh-ssh: unmounted ${record.name} from ${mp}`);
    return { ...(await this.status(record)), workspace };
  }

  async remount(record, { force = false } = {}) {
    const current = await this.status(record);
    if (current.state === 'mounted' || current.state === 'stale') {
      // Stale mounts often need the lazy detach; only with explicit force
      // or when a normal unmount already failed on a stale mount.
      try {
        await this.unmount(record, { force });
      } catch (error) {
        if (current.state !== 'stale') throw error;
        await this.unmount(record, { force: true });
      }
    }
    return this.mount(record);
  }

  /** Hosts eligible for startup auto-mount. */
  autoMountCandidates(records) {
    return records.filter((r) => r.enabled !== false && r.autoMount === true && r.remoteWorkspacePath);
  }

  /** Fire-and-forget startup mounts; failures logged, never fatal. */
  async autoMountAll(records) {
    const results = [];
    for (const record of this.autoMountCandidates(records)) {
      try {
        results.push({ host: record.name, ok: true, status: await this.mount(record) });
      } catch (error) {
        this.logger?.warn?.(`dsh-ssh: auto-mount ${record.name} failed: ${error?.message ?? error}`);
        results.push({ host: record.name, ok: false, error: String(error?.message ?? error) });
      }
    }
    return results;
  }
}
