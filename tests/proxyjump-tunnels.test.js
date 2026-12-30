// ProxyJump + SSH tunnels (0.5.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeSandbox, addHost, sleep, waitFor, HOSTKEY_BLOB_V1 } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';

function chainHosts(sb) {
  addHost(sb.store, {
    name: 'bastion', host: 'bastion.example.com', port: 2200, username: 'ops',
    auth: 'keyPath', keyPath: '~/.ssh/id_bastion',
  });
  const bastion = sb.store.getHostRecord('bastion');
  addHost(sb.store, {
    name: 'inner', host: '10.0.0.5', port: 22, username: 'root',
    auth: 'password', password: 'inner-secret-pw', jumpHostId: bastion.id,
  });
  return { bastion, inner: sb.store.getHostRecord('inner') };
}

test('proxyjump: generated config carries per-hop auth + ProxyJump, exec uses alias', async (t) => {
  const sb = makeSandbox(t);
  const { bastion, inner } = chainHosts(sb);
  assert.deepEqual(sb.store.jumpChain(inner).map((h) => h.name), ['bastion', 'inner']);
  const listed = sb.store.listHosts().find((h) => h.name === 'inner');
  assert.deepEqual(listed.jumpChain, ['bastion', 'inner']);
  assert.equal(JSON.stringify(listed).includes('inner-secret-pw'), false);

  const configFile = sb.runner.configFileFor(inner);
  assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
  const config = fs.readFileSync(configFile, 'utf8');
  assert.match(config, new RegExp(`Host dsh-ssh-${bastion.id}`));
  assert.match(config, /HostName bastion\.example\.com/);
  assert.match(config, /Port 2200/);
  assert.match(config, /IdentityFile ~\/\.ssh\/id_bastion/);
  assert.match(config, new RegExp(`Host dsh-ssh-${inner.id}`));
  assert.match(config, /HostName 10\.0\.0\.5/);
  assert.match(config, /PreferredAuthentications password/);
  assert.match(config, new RegExp(`ProxyJump dsh-ssh-${bastion.id}`));
  assert.match(config, /HostKeyAlias \[bastion\.example\.com\]:2200/);
  assert.equal(config.includes('inner-secret-pw'), false, 'no secrets in generated config');

  const result = await sb.runner.exec(inner, 'echo through-jump');
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /through-jump/);
  const argv = fs.readFileSync(sb.logFile, 'utf8');
  assert.match(argv, /-F \S*ssh-config-[0-9a-f]+\.conf/);
  assert.match(argv, new RegExp(`dsh-ssh-${inner.id} echo through-jump`));

  // scp + sshfs honour the chain too.
  const local = path.join(sb.root, 'up.txt');
  fs.writeFileSync(local, 'payload');
  await sb.runner.upload(inner, local, '~/up.txt');
  assert.match(fs.readFileSync(sb.logFile, 'utf8'),
    new RegExp(`scp .*dsh-ssh-${inner.id}:~/up\\.txt`));
  sb.store.upsertHost({ ...inner, remoteDir: '~/project' });
  const mounted = await sb.mount.mount(sb.store.getHostRecord('inner'));
  assert.equal(mounted.state, 'mounted');
  const mountLog = fs.readFileSync(sb.mountLogFile, 'utf8');
  assert.match(mountLog, /ssh_command=ssh -F \S*ssh-config-/);
  assert.match(mountLog, new RegExp(`dsh-ssh-${inner.id}:~/project`));
});

test('proxyjump: cycle, self, depth, missing and disabled hops rejected', async (t) => {
  const sb = makeSandbox(t);
  const { bastion, inner } = chainHosts(sb);
  assert.throws(
    () => sb.store.upsertHost({ ...bastion, jumpHostId: inner.id }),
    /cycle/);
  assert.throws(
    () => sb.store.upsertHost({ ...inner, jumpHostId: inner.id }),
    /own jump host/);
  assert.throws(
    () => sb.store.upsertHost({ ...inner, jumpHostId: 'nope-123' }),
    /not configured/);
  // Depth: build a 6-hop chain, the 6th jump exceeds MAX_JUMP_DEPTH=5.
  let previous = bastion;
  for (let i = 1; i <= 5; i += 1) {
    addHost(sb.store, {
      name: `hop${i}`, host: `10.0.1.${i}`, username: 'ops',
      jumpHostId: previous.id,
    });
    previous = sb.store.getHostRecord(`hop${i}`);
  }
  assert.throws(
    () => addHost(sb.store, {
      name: 'hop6', host: '10.0.1.6', username: 'ops', jumpHostId: previous.id,
    }),
    /exceeds 5 hops/);
  // Disabled hop blocks connections with a named error.
  sb.store.upsertHost({ ...bastion, enabled: false });
  await assert.rejects(() => sb.runner.exec(inner, 'echo x'), /jump host "bastion" is disabled/);
  // Deleting a jump host with dependents is refused.
  assert.throws(() => sb.store.deleteHost('bastion'), /jump host for "inner"/);
});

