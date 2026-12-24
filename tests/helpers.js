import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { Store } from '../lib/store.js';
import { SshRunner } from '../lib/ssh.js';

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

export function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-test-'));
  const remoteHome = path.join(root, 'remote-home');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(remoteHome, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const sshStub = path.join(binDir, 'ssh');
  const scpStub = path.join(binDir, 'scp');
  fs.writeFileSync(sshStub, FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(scpStub, FAKE_SCP, { mode: 0o755 });
  const logFile = path.join(root, 'ssh-argv.log');
  fs.writeFileSync(logFile, '');
  const env = {
    ...process.env,
    DSH_HOME: path.join(root, 'dsh-home'),
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_SSH_LOG: logFile,
  };
  const config = normalizeConfig({ sshBinary: sshStub, scpBinary: scpStub, connectionReuse: false });
  const store = new Store(config, env);
  const runner = new SshRunner(store, config, env);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, remoteHome, env, config, store, runner, logFile, sshStub, scpStub };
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
