// SSH tunnels (0.5.0): managed `ssh -N` forwarding processes.
//
// Types: local (-L, listen here -> target via remote), remote (-R,
// listen on the remote -> target from here), dynamic (-D, SOCKS5
// proxy here). Definitions + runtime pids persist in tunnels.json;
// processes are spawned detached with output to a per-tunnel log, so
// they survive a plugin reload and are re-adopted by pid + cmdline
// marker (the generated-config alias `dsh-ssh-tun-<id>` is in argv).
// A monitor restarts crashed tunnels with capped exponential backoff
// while the desired state is "running". ProxyJump chains and the
// host-key trust gate apply exactly as for exec.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isLoopbackBind } from './store.js';

const MAX_RESTARTS = 10;
const LOG_CAP_BYTES = 256 * 1024;

export function tunnelAlias(tunnel) {
  return `dsh-ssh-tun-${tunnel.id}`;
}

export function forwardSpec(tunnel, listenPort = tunnel.listenPort) {
  const listen = `${tunnel.listenHost}:${listenPort}`;
  if (tunnel.type === 'dynamic') return { flag: '-D', spec: listen };
  const target = `${tunnel.targetHost}:${tunnel.targetPort}`;
  return tunnel.type === 'remote'
    ? { flag: '-R', spec: `${listen}:${target}` }
    : { flag: '-L', spec: `${listen}:${target}` };
}

export function endpointSummary(tunnel, runtime = {}) {
  const port = runtime.actualListenPort ?? tunnel.listenPort;
  const listen = `${tunnel.listenHost}:${port === 0 ? 'auto' : port}`;
  if (tunnel.type === 'dynamic') return `SOCKS5 ${listen} via ${tunnel.hostName ?? ''}`.trim();
  const arrow = tunnel.type === 'remote' ? '⇐' : '⇒';
  return `${listen} ${arrow} ${tunnel.targetHost}:${tunnel.targetPort}`;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function procCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  } catch {
    return undefined; // non-Linux or gone: caller falls back to pid-only
  }
}

