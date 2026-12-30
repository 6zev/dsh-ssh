import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeSandbox, addHost } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';

// 0.6.4: Clear button removes Offloaded-job records whose host was
// deleted. Hùng's repro: add host B, delete host A, A's jobs still
// listed. Server computes orphans itself — client ids are ignored.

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
  return { call };
}
const routesFor = (sb) => routeCaller(createSshRoutes({
  store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
  logger: { warn() {} }, config: sb.config, env: sb.env,
}));

function seedJobs(sb) {
  const a = sb.store.getHostRecord('host-a');
  const b = sb.store.getHostRecord('host-b');
  const jobs = [
    { id: 'job-a-done', host: 'host-a', hostId: a.id, status: 'finished', exitCode: 0, label: 'a done', startedAt: '2026-12-30T00:00:00Z' },
    { id: 'job-a-running', host: 'host-a', hostId: a.id, status: 'running', label: 'a running', startedAt: '2026-12-30T00:01:00Z' },
    { id: 'job-b-done', host: 'host-b', hostId: b.id, status: 'finished', exitCode: 0, label: 'b done', startedAt: '2026-12-30T00:02:00Z' },
    { id: 'job-b-running', host: 'host-b', hostId: b.id, status: 'running', label: 'b running', startedAt: '2026-12-30T00:03:00Z' },
    // Legacy pre-id record: name only, host still exists -> kept.
    { id: 'job-b-legacy', host: 'host-b', status: 'finished', label: 'b legacy', startedAt: '2026-12-30T00:04:00Z' },
    // Legacy record of a long-gone host -> orphan.
    { id: 'job-gone-legacy', host: 'gone', status: 'finished', label: 'gone legacy', startedAt: '2026-12-30T00:05:00Z' },
  ];
  for (const job of jobs) sb.store.addJob(job);
  return jobs;
}

