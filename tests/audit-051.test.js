// 0.5.1 audit regressions: tunnel start truthfulness, concurrent
// start orphans, edit-while-running, askpass hop identity, key paths
// with spaces.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { makeSandbox, addHost, sleep, waitFor } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';

// Stub ssh for tunnels: behaviour via FAKE_TUNNEL_MODE env inherited
// through the manager env. Modes: listen (bind -L/-D, marker, stay),
// slow-listen, slow-auth-fail, remote-marker, auth-fail-late.
const TUNNEL_STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const net = require('node:net');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_SSH_LOG, 'tun ' + args.join(' ') + '\\n');
const mode = process.env.FAKE_TUNNEL_MODE || 'listen';
const spec = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
const listenSpec = spec('-L') || spec('-D');
const stay = () => setInterval(() => {}, 1000);
const bind = () => {
  const parts = listenSpec.split(':');
  const port = Number(parts[1]);
  const server = net.createServer((s) => s.end());
  server.listen(port, parts[0], () => {
    console.error('debug1: Local forwarding listening on ' + parts[0] + ' port ' + port + '.');
    console.error('debug1: Entering interactive session.');
  });
  server.on('error', (e) => { console.error('bind: ' + e.message); process.exit(255); });
};
if (mode === 'slow-auth-fail') {
  setTimeout(() => {
    console.error('Permission denied, please try again.');
    console.error('ops@example.com: Permission denied (password).');
    process.exit(255);
  }, 1300);
} else if (mode === 'slow-listen') {
  setTimeout(bind, 1100); stay();
} else if (mode === 'remote-marker') {
  setTimeout(() => {
    console.error('debug1: remote forward success for: listen 127.0.0.1:18080, connect 127.0.0.1:8080');
    console.error('debug1: Entering interactive session.');
  }, 900);
  stay();
} else if (listenSpec) { bind(); stay(); } else { stay(); }
`;

function useTunnelStub(sb, mode) {
  const stub = path.join(sb.root, 'ssh-tunnel-stub');
  fs.writeFileSync(stub, TUNNEL_STUB, { mode: 0o755 });
  sb.runner.sshBinary = stub;
  sb.tunnels.env = { ...sb.env, FAKE_TUNNEL_MODE: mode };
  return stub;
}

function markerPids(alias) {
  const pids = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmd = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8');
      if (cmd.includes(alias)) pids.push(Number(name));
    } catch { /* gone */ }
  }
  return pids;
}

test('audit1: slow auth failure is not reported running and never retries', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  useTunnelStub(sb, 'slow-auth-fail');
  sb.store.upsertTunnel({
    name: 'slowbad', hostId: host.id, type: 'local', listenPort: 0,
    targetHost: '127.0.0.1', targetPort: 5432,
  });
  await assert.rejects(() => sb.tunnels.start('slowbad'), /Permission denied/);
  const status = sb.tunnels.list()[0];
  assert.equal(status.running, false);
  assert.equal(status.state, 'failed');
  // No restart loop: spawn count stays 1 well past the first backoff.
  await sleep(2600);
  const spawns = fs.readFileSync(sb.logFile, 'utf8').split('\n')
    .filter((l) => l.startsWith('tun ')).length;
  assert.equal(spawns, 1, 'auth failure must not auto-retry');
  assert.equal(sb.tunnels.list()[0].state, 'failed');
});

test('audit1: start resolves only once the forward is truly listening', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  useTunnelStub(sb, 'slow-listen');
  sb.store.upsertTunnel({
    name: 'slowok', hostId: host.id, type: 'local', listenPort: 0,
    targetHost: '127.0.0.1', targetPort: 5432,
  });
  const t0 = Date.now();
  const started = await sb.tunnels.start('slowok');
  t.after(async () => { await sb.tunnels.stop('slowok').catch(() => {}); });
  assert.ok(Date.now() - t0 >= 1000, 'waited for establishment, not a 700ms guess');
  assert.equal(started.running, true);
  await new Promise((resolve, reject) => {
    const sock = net.connect(started.actualListenPort, '127.0.0.1');
    sock.once('connect', () => { sock.end(); resolve(); });
    sock.once('error', reject);
  });
});

test('audit1: remote tunnel waits for the forward-success marker', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  useTunnelStub(sb, 'remote-marker');
  sb.store.upsertTunnel({
    name: 'rev', hostId: host.id, type: 'remote', listenPort: 18080,
    targetHost: '127.0.0.1', targetPort: 8080,
  });
  const t0 = Date.now();
  const started = await sb.tunnels.start('rev');
  t.after(async () => { await sb.tunnels.stop('rev').catch(() => {}); });
  assert.ok(Date.now() - t0 >= 800, 'waited for remote forward marker');
  assert.equal(started.running, true);
});

test('audit1: tunnels panel auto-refreshes while mounted', async (t) => {
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  const panel = code.slice(code.indexOf('function TunnelsPanel'));
  assert.match(panel.slice(0, 3000), /useEffect/);
  assert.match(panel.slice(0, 3000), /setInterval/);
  assert.match(panel.slice(0, 3000), /clearInterval/);
});

test('audit2: concurrent starts spawn one process; stop kills every orphan', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  useTunnelStub(sb, 'listen');
  const tunnel = sb.store.upsertTunnel({
    name: 'race', hostId: host.id, type: 'dynamic', listenPort: 0,
  });
  const [a, b, c] = await Promise.all([
    sb.tunnels.start('race'), sb.tunnels.start('race'), sb.tunnels.start('race'),
  ]);
  t.after(async () => { await sb.tunnels.stop('race').catch(() => {}); });
  assert.equal(a.pid, b.pid);
  assert.equal(b.pid, c.pid);
  const spawns = fs.readFileSync(sb.logFile, 'utf8').split('\n')
    .filter((l) => l.startsWith('tun ')).length;
  assert.equal(spawns, 1, 'exactly one ssh spawned');
  // Simulate a pre-existing orphan from an older race: same marker.
  const orphan = spawn(process.execPath,
    ['-e', 'setInterval(()=>{},1000)', `dsh-ssh-tun-${tunnel.id}`],
    { detached: true, stdio: 'ignore' });
  orphan.unref();
  await sleep(150);
  assert.ok(markerPids(`dsh-ssh-tun-${tunnel.id}`).length >= 2);
  const stopped = await sb.tunnels.stop('race');
  assert.equal(stopped.running, false);
  await waitFor(() => markerPids(`dsh-ssh-tun-${tunnel.id}`).length === 0);
  assert.deepEqual(markerPids(`dsh-ssh-tun-${tunnel.id}`), [],
    'stop kills ALL processes carrying the tunnel marker');
});

test('audit3: editing a running tunnel restarts it with the new spec', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  useTunnelStub(sb, 'listen');
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount,
    remoteWs: sb.remoteWs, tunnels: sb.tunnels, config: sb.config, env: sb.env,
  });
  const route = routes.find((r) => r.path === '/dsh-ssh/tunnels');
  const call = async (body) => {
    let text = '';
    const res = { writeHead() {}, setHeader() {}, end(chunk) { text += chunk ?? ''; } };
    await route.handler({ method: 'POST', headers: { host: 'localhost' }, body }, res);
    return JSON.parse(text);
  };
  const created = await call({
    action: 'create',
    tunnel: {
      name: 'editme', hostId: host.id, type: 'local', listenPort: 0,
      targetHost: '127.0.0.1', targetPort: 5432,
    },
  });
  const id = created.result.id;
  const started = await call({ action: 'start', id });
  t.after(async () => { await sb.tunnels.stop(id).catch(() => {}); });
  assert.equal(started.result.running, true);
  const updated = await call({
    action: 'update',
    tunnel: {
      id, name: 'editme', hostId: host.id, type: 'local', listenPort: 0,
      targetHost: '127.0.0.1', targetPort: 6543,
    },
  });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.result.restarted, true, 'save reports the restart');
  assert.equal(updated.tunnels[0].running, true);
  assert.notEqual(updated.tunnels[0].pid, started.result.pid, 'new process');
  assert.match(fs.readFileSync(sb.logFile, 'utf8'), /:127\.0\.0\.1:6543/,
    'new process carries the new target spec');
});

test('audit4: askpass distinguishes same user@host hops on different ports', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {
    name: 'hop-a', host: 'same.example.com', port: 2201, username: 'ops',
    auth: 'password', password: 'pw-port-2201',
  });
  const hopA = sb.store.getHostRecord('hop-a');
  addHost(sb.store, {
    name: 'hop-b', host: 'same.example.com', port: 2202, username: 'ops',
    auth: 'password', password: 'pw-port-2202', jumpHostId: hopA.id,
  });
  const hopB = sb.store.getHostRecord('hop-b');
  const env = sb.runner.envFor(hopB);
  const helper = path.join(sb.store.dataDir, 'askpass.sh');
  // Invoke the helper from a parent whose cmdline carries the hop
  // alias, exactly like the ProxyJump child ssh process does. The
  // prompt itself is identical for both hops (no port in it).
  const askAs = (alias) => execFileSync(process.execPath, [
    '-e',
    'const {execFileSync}=require("node:child_process");'
    + 'process.stdout.write(execFileSync(process.argv[1],'
    + '["ops@same.example.com\'s password: "],{env:process.env}));',
    helper, alias,
  ], { env: { ...process.env, ...env } }).toString();
  assert.equal(askAs(`dsh-ssh-${hopA.id}`), 'pw-port-2201');
  assert.equal(askAs(`dsh-ssh-${hopB.id}`), 'pw-port-2202');
});

test('audit4: key path with spaces is quoted in the generated config', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {
    name: 'bastion', host: 'bastion.example.com', username: 'ops',
    auth: 'keyPath', keyPath: '/tmp/my keys/id bastion',
  });
  const bastion = sb.store.getHostRecord('bastion');
  addHost(sb.store, {
    name: 'inner', host: '10.0.0.5', username: 'root',
    auth: 'keyPath', keyPath: '~/keys with space/id_inner', jumpHostId: bastion.id,
  });
  const inner = sb.store.getHostRecord('inner');
  const config = fs.readFileSync(sb.runner.configFileFor(inner), 'utf8');
  assert.match(config, /IdentityFile "\/tmp\/my keys\/id bastion"/);
  assert.match(config, /IdentityFile "~\/keys with space\/id_inner"/);
});