function procStartTime(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

export class TunnelManager {
  constructor({ store, runner, config, env = process.env, logger } = {}) {
    this.store = store;
    this.runner = runner;
    this.config = config;
    this.env = env;
    this.logger = logger;
    this.children = new Map(); // id -> ChildProcess (this process only)
    this.timers = new Map(); // id -> restart timer
    this.monitor = undefined;
  }

  logFile(tunnel) {
    return path.join(this.store.tunnelLogsDir, `${tunnel.id}.log`);
  }

  /** Is the recorded pid really our tunnel process? */
  #isOurProcess(tunnel, runtime) {
    if (!pidAlive(runtime?.pid)) return false;
    const cmdline = procCmdline(runtime.pid);
    if (cmdline) return cmdline.some((arg) => arg.includes(tunnelAlias(tunnel)));
    // No /proc (macOS): fall back to the recorded start time check
    // being unavailable too — pid liveness is all we have.
    return true;
  }

  /** Live status for one tunnel (reconciles persisted runtime). */
  status(tunnel) {
    const runtime = tunnel.runtime ?? {};
    const running = this.children.has(tunnel.id) || this.#isOurProcess(tunnel, runtime);
    let state = runtime.state ?? 'stopped';
    if (running) state = 'running';
    else if (state === 'running') state = runtime.desired === 'running' ? 'restarting' : 'stopped';
    return {
      ...tunnel,
      state,
      running,
      pid: running ? runtime.pid : undefined,
      actualListenPort: runtime.actualListenPort ?? (tunnel.listenPort || undefined),
      endpoint: endpointSummary(tunnel, runtime),
      restarts: runtime.restarts ?? 0,
      lastError: runtime.lastError || undefined,
      startedAt: runtime.startedAt || undefined,
    };
  }

  list() {
    return this.store.listTunnels().map((t) => this.status(t));
  }

  async #freePort(listenHost) {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, listenHost, () => {
        const { port } = server.address();
        server.close(() => resolve(port));
      });
    });
  }

  async #assertListenFree(tunnel, port) {
    if (tunnel.type === 'remote') return; // socket lives on the remote
    await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', (error) => {
        reject(new Error(
          `listen ${tunnel.listenHost}:${port} is already in use (${error.code}); `
          + 'pick another listen port'));
      });
      server.listen(port, tunnel.listenHost, () => server.close(() => resolve()));
    });
  }

  /**
   * Start a tunnel. Resolves once ssh has survived a short settle
   * window (ExitOnForwardFailure makes bind errors exit fast);
   * rejects with the log tail when it dies immediately.
   */
  async start(idOrName, { restart = false } = {}) {
    const tunnel = this.store.getTunnel(String(idOrName ?? ''));
    if (!tunnel) throw new Error(`unknown tunnel "${idOrName}"`);
    if (tunnel.enabled === false) throw new Error(`tunnel "${tunnel.name}" is disabled`);
    const current = this.status(tunnel);
    if (current.running) return current;
    const record = this.store.requireHost(tunnel.hostId);
    this.runner.assertHostKeyTrusted(record); // whole jump chain
    const listenPort = tunnel.listenPort === 0
      ? await this.#freePort(tunnel.listenHost)
      : tunnel.listenPort;
    await this.#assertListenFree(tunnel, listenPort);
    const alias = tunnelAlias(tunnel);
    const { flag, spec } = forwardSpec(tunnel, listenPort);
    const args = [
      ...this.runner.connectionArgs(record, '-p', { alias, reuse: false }),
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      flag, spec,
      this.runner.destination(record, alias),
    ];
    this.store.ensureDirs();
    const logFile = this.logFile(tunnel);
    try {
      if (fs.statSync(logFile).size > LOG_CAP_BYTES) fs.truncateSync(logFile, 0);
    } catch { /* new log */ }
    const logFd = fs.openSync(logFile, 'a', 0o600);
    const stamp = `\n[dsh-ssh ${new Date().toISOString()}] starting ${tunnel.type} ${spec} via ${record.name}\n`;
    fs.writeSync(logFd, stamp);
    let child;
    try {
      child = spawn(this.runner.sshBinary, args, {
        detached: true,
        env: { ...this.env, ...(this.runner.envFor(record) ?? {}) },
        stdio: ['ignore', logFd, logFd],
      });
    } finally {
      fs.closeSync(logFd);
    }
    const runtime = {
      state: 'running',
      desired: 'running',
      pid: child.pid,
      pidStartTime: procStartTime(child.pid),
      actualListenPort: listenPort,
      startedAt: new Date().toISOString(),
      restarts: restart ? (tunnel.runtime?.restarts ?? 0) : 0,
      lastError: '',
    };
    this.store.updateTunnelRuntime(tunnel.id, runtime);
    this.children.set(tunnel.id, child);
    child.unref();
    let spawnError;
    child.on('error', (error) => { spawnError = error; });
    child.on('exit', (code, signal) => {
      this.children.delete(tunnel.id);
      const latest = this.store.getTunnel(tunnel.id);
      if (!latest) return;
      const wanted = latest.runtime?.desired === 'running';
      const detail = `ssh exited (code ${code ?? '—'}${signal ? `, ${signal}` : ''})`;
      if (wanted) {
        this.store.updateTunnelRuntime(tunnel.id, {
          state: 'restarting', pid: undefined, lastError: detail,
        });
        this.#scheduleRestart(latest);
      } else {
        this.store.updateTunnelRuntime(tunnel.id, {
          state: 'stopped', pid: undefined,
          lastError: code ? detail : '',
        });
      }
    });
    // Settle window: bind/forward/auth failures exit within it.
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (spawnError) {
      this.store.updateTunnelRuntime(tunnel.id, {
        state: 'failed', desired: 'stopped', pid: undefined,
        lastError: spawnError.message,
      });
      throw new Error(`tunnel "${tunnel.name}" failed to start: ${spawnError.message}`);
    }
    if (!this.children.has(tunnel.id) && !pidAlive(child.pid)) {
      const tail = this.logs(tunnel, 20).log.trim().slice(-500);
      this.store.updateTunnelRuntime(tunnel.id, {
        state: 'failed', desired: 'stopped', pid: undefined,
        lastError: tail || 'ssh exited immediately',
      });
      throw new Error(
        `tunnel "${tunnel.name}" failed to start${tail ? `: ${tail}` : ''}`);
    }
    this.logger?.info?.(`dsh-ssh: tunnel ${tunnel.name} ${endpointSummary(tunnel, runtime)} pid=${child.pid}`);
    return this.status(this.store.getTunnel(tunnel.id));
  }

  #scheduleRestart(tunnel) {
    if (this.timers.has(tunnel.id)) return;
    const restarts = (tunnel.runtime?.restarts ?? 0) + 1;
    if (restarts > MAX_RESTARTS) {
      this.store.updateTunnelRuntime(tunnel.id, {
        state: 'failed', desired: 'stopped',
        lastError: `gave up after ${MAX_RESTARTS} restarts: ${tunnel.runtime?.lastError ?? ''}`,
      });
      this.logger?.warn?.(`dsh-ssh: tunnel ${tunnel.name} gave up after ${MAX_RESTARTS} restarts`);
      return;
    }
    const delay = Math.min(60000, 2000 * 2 ** (restarts - 1));
    this.store.updateTunnelRuntime(tunnel.id, { restarts });
    const timer = setTimeout(() => {
      this.timers.delete(tunnel.id);
      const latest = this.store.getTunnel(tunnel.id);
      if (!latest || latest.runtime?.desired !== 'running') return;
      this.start(tunnel.id, { restart: true }).catch((error) => {
        this.store.updateTunnelRuntime(tunnel.id, {
          state: 'restarting', lastError: String(error?.message ?? error),
        });
        this.#scheduleRestart(this.store.getTunnel(tunnel.id));
      });
    }, delay);
    timer.unref?.();
    this.timers.set(tunnel.id, timer);
  }

  async stop(idOrName) {
    const tunnel = this.store.getTunnel(String(idOrName ?? ''));
    if (!tunnel) throw new Error(`unknown tunnel "${idOrName}"`);
    const timer = this.timers.get(tunnel.id);
    if (timer) { clearTimeout(timer); this.timers.delete(tunnel.id); }
    this.store.updateTunnelRuntime(tunnel.id, { desired: 'stopped' });
    const runtime = tunnel.runtime ?? {};
    const child = this.children.get(tunnel.id);
    let killed = false;
    if (child) {
      try { process.kill(-child.pid, 'SIGTERM'); killed = true; }
      catch { try { child.kill('SIGTERM'); killed = true; } catch { /* gone */ } }
    } else if (this.#isOurProcess(tunnel, runtime)) {
      // Adopted process from a previous plugin load: verify identity
      // (cmdline marker) before signalling — never a recycled pid.
      try { process.kill(runtime.pid, 'SIGTERM'); killed = true; } catch { /* gone */ }
    }
    if (killed) {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline
        && (this.children.has(tunnel.id) || pidAlive(runtime.pid))) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (pidAlive(runtime.pid) && this.#isOurProcess(tunnel, runtime)) {
        try { process.kill(runtime.pid, 'SIGKILL'); } catch { /* gone */ }
      }
    }
    this.children.delete(tunnel.id);
    this.store.updateTunnelRuntime(tunnel.id, {
      state: 'stopped', desired: 'stopped', pid: undefined, restarts: 0,
    });
    return this.status(this.store.getTunnel(tunnel.id));
  }

  async restart(idOrName) {
    await this.stop(idOrName);
    return this.start(idOrName);
  }

  logs(tunnelOrId, lines = 100) {
    const tunnel = typeof tunnelOrId === 'object'
      ? tunnelOrId : this.store.getTunnel(String(tunnelOrId ?? ''));
    if (!tunnel) throw new Error(`unknown tunnel "${tunnelOrId}"`);
    const n = Math.min(2000, Math.max(1, Number(lines) || 100));
    let text = '';
    try { text = fs.readFileSync(this.logFile(tunnel), 'utf8'); } catch { text = ''; }
    return {
      id: tunnel.id, name: tunnel.name, lines: n,
      log: text.split('\n').slice(-n).join('\n'),
    };
  }

  /**
   * Startup: adopt still-running tunnel processes from a previous
   * load, restart desired-but-dead ones, and start autoStart tunnels.
   * Also arms a light monitor for adopted processes (child exit
   * events only exist for processes this load spawned).
   */
  async startAuto() {
    const results = [];
    for (const tunnel of this.store.listTunnels()) {
      const status = this.status(tunnel);
      const wanted = tunnel.enabled !== false
        && (tunnel.autoStart === true || tunnel.runtime?.desired === 'running');
      if (status.running) {
        results.push({ name: tunnel.name, ok: true, adopted: true });
        continue;
      }
      if (!wanted) continue;
      try {
        await this.start(tunnel.id);
        results.push({ name: tunnel.name, ok: true });
      } catch (error) {
        this.logger?.warn?.(`dsh-ssh: tunnel ${tunnel.name} auto-start failed: ${error?.message ?? error}`);
        results.push({ name: tunnel.name, ok: false, error: String(error?.message ?? error) });
      }
    }
    if (!this.monitor) {
      this.monitor = setInterval(() => {
        for (const tunnel of this.store.listTunnels()) {
          if (this.children.has(tunnel.id)) continue;
          if (tunnel.runtime?.desired !== 'running') continue;
          if (this.#isOurProcess(tunnel, tunnel.runtime)) continue;
          if (this.timers.has(tunnel.id)) continue;
          this.store.updateTunnelRuntime(tunnel.id, {
            state: 'restarting', pid: undefined,
            lastError: 'tunnel process disappeared',
          });
          this.#scheduleRestart(this.store.getTunnel(tunnel.id));
        }
      }, 15000);
      this.monitor.unref?.();
    }
    return results;
  }
}

export { isLoopbackBind };