test('proxyjump trust: every hop gated, test walks chain in order', async (t) => {
  const sb = makeSandbox(t, { hostKeyPolicy: 'prompt' });
  const { bastion, inner } = chainHosts(sb);
  await assert.rejects(() => sb.runner.exec(inner, 'echo x'),
    /host key for "bastion".*not trusted/);
  // Test stops at the first untrusted hop and names it for the UI.
  let result = await sb.runner.testConnection(inner);
  assert.equal(result.needsTrust, true);
  assert.equal(result.trustHost.name, 'bastion');
  assert.deepEqual(result.chain, ['bastion', 'inner']);
  assert.match(result.fingerprint, /^SHA256:/);
  await sb.runner.trustHostKey(bastion);
  // Next walk reaches the inner host; its key is fetched through the
  // chain (fake ssh pins the presented blob into the temp known_hosts).
  result = await sb.runner.testConnection(inner);
  assert.equal(result.needsTrust, true);
  assert.equal(result.trustHost.name, 'inner');
  await sb.runner.trustHostKey(inner);
  result = await sb.runner.testConnection(inner);
  assert.equal(result.ok, true, result.detail);
  const knownHosts = fs.readFileSync(sb.store.knownHostsFile, 'utf8');
  assert.match(knownHosts, /\[bastion\.example\.com\]:2200 ssh-ed25519/);
  assert.match(knownHosts, /10\.0\.0\.5 ssh-ed25519/);
});

test('proxyjump askpass: per-hop passwords selected by prompt', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {
    name: 'bastion', host: 'bastion.example.com', username: 'ops',
    auth: 'password', password: 'bastion-pw-111',
  });
  const bastion = sb.store.getHostRecord('bastion');
  addHost(sb.store, {
    name: 'inner', host: '10.0.0.5', username: 'root',
    auth: 'password', password: 'inner-pw-222', jumpHostId: bastion.id,
  });
  const inner = sb.store.getHostRecord('inner');
  const env = sb.runner.envFor(inner);
  const helper = path.join(sb.store.dataDir, 'askpass.sh');
  const ask = (prompt) => execFileSync(helper, [prompt], {
    env: { ...process.env, ...env },
  }).toString();
  assert.equal(ask("ops@bastion.example.com's password: "), 'bastion-pw-111');
  assert.equal(ask("root@10.0.0.5's password: "), 'inner-pw-222');
  assert.deepEqual(sb.runner.secretsOf(inner).sort(), ['bastion-pw-111', 'inner-pw-222']);
});

test('proxyjump import: ssh_config spec maps, placeholder created, export remaps', async (t) => {
  const sb = makeSandbox(t);
  const result = sb.store.importHosts([
    { name: 'gpu-box', host: '203.0.113.9', username: 'hung', identityFile: '~/.ssh/id_gpu' },
    { name: 'via-known', host: '10.0.0.5', username: 'hung', proxyJump: 'gpu-box' },
    { name: 'via-raw', host: '10.0.0.6', username: 'hung', proxyJump: 'ops@bastion.example.org:2222' },
    { name: 'via-chain', host: '10.0.0.7', username: 'hung', proxyJump: 'gpu-box,ops@mid.example.org' },
  ]);
  assert.equal(result.skipped.length, 0, JSON.stringify(result.skipped));
  assert.equal(sb.store.getHostRecord('via-known').jumpHostId,
    sb.store.getHostRecord('gpu-box').id);
  const placeholder = sb.store.getHostRecord('bastion.example.org');
  assert.ok(placeholder, 'placeholder host created');
  assert.equal(placeholder.username, 'ops');
  assert.equal(placeholder.port, 2222);
  assert.equal(sb.store.getHostRecord('via-raw').jumpHostId, placeholder.id);
  assert.match(result.warnings.join(' '), /placeholder host "bastion\.example\.org"/);
  const mid = sb.store.getHostRecord('mid.example.org');
  assert.equal(mid.jumpHostId, sb.store.getHostRecord('gpu-box').id);
  assert.deepEqual(
    sb.store.jumpChain(sb.store.getHostRecord('via-chain')).map((h) => h.name),
    ['gpu-box', 'mid.example.org', 'via-chain']);

  // Export carries jumpHost by name; re-import into a fresh store remaps.
  const exported = sb.store.exportHosts();
  assert.equal(exported.hosts.find((h) => h.name === 'via-known').jumpHost, 'gpu-box');
  const sb2 = makeSandbox(t);
  const reimported = sb2.store.importHosts(exported.hosts);
  assert.equal(reimported.skipped.length, 0, JSON.stringify(reimported.skipped));
  assert.equal(sb2.store.getHostRecord('via-known').jumpHostId,
    sb2.store.getHostRecord('gpu-box').id);

  // Duplicate preserves the jump reference.
  const copy = sb.store.duplicateHost('via-known');
  assert.equal(copy.jumpHostId, sb.store.getHostRecord('gpu-box').id);
});

