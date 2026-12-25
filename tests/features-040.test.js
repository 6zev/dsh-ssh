import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, waitFor } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';
import { parseSshConfig } from '../lib/sshconfig.js';

function routeCaller(routes) {
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  const call = async (routePath, method, body, headers = { host: 'localhost:3000' }) => {
    const req = { method, headers, body };
    let status; let payload;
    const res = {
      writeHead(code) { status = code; },
      setHeader() {},
      end(text) { payload = JSON.parse(text); },
    };
    await byPath[routePath].handler(req, res);
    return { status, payload };
  };
  return { byPath, call };
}
const routesFor = (sb, extra = {}) => routeCaller(createSshRoutes({
  store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
  logger: { warn() {} }, config: sb.config, env: sb.env, ...extra,
}));

test('health: test persists latency/uname/disk; test-all skips disabled', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  sb.store.upsertHost({
    name: 'off', host: 'example.org', username: 'hung', auth: 'agent', enabled: false,
  });
  const { call } = routesFor(sb);
  const one = await call('/dsh-ssh/hosts/test', 'POST', { name: 'vps' });
  assert.equal(one.status, 200);
  assert.equal(one.payload.result.ok, true);
  assert.ok(one.payload.result.health.uname.length > 0);
  assert.match(one.payload.result.health.diskFree, /free of/);
  assert.ok(one.payload.result.latencyMs >= 0);
  const saved = sb.store.listHosts().find((h) => h.name === 'vps');
  assert.equal(saved.lastTestOk, true);
  assert.ok(saved.lastTestAt);
  assert.match(saved.lastHealth, /disk .*free/);

  const all = await call('/dsh-ssh/hosts/test-all', 'POST', {});
  assert.equal(all.status, 200);
  assert.deepEqual(all.payload.results.map((r) => [r.host, r.ok, r.skipped ?? false]),
    [['vps', true, false], ['off', false, true]]);
  const status = await call('/dsh-ssh/status', 'GET');
  assert.equal(status.payload.hosts[0].counts.workspaces, 0);
  assert.ok(status.payload.hosts[0].lastTestAt);
});

