import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { Store } from '../lib/store.js';
import { SshRunner } from '../lib/ssh.js';
import { MountManager } from '../lib/mount.js';
import { RemoteWorkspaceManager } from '../lib/workspace.js';
import { TunnelManager } from '../lib/tunnel.js';

// Fake OpenSSH: `ssh [opts] user@host <remote command>` runs the command
// with sh -c and HOME pointed at a sandbox "remote" dir, so job
// lifecycle (setsid/nohup/pid/exit files) is exercised for real.
// Every invocation's argv is appended to $FAKE_SSH_LOG. Host-key
// checking is simulated against $FAKE_HOSTKEY_BLOB_FILE (the key the
// "server" currently presents) and the -o UserKnownHostsFile file:
// strict=yes with no/different pinned key fails like real ssh,
// accept-new pins on first use.
const FAKE_SSH = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_SSH_LOG, args.join(' ') + '\\n');
let port = '22'; let strict = ''; let knownHosts = '';
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-p') { port = args[++i]; continue; }
  if (a === '-i' || a === '-F' || a === '-L' || a === '-R' || a === '-D') { i++; continue; }
  if (a === '-o') {
    const v = args[++i] || '';
    if (v.startsWith('StrictHostKeyChecking=')) strict = v.slice(22);
    if (v.startsWith('UserKnownHostsFile=')) knownHosts = v.slice(19);
    continue;
  }
  if (a.startsWith('-')) continue;
  positional.push(a);
}
const dest = positional[positional.length - 2] || '';
const command = positional[positional.length - 1] || '';
const host = dest.includes('@') ? dest.split('@').pop() : dest;
const blobFile = process.env.FAKE_HOSTKEY_BLOB_FILE;
const blob = blobFile && fs.existsSync(blobFile) ? fs.readFileSync(blobFile, 'utf8').trim() : '';
if (blob && knownHosts && strict && strict !== 'no') {
  const key = port === '22' ? host : '[' + host + ']:' + port;
  const lines = fs.existsSync(knownHosts)
    ? fs.readFileSync(knownHosts, 'utf8').split('\\n').filter(Boolean) : [];
  const mine = lines.map((l) => l.split(/\\s+/)).filter((p) => p[0] === key);
  if (mine.length && !mine.some((p) => p[2] === blob)) {
    console.error('@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@');
    console.error('@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @');
    console.error('Host key verification failed.');
    process.exit(255);
  }
  if (!mine.length) {
    if (strict === 'accept-new') {
      fs.appendFileSync(knownHosts, key + ' ssh-ed25519 ' + blob + '\\n');
    } else {
      console.error('No ED25519 host key is known for ' + key + ' and you have requested strict checking.');
      console.error('Host key verification failed.');
      process.exit(255);
    }
  }
}
if (args.includes('-N')) {
  // Tunnel mode: like real ssh -v, bind the local/dynamic listen
  // socket (or report remote-forward success) and print the verbose
  // establishment marker, then stay alive until killed.
  const specOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
  const listenSpec = specOf('-L') || specOf('-D');
  if (listenSpec) {
    const parts = listenSpec.split(':');
    const server = require('node:net').createServer((s) => s.end());
    server.listen(Number(parts[1]), parts[0], () => {
      console.error('debug1: Local forwarding listening on ' + parts[0] + ' port ' + parts[1] + '.');
      console.error('debug1: Entering interactive session.');
    });
    server.on('error', (e) => { console.error('bind: ' + e.message); process.exit(255); });
  } else {
    console.error('debug1: remote forward success for: ' + specOf('-R'));
    console.error('debug1: Entering interactive session.');
  }
  setInterval(() => {}, 1000);
} else {
const child = spawnSync('sh', ['-c', command], {
  env: { ...process.env, HOME: process.env.FAKE_REMOTE_HOME },
  stdio: 'inherit',
});
process.exit(child.status ?? 1);
}
`;

// Fake ssh-keyscan: prints the currently presented key for the host.
const FAKE_KEYSCAN = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
let port = '22'; const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-p' || args[i] === '-T') { if (args[i] === '-p') port = args[i + 1]; i++; continue; }
  if (args[i].startsWith('-')) continue;
  positional.push(args[i]);
}
const host = positional[positional.length - 1];
const blobFile = process.env.FAKE_HOSTKEY_BLOB_FILE;
const blob = blobFile && fs.existsSync(blobFile) ? fs.readFileSync(blobFile, 'utf8').trim() : '';
if (!host || !blob) { console.error('keyscan: no key'); process.exit(1); }
const key = port === '22' ? host : '[' + host + ']:' + port;
console.log(key + ' ssh-ed25519 ' + blob);
`;

export const HOSTKEY_BLOB_V1 = Buffer.from('dsh-ssh-fake-host-key-v1-0123456789abcdef').toString('base64');
export const HOSTKEY_BLOB_V2 = Buffer.from('dsh-ssh-fake-host-key-v2-fedcba9876543210').toString('base64');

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

export function makeSandbox(t, configOverrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-test-'));
  const remoteHome = path.join(root, 'remote-home');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(remoteHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const sshStub = path.join(binDir, 'ssh');
  const scpStub = path.join(binDir, 'scp');
  const keyscanStub = path.join(binDir, 'ssh-keyscan');
  const sshfsStub = path.join(binDir, 'sshfs');
  const fusermountStub = path.join(binDir, 'fusermount');
  fs.writeFileSync(sshStub, FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(scpStub, FAKE_SCP, { mode: 0o755 });
  fs.writeFileSync(keyscanStub, FAKE_KEYSCAN, { mode: 0o755 });
  const hostkeyBlobFile = path.join(root, 'hostkey-blob');
  fs.writeFileSync(hostkeyBlobFile, HOSTKEY_BLOB_V1);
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
    FAKE_HOSTKEY_BLOB_FILE: hostkeyBlobFile,
  };
  const config = normalizeConfig({
    sshBinary: sshStub, scpBinary: scpStub, sshKeyscanBinary: keyscanStub,
    connectionReuse: false,
    // Existing suites exercise exec/jobs/mounts; default them to the
    // pre-0.3.4 auto-accept so they do not need a trust step. Host-key
    // tests pass { hostKeyPolicy: 'prompt' } explicitly.
    hostKeyPolicy: 'accept-new',
    sshfsBinary: sshfsStub, fusermountBinary: fusermountStub,
    umountBinary: fusermountStub, procMountsFile,
    ...configOverrides,
  });
  const store = new Store(config, env);
  const runner = new SshRunner(store, config, env);
  const mount = new MountManager({ store, runner, config, env, logger: { info() {}, warn() {} } });
  const remoteWs = new RemoteWorkspaceManager({ store, runner, config, env, logger: { info() {}, warn() {} } });
  const tunnels = new TunnelManager({ store, runner, config, env, logger: { info() {}, warn() {} } });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root, remoteHome, env, config, store, runner, mount, remoteWs, tunnels, logFile, sshStub, scpStub,
    keyscanStub, hostkeyBlobFile,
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