test('tunnels: CRUD validation, public bind gate, port conflicts', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  const created = sb.store.upsertTunnel({
    name: 'pg', hostId: host.id, type: 'local',
    listenPort: 15432, targetHost: '127.0.0.1', targetPort: 5432,
  });
  assert.equal(created.hostName, 'vps');
  assert.equal(created.runtime.state, 'stopped');
  assert.throws(() => sb.store.upsertTunnel({
    name: 'pg2', hostId: host.id, type: 'dynamic', listenPort: 15432,
  }), /already used by tunnel "pg"/);
  assert.throws(() => sb.store.upsertTunnel({
    name: 'pub', hostId: host.id, type: 'dynamic',
    listenHost: '0.0.0.0', listenPort: 11080,
  }), /not loopback/);
  const pub = sb.store.upsertTunnel({
    name: 'pub', hostId: host.id, type: 'dynamic',
    listenHost: '0.0.0.0', listenPort: 11080, publicBindConfirmed: true,
  });
  assert.match(pub.warnings.join(' '), /exposes this tunnel/);
  assert.throws(() => sb.store.upsertTunnel({
    name: 'rev', hostId: host.id, type: 'remote',
    listenPort: 0, targetHost: '127.0.0.1', targetPort: 3000,
  }), /exact listenPort/);
  assert.throws(() => sb.store.upsertTunnel({
    name: 'bad', hostId: 'nope', type: 'local', targetHost: 'x', targetPort: 1,
  }), /unknown SSH host/);
  // 0.6.4: deleting a host cascades to its tunnels (route stops
  // running tunnel processes first; store drops the records).
  const deleted = sb.store.deleteHost('vps');
  assert.equal(deleted.removed.tunnels, 2);
  assert.equal(sb.store.listTunnels().length, 0);
});

test('tunnels: start/stop lifecycle, auto port, pid tracking, logs', async (t) => {
  const sb = makeSandbox(t);
  const { inner } = chainHosts(sb);
  const tunnel = sb.store.upsertTunnel({
    name: 'db', hostId: inner.id, type: 'local', listenPort: 0,
    targetHost: '127.0.0.1', targetPort: 5432, autoStart: true,
  });
  const started = await sb.tunnels.start('db');
  t.after(async () => { await sb.tunnels.stop('db').catch(() => {}); });
  assert.equal(started.running, true);
  assert.ok(started.pid > 0);
  assert.ok(started.actualListenPort > 0, 'auto-picked port recorded');
  assert.match(started.endpoint, new RegExp(`127\\.0\\.0\\.1:${started.actualListenPort}`));
  const argv = fs.readFileSync(sb.logFile, 'utf8');
  assert.match(argv, /-N/);
  assert.match(argv, new RegExp(`-L 127\\.0\\.0\\.1:${started.actualListenPort}:127\\.0\\.0\\.1:5432`));
  assert.match(argv, new RegExp(`dsh-ssh-tun-${tunnel.id}`));
  assert.match(argv, /ExitOnForwardFailure=yes/);
  // Persisted runtime survives a fresh manager (plugin reload adoption).
  const { TunnelManager } = await import('../lib/tunnel.js');
  const adopted = new TunnelManager({
    store: sb.store, runner: sb.runner, config: sb.config, env: sb.env,
  });
  assert.equal(adopted.list()[0].running, true);
  assert.match(sb.tunnels.logs('db').log, /starting local/);
  const stopped = await sb.tunnels.stop('db');
  assert.equal(stopped.running, false);
  assert.equal(stopped.state, 'stopped');
  await waitFor(() => {
    try { process.kill(started.pid, 0); return false; } catch { return true; }
  });
});

test('tunnels: untrusted host refused, auto-start starts flagged tunnels', async (t) => {
  const sb = makeSandbox(t, { hostKeyPolicy: 'prompt' });
  addHost(sb.store);
  const host = sb.store.getHostRecord('vps');
  sb.store.upsertTunnel({
    name: 'socks', hostId: host.id, type: 'dynamic', listenPort: 0, autoStart: true,
  });
  await assert.rejects(() => sb.tunnels.start('socks'), /not trusted/);
  const results = await sb.tunnels.startAuto();
  assert.equal(results[0].ok, false);
  await sb.runner.trustHostKey(host);
  const started = await sb.tunnels.startAuto();
  t.after(async () => { await sb.tunnels.stop('socks').catch(() => {}); });
  assert.equal(started[0].ok, true);
  assert.equal(sb.tunnels.list()[0].running, true);
  assert.match(sb.tunnels.list()[0].endpoint, /SOCKS5 127\.0\.0\.1:\d+/);
});