test('clear-orphaned: only deleted-host jobs removed, client ids ignored', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { name: 'host-a', host: 'a.example' });
  addHost(sb.store, { name: 'host-b', host: 'b.example' });
  seedJobs(sb);
  // 0.6.4 cascade: deleting host-a removes its own jobs immediately.
  const cascade = sb.store.deleteHost('host-a');
  assert.equal(cascade.removed.jobs, 2);
  assert.deepEqual(sb.store.listJobs().map((j) => j.id).sort(),
    ['job-b-done', 'job-b-legacy', 'job-b-running', 'job-gone-legacy']);
  // Pre-0.6.4 leftovers / hand-restored records: orphan rows whose
  // host is already gone. Clear button cleans these.
  sb.store.addJob({ id: 'job-a-done', host: 'host-a', hostId: 'host-a-gone', status: 'finished', exitCode: 0, label: 'a done', startedAt: '2026-12-30T00:00:00Z' });
  sb.store.addJob({ id: 'job-a-running', host: 'host-a', hostId: 'host-a-gone', status: 'running', label: 'a running', startedAt: '2026-12-30T00:01:00Z' });
  const { call } = routesFor(sb);

  // Panel data: orphan flag + total count for the confirm dialog.
  const listed = await call('/dsh-ssh/jobs', 'GET');
  assert.equal(listed.status, 200);
  assert.equal(listed.payload.orphanedCount, 3);
  const byId = Object.fromEntries(listed.payload.jobs.map((j) => [j.id, j]));
  assert.equal(byId['job-a-done'].hostDeleted, true);
  assert.equal(byId['job-a-running'].hostDeleted, true);
  assert.equal(byId['job-gone-legacy'].hostDeleted, true);
  assert.equal(byId['job-b-done'].hostDeleted, false);
  assert.equal(byId['job-b-legacy'].hostDeleted, false);

  const status = await call('/dsh-ssh/status', 'GET');
  assert.equal(status.payload.orphanedJobCount, 3);
  assert.equal(status.payload.jobs.find((j) => j.id === 'job-a-done').hostDeleted, true);

  // Client tries to also delete a live host's job: server ignores ids.
  const cleared = await call('/dsh-ssh/jobs', 'POST', {
    action: 'clear-orphaned', ids: ['job-b-done', 'job-b-running', 'job-a-done'],
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.payload.result.removed, 3);
  assert.equal(cleared.payload.result.runningRemoved, 1);
  assert.deepEqual(cleared.payload.jobs.map((j) => j.id).sort(),
    ['job-b-done', 'job-b-legacy', 'job-b-running']);
  assert.deepEqual(sb.store.listJobs().map((j) => j.id).sort(),
    ['job-b-done', 'job-b-legacy', 'job-b-running']);

  // Second clear: nothing left, still 200 with removed 0.
  const again = await call('/dsh-ssh/jobs', 'POST', { action: 'clear-orphaned' });
  assert.equal(again.status, 200);
  assert.equal(again.payload.result.removed, 0);
  assert.equal(sb.store.listJobs().length, 3);

  // Cross-origin clear is still guarded.
  const cross = await call('/dsh-ssh/jobs', 'POST', { action: 'clear-orphaned' },
    { host: 'localhost:3000', origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.equal(sb.store.listJobs().length, 3);
});

test('store: renamed host jobs kept (hostId stable), re-added name kept', (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { name: 'host-a', host: 'a.example' });
  const a = sb.store.getHostRecord('host-a');
  sb.store.addJob({ id: 'job-1', host: 'host-a', hostId: a.id, status: 'finished', startedAt: '2026-12-30T00:00:00Z' });
  // Rename: display name changes, id stable -> not orphaned.
  sb.store.upsertHost({
    id: a.id, name: 'host-a renamed', host: 'a.example', port: 2222,
    username: 'hung', auth: 'agent',
  });
  assert.equal(sb.store.orphanedJobs().length, 0);
  assert.equal(sb.store.clearOrphanedJobs().removed, 0);
  assert.equal(sb.store.listJobs().length, 1);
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
function findButtons(node, out = []) {
  if (node == null || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const child of node) findButtons(child, out); return out; }
  if (typeof node.type === 'function') return findButtons(node.type(node.props), out);
  if (node.type === 'button') out.push(node);
  findButtons(node.children, out);
  return out;
}

test('client: Clear button count/disabled state, host-deleted badge, no Logs/Kill on orphan', () => {
  const { __test } = loadClient();
  const orphan = {
    id: 'job-a', host: 'host-a', hostDeleted: true, status: 'running',
    label: 'a job', startedAt: new Date().toISOString(),
  };
  const live = {
    id: 'job-b', host: 'host-b', hostDeleted: false, status: 'running',
    label: 'b job', startedAt: new Date().toISOString(),
  };
  const panel = __test.JobsPanel({
    jobs: [orphan, live], orphanedCount: 2, onRefresh() {}, notify() {},
  });
  const text = treeText(panel).join(' ');
  assert.match(text, /Clear \(2\)/);
  assert.match(text, /host deleted/);
  const buttons = findButtons(panel);
  const clear = buttons.find((b) => treeText(b).join(' ').includes('Clear'));
  assert.ok(clear, 'clear button exists');
  assert.equal(clear.props.disabled, false);
  // Only the live running job gets Logs/Kill; the orphan gets neither.
  assert.equal(buttons.filter((b) => treeText(b).join(' ') === 'Logs').length, 1);
  assert.equal(buttons.filter((b) => treeText(b).join(' ') === 'Kill').length, 1);

  const none = __test.JobsPanel({
    jobs: [live], orphanedCount: 0, onRefresh() {}, notify() {},
  });
  const clearNone = findButtons(none)
    .find((b) => treeText(b).join(' ').includes('Clear'));
  assert.ok(clearNone, 'clear button still shown');
  assert.equal(clearNone.props.disabled, true);
});

test('cascade: deleting host stops tunnels, unmounts, removes jobs/workspaces/mount', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { name: 'host-a', host: 'a.example', remoteDir: '~/project' });
  addHost(sb.store, { name: 'host-b', host: 'b.example' });
  const a = sb.store.getHostRecord('host-a');
  const b = sb.store.getHostRecord('host-b');
  sb.store.addJob({ id: 'job-a', host: 'host-a', hostId: a.id, status: 'running', startedAt: '2026-12-30T00:00:00Z' });
  sb.store.addJob({ id: 'job-b', host: 'host-b', hostId: b.id, status: 'finished', startedAt: '2026-12-30T00:00:00Z' });
  const tunA = sb.store.upsertTunnel({ name: 'tun-a', hostId: a.id, type: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 5432 });
  sb.store.upsertTunnel({ name: 'tun-b', hostId: b.id, type: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 5433 });
  const started = await sb.tunnels.start('tun-a');
  assert.equal(started.running, true);
  t.after(async () => { await sb.tunnels.stop('tun-a').catch(() => {}); });
  const wsA = sb.store.upsertWorkspace({ name: 'ws-a', host: 'host-a', remotePath: '~/project' });
  await sb.remoteWs.ensureRegistered(wsA);
  const wsB = sb.store.upsertWorkspace({ name: 'ws-b', host: 'host-b', remotePath: '~/other' });
  await sb.remoteWs.ensureRegistered(wsB);
  const placeholderA = sb.remoteWs.localDirFor(sb.store.getWorkspace('ws-a'));
  assert.equal(fs.existsSync(placeholderA), true);
  const mounted = await sb.mount.mount(sb.store.getHostRecord('host-a'));
  assert.equal(mounted.state, 'mounted');

  const { call } = routeCaller(createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    tunnels: sb.tunnels, logger: { warn() {} }, config: sb.config, env: sb.env,
  }));
  // Confirm-dialog counts ride the status payload.
  const status = await call('/dsh-ssh/status', 'GET');
  const countsA = status.payload.hosts.find((h) => h.name === 'host-a').counts;
  assert.equal(countsA.jobs, 1);
  assert.equal(countsA.tunnels, 1);
  assert.equal(countsA.workspaces, 1);

  const deleted = await call('/dsh-ssh/hosts/delete', 'POST', { id: a.id, name: 'host-a' });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.payload));
  assert.equal(deleted.payload.removed.jobs, 1);
  assert.equal(deleted.payload.removed.tunnels, 1);
  assert.equal(deleted.payload.removed.workspaces, 1);
  assert.equal(deleted.payload.removed.unmounted, true);

  assert.equal(sb.store.getHostRecord('host-a'), undefined);
  assert.ok(sb.store.getHostRecord('host-b'));
  assert.deepEqual(sb.store.listJobs().map((j) => j.id), ['job-b']);
  assert.deepEqual(sb.store.listTunnels().map((x) => x.name), ['tun-b']);
  assert.deepEqual(sb.store.listWorkspaces().map((x) => x.name), ['ws-b']);
  assert.equal(fs.existsSync(placeholderA), false, 'placeholder dir removed');
  assert.equal(fs.existsSync(mounted.mountpoint), false, 'mountpoint dir removed');
  // Tunnel process really stopped, not just record deleted.
  assert.throws(() => process.kill(started.pid, 0), /ESRCH/);
  assert.equal(tunA.hostId, a.id);
});

test('cascade: jump-host dependents still block delete, nothing removed', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { name: 'bastion', host: 'bastion.example' });
  const bastion = sb.store.getHostRecord('bastion');
  addHost(sb.store, { name: 'inner', host: 'inner.example', jumpHostId: bastion.id });
  sb.store.addJob({ id: 'job-x', host: 'bastion', hostId: bastion.id, status: 'finished', startedAt: '2026-12-30T00:00:00Z' });
  const { call } = routesFor(sb);
  const deleted = await call('/dsh-ssh/hosts/delete', 'POST', { name: 'bastion' });
  assert.equal(deleted.status, 400);
  assert.match(deleted.payload.error, /jump host for "inner"/);
  assert.ok(sb.store.getHostRecord('bastion'));
  assert.equal(sb.store.listJobs().length, 1);
});
