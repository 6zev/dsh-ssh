// SSH tunnels (0.5.0): managed `ssh -N` forwarding processes.
//
// Types: local (-L, listen here -> target via remote), remote (-R,
// listen on the remote -> target from here), dynamic (-D, SOCKS5
// proxy here). Definitions + runtime pids persist in tunnels.json;
// processes are spawned detached with output to a per-tunnel log, so
// they survive a plugin reload and are re-adopted by pid + cmdline
// marker (the generated-config alias `dsh-ssh-tun-<id>` is in argv).
// A monitor restarts crashed tunnels with capped exponential backoff
// while the desired state is "running" — except auth/host-key/forward
// failures, which never auto-retry (a wrong password must not become
// ten login rounds). Start resolves only once the forward is truly
// established (local listen probe / ssh verbose marker), not after a
// fixed settle guess. ProxyJump chains and the host-key trust gate
// apply exactly as for exec.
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
  try { process.kill(pid, 0); } catch { return false; }
  try {
    // A zombie is dead for our purposes (parent has not reaped it).
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    if (stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] === 'Z') return false;
  } catch { /* no /proc: liveness is all we have */ }
  return true;
}

/** Failures retrying cannot fix — never feed them to the restart loop. */
const NON_RETRYABLE = /permission denied|authentication failed|host key verification failed|remote host identification has changed|remote port forwarding failed|address already in use|cannot assign requested address|bad owner or permissions|no such identity|load key .*?: (invalid|error)/i;

export function classifyTunnelError(text) {
  return NON_RETRYABLE.test(String(text ?? '')) ? 'fatal' : 'transient';
}