test('tunnels routes + client panel render', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount,
    remoteWs: sb.remoteWs, tunnels: sb.tunnels, config: sb.config, env: sb.env,
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  const call = async (routePath, method, body) => {
    let status; let text = '';
    const req = { method, headers: { host: 'localhost' }, body };
    const res = {
      writeHead(code) { status = code; },
      setHeader() {},
      end(chunk) { text += chunk ?? ''; },
    };
    await byPath[routePath].handler(req, res);
    return { status, payload: JSON.parse(text) };
  };
  const host = sb.store.getHostRecord('vps');
  const created = await call('/dsh-ssh/tunnels', 'POST', {
    action: 'create',
    tunnel: {
      name: 'web', hostId: host.id, type: 'remote',
      listenPort: 18080, targetHost: '127.0.0.1', targetPort: 8080,
    },
  });
  assert.equal(created.payload.ok, true, JSON.stringify(created.payload));
  assert.equal(created.payload.tunnels[0].name, 'web');
  const started = await call('/dsh-ssh/tunnels', 'POST', { action: 'start', name: 'web' });
  t.after(async () => { await sb.tunnels.stop('web').catch(() => {}); });
  assert.equal(started.payload.result.running, true);
  assert.match(fs.readFileSync(sb.logFile, 'utf8'), /-R 127\.0\.0\.1:18080:127\.0\.0\.1:8080/);
  const status = await call('/dsh-ssh/status', 'GET');
  assert.equal(status.payload.tunnels[0].name, 'web');
  const stopped = await call('/dsh-ssh/tunnels', 'POST', { action: 'stop', name: 'web' });
  assert.equal(stopped.payload.result.running, false);
  const deleted = await call('/dsh-ssh/tunnels', 'POST', { action: 'delete', name: 'web' });
  assert.equal(deleted.payload.tunnels.length, 0);
  await sleep(50);

  // Client: panel + form + validation render (stub React like 0.4.0 tests).
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let captured;
  const window = { __ModuleLoader__: { load: (def) => { captured = def; } } };
  new Function('window', code)(window);
  const react = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
  };
  const mod = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require ${name}`);
  });
  const treeText = (node, out = []) => {
    if (node == null || typeof node === 'boolean') return out;
    if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
    if (Array.isArray(node)) { for (const child of node) treeText(child, out); return out; }
    if (typeof node.type === 'function') return treeText(node.type(node.props), out);
    treeText(node.children, out);
    return out;
  };
  const { __test } = mod;
  const panelText = treeText(__test.TunnelsPanel({
    tunnels: [{
      id: 'tun-1', name: 'db', type: 'local', state: 'running', running: true,
      listenHost: '127.0.0.1', listenPort: 15432, targetHost: '127.0.0.1',
      targetPort: 5432, hostName: 'inner', pid: 4242, enabled: true, autoStart: true,
    }],
    hosts: [{ id: 'h1', name: 'inner' }],
    draft: undefined, onDraft() {}, onChange() {}, notify() {},
  })).join(' ');
  assert.match(panelText, /SSH tunnels/);
  assert.match(panelText, /db/);
  assert.match(panelText, /127\.0\.0\.1:15432/);
  assert.match(panelText, /Stop/);
  assert.deepEqual(Object.keys(__test.validateTunnelForm(__test.EMPTY_TUNNEL_FORM)).sort(),
    ['hostId', 'name', 'targetPort']);
  assert.equal(__test.tunnelEndpoint({
    type: 'dynamic', listenHost: '127.0.0.1', listenPort: 1080,
  }), 'SOCKS5 127.0.0.1:1080');
  const cardText = treeText(__test.HostCard({
    host: {
      id: 'h2', name: 'inner', host: '10.0.0.5', port: 22, username: 'root',
      auth: 'password', enabled: true, hostKeyTrusted: true,
      jumpChain: ['bastion', 'inner'],
    },
    ws: null,
    actions: {
      busy: false, testing: undefined, wsBusy: undefined, notify() {},
      test() {}, edit() {}, duplicate() {}, toggle() {}, trustKey() {},
      resetKey() {}, remove() {}, workspace() {}, addTunnel() {},
    },
  })).join(' ');
  assert.match(cardText, /bastion → inner/);
  assert.match(cardText, /Tunnel/);
});
