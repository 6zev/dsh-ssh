import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { Store } from '../lib/store.js';
import { SshRunner } from '../lib/ssh.js';
import { MountManager } from '../lib/mount.js';
import { RemoteWorkspaceManager } from '../lib/workspace.js';

// Fake OpenSSH: `ssh [opts] user@host <remote command>` runs the command
// with sh -c and HOME pointed at a sandbox "remote" dir, so job
// lifecycle (setsid/nohup/pid/exit files) is exercised for real.
// Every invocation's argv is appended as JSON to $FAKE_SSH_LOG.
const FAKE_SSH = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SSH_LOG"
# last arg = remote command, second last = destination
for last; do :; done
HOME="$FAKE_REMOTE_HOME" exec sh -c "$last"
`;

// Fake scp: `scp [opts] [--] src dst`; remote side is user@host:path
// mapped under $FAKE_REMOTE_HOME (~/ and relative paths too).
const FAKE_SCP = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2).filter((a) => a !== '--');
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-P' || a === '-o' || a === '-i') { i++; continue; }
  if (a.startsWith('-')) continue;
  positional.push(a);
}
const [src, dst] = positional;
fs.appendFileSync(process.env.FAKE_SSH_LOG, 'scp ' + positional.join(' ') + '\\n');
const resolveSide = (p) => {
  const m = /^[^@]+@[^:]+:(.*)$/.exec(p);
  if (!m) return p;
  let remote = m[1];
  if (remote.startsWith('~/')) remote = remote.slice(2);
  return path.isAbsolute(remote) ? remote : path.join(process.env.FAKE_REMOTE_HOME, remote);
};
const from = resolveSide(src);
const to = resolveSide(dst);
fs.mkdirSync(path.dirname(to), { recursive: true });
fs.cpSync(from, to, { recursive: true });
`;

// Fake sshfs/fusermount: maintain a fake /proc/mounts fixture file.
// sshfs <user@host:path> <mountpoint> -o opts  -> appends a mount line
// fusermount [-u|-uz] <mountpoint>            -> removes it (busy if
//   $FAKE_MOUNT_BUSY_FILE exists and no -z)
const FAKE_SSHFS = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_MOUNT_LOG, 'sshfs ' + JSON.stringify(process.argv.slice(2)) + '\\n');
const positional = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-o') { i++; continue; }
  if (args[i].startsWith('-')) continue;
  positional.push(args[i]);
}
const [remote, mp] = positional;
fs.appendFileSync(process.env.FAKE_PROC_MOUNTS, remote + ' ' + mp.replace(/ /g, '\\\\040') + ' fuse.sshfs rw,nosuid,nodev 0 0\\n');
`;
const FAKE_FUSERMOUNT = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_MOUNT_LOG, 'fusermount ' + JSON.stringify(process.argv.slice(2)) + '\\n');
const args = process.argv.slice(2);
const mp = args[args.length - 1];
const lazy = args.some((a) => a.includes('z') || a === '-l');
if (process.env.FAKE_MOUNT_BUSY_FILE && fs.existsSync(process.env.FAKE_MOUNT_BUSY_FILE) && !lazy) {
  console.error('fusermount: ' + mp + ': Device or resource busy');
  process.exit(1);
}
const lines = fs.readFileSync(process.env.FAKE_PROC_MOUNTS, 'utf8').split('\\n')
  .filter((line) => line && !line.includes(' ' + mp.replace(/ /g, '\\\\040') + ' '));
fs.writeFileSync(process.env.FAKE_PROC_MOUNTS, lines.length ? lines.join('\\n') + '\\n' : '');
`;

export function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-test-'));
  const remoteHome = path.join(root, 'remote-home');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(remoteHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const sshStub = path.join(binDir, 'ssh');
  const scpStub = path.join(binDir, 'scp');
  const sshfsStub = path.join(binDir, 'sshfs');
  const fusermountStub = path.join(binDir, 'fusermount');
  fs.writeFileSync(sshStub, FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(scpStub, FAKE_SCP, { mode: 0o755 });
  fs.writeFileSync(sshfsStub, FAKE_SSHFS, { mode: 0o755 });
  fs.writeFileSync(fusermountStub, FAKE_FUSERMOUNT, { mode: 0o755 });
  const logFile = path.join(root, 'ssh-argv.log');
  fs.writeFileSync(logFile, '');
  const mountLogFile = path.join(root, 'mount-argv.log');
  fs.writeFileSync(mountLogFile, '');
  const procMountsFile = path.join(root, 'proc-mounts');
  fs.writeFileSync(procMountsFile, '');
  const busyFile = path.join(root, 'mount-busy');
  const env = {
    ...process.env,
    DSH_HOME: path.join(root, 'dsh-home'),
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_SSH_LOG: logFile,
    FAKE_MOUNT_LOG: mountLogFile,
    FAKE_PROC_MOUNTS: procMountsFile,
    FAKE_MOUNT_BUSY_FILE: busyFile,
  };
  const config = normalizeConfig({
    sshBinary: sshStub, scpBinary: scpStub, connectionReuse: false,
    sshfsBinary: sshfsStub, fusermountBinary: fusermountStub,
    umountBinary: fusermountStub, procMountsFile,
  });
  const store = new Store(config, env);
  const runner = new SshRunner(store, config, env);
  const mount = new MountManager({ store, runner, config, env, logger: { info() {}, warn() {} } });
  const remoteWs = new RemoteWorkspaceManager({ store, runner, config, env, logger: { info() {}, warn() {} } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root, remoteHome, env, config, store, runner, mount, remoteWs, logFile, sshStub, scpStub,
    sshfsStub, fusermountStub, mountLogFile, procMountsFile, busyFile,
  };
}

export function addHost(store, overrides = {}) {
  return store.upsertHost({
    name: 'vps', host: 'example.com', port: 2222, username: 'hung',
    auth: 'agent', tags: 'build, gpu', notes: 'test box', ...overrides,
  });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(fn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(100);
  }
  return last;
}