test('jobs panel routes: refresh, logs, kill', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const record = sb.store.requireHost('vps');
  const quick = await sb.runner.jobStart(record, 'echo panel-hello', { label: 'quick' });
  await waitFor(async () => (await sb.runner.jobStatus(record, sb.store.getJob(quick.id))).status === 'finished');
  const slow = await sb.runner.jobStart(record, 'sleep 30', { label: 'slow' });
  const { call } = routesFor(sb);

  const listed = await call('/dsh-ssh/jobs', 'GET');
  assert.equal(listed.payload.jobs.length, 2);
  const refreshed = await call('/dsh-ssh/jobs', 'POST', { action: 'refresh' });
  assert.equal(refreshed.payload.jobs.find((j) => j.id === slow.id).status, 'running');
  const logs = await call('/dsh-ssh/jobs', 'POST', { action: 'logs', id: quick.id });
  assert.match(logs.payload.result.log, /panel-hello/);
  const killed = await call('/dsh-ssh/jobs', 'POST', { action: 'kill', id: slow.id });
  assert.equal(killed.payload.result.state, 'killed');
  const cross = await call('/dsh-ssh/jobs', 'POST', { action: 'kill', id: slow.id },
    { host: 'localhost:3000', origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
});

test('ssh-config parse + import: wildcards skipped, duplicates updated, proxyjump warned', async (t) => {
  const parsed = parseSshConfig([
    'Host *', '  ServerAliveInterval 30',
    'Host gpu-box gpu', '  HostName 203.0.113.9', '  Port 2200',
    '  User hung', '  IdentityFile ~/.ssh/id_gpu',
    'Host via-jump', '  HostName 10.0.0.5', '  ProxyJump gpu-box',
    'Match user bob', '  HostName ignored.example',
  ].join('\n'));
  assert.deepEqual(parsed.map((e) => e.name), ['gpu-box', 'via-jump']);
  assert.equal(parsed[0].host, '203.0.113.9');
  assert.equal(parsed[0].port, 2200);
  assert.deepEqual(parsed[0].aliases, ['gpu']);

  const sb = makeSandbox(t);
  addHost(sb.store, { name: 'gpu-box', host: 'old.example', auth: 'password', password: 'keepme' });
  const configPath = path.join(sb.root, 'ssh_config');
  fs.writeFileSync(configPath, [
    'Host gpu-box', '  HostName 203.0.113.9', '  User hung', '  IdentityFile ~/.ssh/id_gpu',
    'Host via-jump', '  HostName 10.0.0.5', '  User hung', '  ProxyJump gpu-box',
  ].join('\n'));
  const { call } = routesFor(sb, { config: { ...sb.config, sshConfigPath: configPath } });
  const scan = await call('/dsh-ssh/import/ssh-config', 'GET');
  assert.equal(scan.payload.exists, true);
  assert.deepEqual(scan.payload.entries.map((e) => [e.name, e.alreadyExists]),
    [['gpu-box', true], ['via-jump', false]]);
  const imported = await call('/dsh-ssh/import/ssh-config', 'POST', {});
  assert.deepEqual(imported.payload.result.created, ['via-jump']);
  assert.deepEqual(imported.payload.result.updated, ['gpu-box']);
  // 0.5.0: ProxyJump maps to the imported/configured host instead of warning.
  assert.equal(sb.store.getHostRecord('via-jump').jumpHostId,
    sb.store.getHostRecord('gpu-box').id);
  const gpu = sb.store.getHostRecord('gpu-box');
  assert.equal(gpu.host, '203.0.113.9');
  assert.equal(gpu.auth, 'keyPath');
  assert.equal(JSON.stringify(imported.payload).includes('keepme'), false);
});

test('export/import JSON: secrets excluded, merge by name, auth downgrade warned', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { auth: 'password', password: 'topsecret' });
  const { call } = routesFor(sb);
  const exported = await call('/dsh-ssh/hosts/transfer', 'GET');
  assert.equal(exported.payload.export.hosts[0].needsSecret, true);
  assert.equal(JSON.stringify(exported.payload).includes('topsecret'), false);
  assert.equal('password' in exported.payload.export.hosts[0], false);

  const imported = await call('/dsh-ssh/hosts/transfer', 'POST', {
    hosts: [
      { name: 'vps', host: 'new.example', username: 'hung', auth: 'password', notes: 'moved' },
      { name: 'fresh', host: 'fresh.example', username: 'hung', auth: 'keyPaste' },
      { name: 'broken', host: 'bad host with spaces', username: 'hung', auth: 'agent' },
    ],
  });
  assert.deepEqual(imported.payload.result.updated, ['vps']);
  assert.deepEqual(imported.payload.result.created, ['fresh']);
  assert.equal(imported.payload.result.skipped.length, 1);
  assert.match(imported.payload.result.warnings.join(' '), /fresh: keyPaste secret not imported/);
  // Existing secret survives a merge that carries no secret.
  assert.equal(sb.store.getHostRecord('vps').password, 'topsecret');
  assert.equal(sb.store.getHostRecord('vps').host, 'new.example');
  assert.equal(sb.store.getHostRecord('fresh').auth, 'agent');
});

test('duplicate host + quick exec (trust gate applies)', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { auth: 'password', password: 'topsecret' });
  const { call } = routesFor(sb);
  const dup = await call('/dsh-ssh/hosts/duplicate', 'POST', { name: 'vps' });
  assert.equal(dup.payload.host.name, 'vps copy');
  assert.equal(dup.payload.host.hasPassword, true);
  assert.notEqual(dup.payload.host.id, sb.store.getHostRecord('vps').id);
  const dup2 = await call('/dsh-ssh/hosts/duplicate', 'POST', { name: 'vps' });
  assert.equal(dup2.payload.host.name, 'vps copy 2');
  assert.equal(JSON.stringify(dup.payload).includes('topsecret'), false);

  const exec = await call('/dsh-ssh/hosts/exec', 'POST', { name: 'vps', command: 'echo quick-ok' });
  assert.equal(exec.status, 200);
  assert.match(exec.payload.result.stdout, /quick-ok/);
  assert.equal(exec.payload.result.exitCode, 0);

  const sbPrompt = makeSandbox(t, { hostKeyPolicy: 'prompt' });
  addHost(sbPrompt.store);
  const gated = routesFor(sbPrompt);
  const blocked = await gated.call('/dsh-ssh/hosts/exec', 'POST', { name: 'vps', command: 'echo nope' });
  assert.equal(blocked.status, 400);
  assert.match(blocked.payload.error, /not trusted yet/);
});

