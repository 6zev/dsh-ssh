// OpenSSH client wrapper. Everything runs the system ssh/scp binaries
// via child_process with argument arrays — host/user/port are never
// interpolated into a local shell string. The remote command IS a shell
// command by design (that's the tool's job); values the plugin itself
// splices into it (cwd, job paths) are single-quote escaped.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { newId } from './store.js';

export function shquote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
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
  }

  #secretsOf(record) {
    return [record?.password].filter(Boolean);
  }

  #askpassEnv(record) {
    // Password auth without sshpass: OpenSSH >= 8.4 honours
    // SSH_ASKPASS_REQUIRE=force. The helper echoes the password from the
    // child env only — it never appears in argv or on disk.
    this.store.ensureDirs();
    const helper = path.join(this.store.dataDir, 'askpass.sh');
    if (!fs.existsSync(helper)) {
      fs.writeFileSync(helper, '#!/bin/sh\nprintf %s "$DSH_SSH_ASKPASS_PASSWORD"\n', { mode: 0o700 });
      try { fs.chmodSync(helper, 0o700); } catch { /* best effort */ }
    }
    return {
      SSH_ASKPASS: helper,
      SSH_ASKPASS_REQUIRE: 'force',
      DSH_SSH_ASKPASS_PASSWORD: record.password,
      DISPLAY: this.env.DISPLAY || ':0',
    };
  }

  /** Common ssh/scp options for a host record. portFlag: '-p' ssh, '-P' scp. */
  connectionArgs(record, portFlag = '-p') {
    const cfg = this.config;
    const args = [
      portFlag, String(record.port),
      '-o', `ConnectTimeout=${cfg.connectTimeoutSeconds}`,
      '-o', `StrictHostKeyChecking=${record.strictHostKeyChecking || cfg.strictHostKeyChecking}`,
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
    if (cfg.connectionReuse && process.platform !== 'win32' && portFlag === '-p') {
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

  destination(record) {
    return `${record.username}@${record.host}`;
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
  envFor(record) { return this.#envFor(record); }
  secretsOf(record) { return this.#secretsOf(record); }

  #envFor(record) {
    return record.auth === 'password' && record.password ? this.#askpassEnv(record) : undefined;
  }

  /** Run one remote shell command. Returns run() result + host echo. */
  async exec(record, command, { cwd, timeoutSeconds } = {}) {
    if (!command || !String(command).trim()) throw new Error('command is required');
    const timeout = Math.min(
      Math.max(1, Number(timeoutSeconds) || this.config.defaultTimeoutSeconds),
      this.config.maxTimeoutSeconds,
    );
    const workdir = cwd || record.defaultCwd || '';
    const remote = workdir
      ? `cd -- ${shquote(workdir)} && { ${command}\n}`
      : String(command);
    const args = [...this.connectionArgs(record), this.destination(record), remote];
    const result = await this.run(this.sshBinary, args, {
      timeoutMs: timeout * 1000,
      extraEnv: this.#envFor(record),
      secrets: this.#secretsOf(record),
    });
    return { host: record.name, command: String(command), cwd: workdir || undefined, timeoutSeconds: timeout, ...result };
  }

  /**
   * Run a plugin-generated POSIX sh script on the remote, optionally
   * feeding stdin (e.g. base64 file content) and collecting exact,
   * un-truncated stdout up to collectBytes. Used by lib/workspace.js;
   * callers embed only shquote()d literals in the script.
   */
  async execScript(record, script, { input, timeoutSeconds = 60, collectBytes } = {}) {
    const timeout = Math.min(
      Math.max(1, Number(timeoutSeconds) || 60),
      this.config.maxTimeoutSeconds,
    );
    const args = [...this.connectionArgs(record), this.destination(record), String(script)];
    const result = await this.run(this.sshBinary, args, {
      timeoutMs: timeout * 1000,
      input,
      extraEnv: this.#envFor(record),
      secrets: this.#secretsOf(record),
      collectBytes: collectBytes ?? this.config.maxOutputBytes * 4,
      exactStdout: true,
    });
    return { host: record.name, timeoutSeconds: timeout, ...result };
  }

  async testConnection(record) {
    const result = await this.exec(record, 'printf "dsh-ssh-ok %s %s\\n" "$(hostname)" "$(uname -srm)"', {
      timeoutSeconds: Math.max(15, this.config.connectTimeoutSeconds + 5),
    });
    return {
      host: record.name,
      ok: result.exitCode === 0 && result.stdout.includes('dsh-ssh-ok'),
      exitCode: result.exitCode,
      detail: (result.stdout || result.stderr).trim().slice(0, 300),
      durationMs: result.durationMs,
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
      ? `cd -- ${shquote(workdir)} || exit 127\n${command}\n`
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
    const result = await this.run(this.scpBinary, args, {
      timeoutMs: timeout * 1000, extraEnv: this.#envFor(record), secrets: this.#secretsOf(record),
    });
    return { host: record.name, localPath: local, remotePath: remote, bytes: stat.isFile() ? stat.size : undefined, ...result };
  }

  async download(record, remotePath, localPath, { recursive = false, timeoutSeconds } = {}) {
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
    const result = await this.run(this.scpBinary, args, {
      timeoutMs: timeout * 1000, extraEnv: this.#envFor(record), secrets: this.#secretsOf(record),
    });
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