/** ssh -v lines proving auth + forward setup completed. */
const ESTABLISHED_MARKER = /entering interactive session|local forwarding listening|remote forward success|dynamic forwarding listening/i;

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
    this.starting = new Map(); // id -> in-flight start Promise (start lock)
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
    if (this.starting.has(tunnel.id)) state = 'starting';
    else if (running) state = 'running';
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

  /** Every live pid carrying this tunnel's cmdline marker (Linux). */
  #markerPids(tunnel) {
    const alias = tunnelAlias(tunnel);
    const pids = [];
    let entries = [];
    try { entries = fs.readdirSync('/proc'); } catch { return pids; }
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid === process.pid || !pidAlive(pid)) continue;
      const cmdline = procCmdline(pid);
      if (cmdline?.some((arg) => arg.includes(alias))) pids.push(pid);
    }
    return pids;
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
   * Start a tunnel, idempotently: concurrent starts (tool + UI, two
   * tabs, auto-start vs manual) share one in-flight attempt and one
   * process. Resolves only once the forward is truly established.
   */
  async start(idOrName, { restart = false } = {}) {
    const tunnel = this.store.getTunnel(String(idOrName ?? ''));
    if (!tunnel) throw new Error(`unknown tunnel "${idOrName}"`);
    const inFlight = this.starting.get(tunnel.id);
    if (inFlight) return inFlight;
    const attempt = this.#startOnce(tunnel, { restart });
    this.starting.set(tunnel.id, attempt);
    try {
      return await attempt;
    } finally {
      if (this.starting.get(tunnel.id) === attempt) this.starting.delete(tunnel.id);
    }
  }

  async #probeListen(tunnel, port) {
    return new Promise((resolve) => {
      const sock = net.connect(port, tunnel.listenHost);
      const done = (ok) => { sock.destroy(); resolve(ok); };
      sock.setTimeout(400, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    });
  }

  async #startOnce(tunnel, { restart = false } = {}) {
    if (tunnel.enabled === false) throw new Error(`tunnel "${tunnel.name}" is disabled`);
    const current = this.status(tunnel);
    if (current.running) {
      // Reap duplicate orphans from an older race; keep the recorded pid.
      for (const pid of this.#markerPids(tunnel)) {
        if (pid !== current.pid) {
          try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
        }
      }
      return current;
    }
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
      '-o', 'LogLevel=VERBOSE',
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
    const logOffset = fs.fstatSync(logFd).size;
    let child;
    try {
      child = spawn(this.runner.sshBinary, args, {
        detached: true,
        env: { ...this.env, ...(this.runner.envFor(record, { alias }) ?? {}) },
        stdio: ['ignore', logFd, logFd],
      });
    } finally {
      fs.closeSync(logFd);
    }
    const runtime = {
      state: 'starting',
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
    let exitInfo;
    let established = false;
    const freshLog = () => {
      try {
        const fd = fs.openSync(logFile, 'r');
        try {
          const size = fs.fstatSync(fd).size;
          if (size <= logOffset) return '';
          const buf = Buffer.alloc(size - logOffset);
          fs.readSync(fd, buf, 0, buf.length, logOffset);
          return buf.toString('utf8');
        } finally { fs.closeSync(fd); }
      } catch { return ''; }
    };
    child.on('error', (error) => { spawnError = error; });
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      this.children.delete(tunnel.id);
      const latest = this.store.getTunnel(tunnel.id);
      if (!latest) return;
      const wanted = latest.runtime?.desired === 'running';
      const detail = `ssh exited (code ${code ?? '—'}${signal ? `, ${signal}` : ''})`;
      if (!wanted) {
        this.store.updateTunnelRuntime(tunnel.id, {
          state: 'stopped', pid: undefined,
          lastError: code ? detail : '',
        });
        return;
      }
      if (!established) {
        // #startOnce owns failure handling while establishment is
        // pending (classification, no-retry, clear error). Just record.
        this.store.updateTunnelRuntime(tunnel.id, { pid: undefined, lastError: detail });
        return;
      }
      const tail = freshLog();
      if (classifyTunnelError(tail) === 'fatal') {
        this.store.updateTunnelRuntime(tunnel.id, {
          state: 'failed', desired: 'stopped', pid: undefined,
          lastError: `${detail}: ${tail.trim().slice(-300)}`,
        });
        this.logger?.warn?.(`dsh-ssh: tunnel ${tunnel.name} fatal failure, not restarting`);
        return;
      }
      this.store.updateTunnelRuntime(tunnel.id, {
        state: 'restarting', pid: undefined, lastError: detail,
      });
      this.#scheduleRestart(latest);
    });
    // Wait until truly established: ssh verbose marker (all types)
    // or the local listen socket accepting (local/dynamic). Slow
    // jump/WAN auth and late forward refusal must not read as success.
    const timeoutMs = (this.config.tunnelStartTimeoutSeconds ?? 20) * 1000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (spawnError || exitInfo || !pidAlive(child.pid)) break;
      if (ESTABLISHED_MARKER.test(freshLog())) { established = true; break; }
      if (tunnel.type !== 'remote' && await this.#probeListen(tunnel, listenPort)) {
        established = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    if (!established) {
      const tail = freshLog().trim().slice(-500);
      const timedOut = !spawnError && !exitInfo && pidAlive(child.pid);
      if (timedOut) {
        try { process.kill(-child.pid, 'SIGTERM'); }
        catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
      }
      const message = spawnError?.message
        || (timedOut
          ? `not established within ${timeoutMs / 1000}s${tail ? `: ${tail}` : ''}`
          : tail || 'ssh exited before the forward was established');
      const fatal = timedOut || classifyTunnelError(message) === 'fatal';
      // Cancel any restart an exit handler may have armed, and never
      // auto-retry auth/host-key/forward failures (fail2ban risk).
      const timer = this.timers.get(tunnel.id);
      if (timer) { clearTimeout(timer); this.timers.delete(tunnel.id); }
      this.children.delete(tunnel.id);
      this.store.updateTunnelRuntime(tunnel.id, {
        state: fatal ? 'failed' : 'restarting',
        desired: fatal ? 'stopped' : (this.store.getTunnel(tunnel.id)?.runtime?.desired ?? 'stopped'),
        pid: undefined,
        lastError: message,
      });
      if (!fatal && this.store.getTunnel(tunnel.id)?.runtime?.desired === 'running') {
        this.#scheduleRestart(this.store.getTunnel(tunnel.id));
      }
      const error = new Error(`tunnel "${tunnel.name}" failed to start: ${message}`);
      error.nonRetryable = fatal;
      throw error;
    }
    this.store.updateTunnelRuntime(tunnel.id, { state: 'running', lastError: '' });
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
        if (error?.nonRetryable) {
          this.store.updateTunnelRuntime(tunnel.id, {
            state: 'failed', desired: 'stopped',
            lastError: String(error?.message ?? error),
          });
          return;
        }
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
    // Kill EVERY process carrying this tunnel's marker — the recorded
    // child, adopted processes, and orphans left by any older race.
    // Identity is the cmdline marker, never a bare recycled pid.
    const killAll = (signal) => {
      const pids = new Set(this.#markerPids(tunnel));
      const child = this.children.get(tunnel.id);
      if (child?.pid) pids.add(child.pid);
      const runtime = this.store.getTunnel(tunnel.id)?.runtime ?? {};
      if (this.#isOurProcess(tunnel, runtime)) pids.add(runtime.pid);
      for (const pid of pids) {
        try { process.kill(-pid, signal); }
        catch { try { process.kill(pid, signal); } catch { /* gone */ } }
      }
      return pids;
    };
    killAll('SIGTERM');
    // If a start is in flight, killing its child makes it fail fast;
    // wait for it to settle so it cannot resurrect state afterwards.
    const inFlight = this.starting.get(tunnel.id);
    if (inFlight) await inFlight.catch(() => {});
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline
      && (this.children.has(tunnel.id) || this.#markerPids(tunnel).length)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.#markerPids(tunnel).length) {
      killAll('SIGKILL');
      const killDeadline = Date.now() + 1000;
      while (Date.now() < killDeadline && this.#markerPids(tunnel).length) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    this.children.delete(tunnel.id);
    const timer2 = this.timers.get(tunnel.id);
    if (timer2) { clearTimeout(timer2); this.timers.delete(tunnel.id); }
    this.store.updateTunnelRuntime(tunnel.id, {
      state: 'stopped', desired: 'stopped', pid: undefined, restarts: 0,
    });
    return this.status(this.store.getTunnel(tunnel.id));
  }

  async restart(idOrName) {
    await this.stop(idOrName);
    return this.start(idOrName);
  }

  /**
   * Create/update a tunnel definition. Editing a running tunnel's
   * spec restarts it immediately so the live process never keeps
   * forwarding the old spec while the UI shows the new one;
   * disabling a running tunnel stops it. Returns the record plus
   * `restarted`/`stopped` flags and any restart warning.
   */
  async update(input) {
    const before = input?.id
      ? this.store.getTunnel(String(input.id))
      : this.store.getTunnel(String(input?.name ?? ''));
    const wasDesired = before?.runtime?.desired === 'running';
    const wasRunning = before ? this.status(before).running : false;
    const record = this.store.upsertTunnel(input);
    const specFields = ['hostId', 'type', 'listenHost', 'listenPort', 'targetHost', 'targetPort'];
    const specChanged = before
      && specFields.some((f) => String(before[f] ?? '') !== String(record[f] ?? ''));
    const warnings = [...(record.warnings ?? [])];
    let restarted = false;
    let stopped = false;
    if (before && (wasRunning || wasDesired)) {
      if (record.enabled === false) {
        await this.stop(record.id).catch(() => {});
        stopped = true;
      } else if (specChanged) {
        try {
          await this.restart(record.id);
          restarted = true;
        } catch (error) {
          warnings.push(
            `saved, but restarting with the new spec failed: ${error?.message ?? error}`);
        }
      }
    }
    return { ...this.store.getTunnel(record.id), warnings, restarted, stopped };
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
          if (this.children.has(tunnel.id) || this.starting.has(tunnel.id)) continue;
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