test('remote workspaces manage: list bound status, rename, set active, remove', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  fs.mkdirSync(path.join(sb.remoteHome, 'project'), { recursive: true });
  await sb.remoteWs.create({ name: 'demo', host: 'vps', remotePath: '~/project' });
  const { call } = routesFor(sb);
  const status = await call('/dsh-ssh/status', 'GET');
  assert.equal(status.payload.remoteWorkspaces[0].hostKnown, true);
  assert.equal(status.payload.hosts[0].counts.workspaces, 1);
  const picker = await call('/dsh-ssh/picker', 'GET');
  assert.deepEqual(picker.payload.recentFolders.map((f) => [f.workspace, f.remotePath]),
    [['demo', '~/project']]);
  assert.equal(picker.payload.hosts[0].hostKeyTrusted, true);

  const renamed = await call('/dsh-ssh/remote-workspaces', 'POST',
    { action: 'rename', name: 'demo', newName: 'demo-renamed' });
  assert.equal(renamed.payload.result.name, 'demo-renamed');
  assert.equal(sb.store.getWorkspace('demo-renamed').remotePath, '~/project');
  const removed = await call('/dsh-ssh/remote-workspaces', 'POST',
    { action: 'remove', name: 'demo-renamed' });
  assert.equal(removed.payload.remoteWorkspaces.length, 0);
});

function loadClient() {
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
  return captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require ${name}`);
  });
}
function treeText(node, out = []) {
  if (node == null || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) treeText(child, out); return out; }
  if (typeof node.type === 'function') return treeText(node.type(node.props), out);
  treeText(node.children, out);
  return out;
}

test('client 0.4.0: cards, panels, filter, breadcrumbs, validation render', () => {
  const mod = loadClient();
  const { __test } = mod;
  const host = {
    id: 'us-1', name: 'US 6-8 (107.175.127.199)', host: '107.175.127.199', port: 22,
    username: 'root', auth: 'keyPath', enabled: true, hostKeyTrusted: true,
    hostKeyFingerprint: 'SHA256:abcdefghijklmnopqrstuvwxyz0123456789',
    lastTestAt: new Date().toISOString(), lastTestOk: true, lastLatencyMs: 42,
    lastHealth: 'Linux x86_64 · disk 9G free of 20G (55% used)',
    counts: { workspaces: 2, runningJobs: 1 }, notes: 'gpu box',
  };
  const actions = {
    busy: false, testing: undefined, wsBusy: undefined, notify() {},
    test() {}, edit() {}, duplicate() {}, toggle() {}, trustKey() {},
    resetKey() {}, remove() {}, workspace() {},
  };
  const cardText = treeText(__test.HostCard({ host, ws: null, actions })).join(' ');
  assert.match(cardText, /US 6-8/);
  assert.match(cardText, /key file/);
  assert.match(cardText, /42 ms/);
  assert.match(cardText, /2 workspaces · 1 running jobs/);
  assert.match(cardText, /Quick exec/);
  assert.equal(__test.hostStatus(host).label, 'healthy');
  assert.equal(__test.hostStatus({ ...host, hostKeyTrusted: false }).label, 'untrusted key');
  assert.equal(__test.hostStatus({ ...host, enabled: false }).label, 'Disabled');

  const jobsText = treeText(__test.JobsPanel({
    jobs: [{ id: 'job-1', host: 'vps', status: 'running', label: 'build', startedAt: new Date().toISOString() }],
    onRefresh() {}, notify() {},
  })).join(' ');
  assert.match(jobsText, /Offloaded jobs/);
  assert.match(jobsText, /build/);
  assert.match(jobsText, /Kill/);

  const wsText = treeText(__test.WorkspacesPanel({
    workspaces: [{
      id: 'ws-1', name: 'demo', host: 'vps', remotePath: '~/project',
      active: true, hostKnown: true, hostEnabled: true,
    }],
    onChange() {}, notify() {},
  })).join(' ');
  assert.match(wsText, /Remote workspaces/);
  assert.match(wsText, /vps:~\/project/);
  assert.match(wsText, /Rename/);
  assert.equal(wsText.includes('Add remote workspace'), false, 'no create form in Settings');

  assert.deepEqual(__test.filterHosts([host, { ...host, name: 'sg', notes: '' }], 'gpu')
    .map((x) => x.name), ['US 6-8 (107.175.127.199)']);
  assert.deepEqual(__test.breadcrumbs('~/project/src').map((c) => c.path),
    ['~', '~/project', '~/project/src']);
  assert.deepEqual(__test.breadcrumbs('/srv/app').map((c) => c.path), ['/', '/srv', '/srv/app']);
  assert.deepEqual(Object.keys(__test.validateForm(__test.EMPTY_FORM, true)).sort(),
    ['host', 'name', 'username']);
  assert.match(__test.shortFingerprint(host.hostKeyFingerprint), /…$/);
});
