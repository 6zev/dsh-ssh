import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, waitFor } from './helpers.js';
import { MountManager } from '../lib/mount.js';
import { createSshRoutes } from '../lib/routes.js';
import { apply } from '../lib/index.js';

function mockRegistry() {
  const workspaces = [];
  return {
    workspaces,
    async create(p, title) {
      const existing = workspaces.find((w) => w.path === p);
      if (existing) return existing;
      const ws = { id: `ws-${workspaces.length + 1}`, path: p, title };
      workspaces.push(ws);
      return ws;
    },
    list: () => workspaces,
    async delete(id) {
      const i = workspaces.findIndex((w) => w.id === id);
      if (i < 0) return false;
      workspaces.splice(i, 1);
      return true;
    },
  };
}

function manager(sb, registry) {
  return new MountManager({
    store: sb.store, runner: sb.runner, config: sb.config, env: sb.env,
    logger: { info() {}, warn() {} },
    getWorkspaceRegistry: () => registry,
  });
}

test('mount registers workspace; unmount keeps registration by default', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { remoteWorkspacePath: '~/project', readOnly: true });
  const registry = mockRegistry();
  const mount = manager(sb, registry);
  const record = sb.store.requireHost('vps');

  const before = await mount.status(record);
  assert.equal(before.state, 'not-mounted');
  assert.equal(before.mountpoint, path.join(sb.store.mountsDir, record.id), 'mountpoint derives from stable id');
  assert.equal(before.workspace.registered, false);

  const mounted = await mount.mount(record);
  assert.equal(mounted.state, 'mounted');
  assert.equal(mounted.workspace.registered, true);
  assert.equal(mounted.workspace.title, 'SSH: vps');
  assert.equal(registry.workspaces.length, 1);
  assert.equal(registry.workspaces[0].path, mounted.mountpoint);
  assert.equal(sb.store.getHostRecord('vps').workspaceId, 'ws-1');
  assert.equal(fs.statSync(mounted.mountpoint).mode & 0o777, 0o700);

  const log = fs.readFileSync(sb.mountLogFile, 'utf8');
  assert.match(log, /hung@example\.com:~\/project/);
  assert.match(log, /reconnect/);
  assert.match(log, /ServerAliveInterval=15/);
  assert.match(log, /cache_timeout=5/);
  assert.match(log, /port=2222/);
  assert.match(log, /,ro(,|")/);
  assert.equal(log.includes('follow_symlinks'), false);

  // mounting again is idempotent, no second sshfs
  const again = await mount.mount(sb.store.requireHost('vps'));
  assert.equal(again.alreadyMounted, true);
  assert.equal(fs.readFileSync(sb.mountLogFile, 'utf8').match(/sshfs/g).length, 1);

  const unmounted = await mount.unmount(sb.store.requireHost('vps'));
  assert.equal(unmounted.state, 'not-mounted');
  assert.equal(unmounted.workspace.registered, true); // kept by default
  assert.equal(registry.workspaces.length, 1);

  // remount, then unmount with unregister removes the record only
  await mount.mount(sb.store.requireHost('vps'));
  const removed = await mount.unmount(sb.store.requireHost('vps'), { unregister: true });
  assert.equal(removed.workspace.registered, false);
  assert.equal(registry.workspaces.length, 0);
  assert.equal(sb.store.getHostRecord('vps').workspaceId, '');
});

test('no workspaceRegistry: mount still works, status gives manual path', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { remoteWorkspacePath: '/srv/app' });
  const mounted = await sb.mount.mount(sb.store.requireHost('vps'));
  assert.equal(mounted.state, 'mounted');
  assert.equal(mounted.workspace.registryAvailable, false);
  assert.equal(mounted.workspace.registered, false);
  assert.match(mounted.workspace.hint, /manually/);
  assert.ok(mounted.workspace.hint.includes(mounted.mountpoint));
});

test('missing sshfs binary: clear install hint', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { remoteWorkspacePath: '~/project' });
  const mount = new MountManager({
    store: sb.store, runner: sb.runner, env: sb.env,
    config: { ...sb.config, sshfsBinary: path.join(sb.root, 'no-sshfs-here') },
  });
  await assert.rejects(() => mount.mount(sb.store.requireHost('vps')), /sshfs binary not found.*apt install sshfs/);
});

test('stale detection, remount, busy unmount + force', async (t) => {
  const sb = makeSandbox(t);
  const ghost = path.join(sb.root, 'ghost-mount');
  addHost(sb.store, { remoteWorkspacePath: '~/project', mountpoint: ghost });
  // proc says mounted but the dir does not exist -> stale
  fs.writeFileSync(sb.procMountsFile, `hung@example.com:~/project ${ghost} fuse.sshfs rw 0 0\n`);
  const stale = await sb.mount.status(sb.store.requireHost('vps'));
  assert.equal(stale.state, 'stale');
  await assert.rejects(() => sb.mount.mount(sb.store.requireHost('vps')), /stale.*remount/);

  const remounted = await sb.mount.remount(sb.store.requireHost('vps'));
  assert.equal(remounted.state, 'mounted');

  // busy: plain unmount refuses and does not force; force lazy-detaches
  fs.writeFileSync(sb.busyFile, '');
  await assert.rejects(() => sb.mount.unmount(sb.store.requireHost('vps')), /busy/);
  assert.equal((await sb.mount.status(sb.store.requireHost('vps'))).state, 'mounted');
  const forced = await sb.mount.unmount(sb.store.requireHost('vps'), { force: true });
  assert.equal(forced.state, 'not-mounted');
  assert.match(fs.readFileSync(sb.mountLogFile, 'utf8'), /-uz/);
});

test('validation refusals: system dir, non-empty dir, dash/relative remote, disabled', async (t) => {
  const sb = makeSandbox(t);
  assert.throws(
    () => sb.store.upsertHost({ name: 'a', host: 'h', username: 'u', remoteWorkspacePath: '-oProxyCommand=evil' }),
    /must not start with/);
  assert.throws(
    () => sb.store.upsertHost({ name: 'a', host: 'h', username: 'u', remoteWorkspacePath: 'relative/path' }),
    /absolute/);
  assert.throws(
    () => sb.store.upsertHost({ name: 'a', host: 'h', username: 'u', mountpoint: 'relative' }),
    /mountpoint must be/);

  addHost(sb.store, { remoteWorkspacePath: '~/project', mountpoint: '/etc' });
  await assert.rejects(() => sb.mount.mount(sb.store.requireHost('vps')), /system directory/);

  const occupied = path.join(sb.root, 'occupied');
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, 'mine.txt'), 'keep me');
  sb.store.upsertHost({
    name: 'vps', host: 'example.com', username: 'hung', auth: 'agent',
    remoteWorkspacePath: '~/project', mountpoint: occupied,
  });
  await assert.rejects(() => sb.mount.mount(sb.store.requireHost('vps')), /non-empty/);
  assert.equal(fs.readFileSync(path.join(occupied, 'mine.txt'), 'utf8'), 'keep me');

  sb.store.upsertHost({
    name: 'vps', host: 'example.com', username: 'hung', auth: 'agent',
    remoteWorkspacePath: '~/project', mountpoint: '', enabled: false,
  });
  await assert.rejects(
    () => sb.mount.mount(sb.store.getHostRecord('vps')), /disabled/);

  // unconfigured host
  sb.store.upsertHost({ name: 'plain', host: 'h', username: 'u', auth: 'agent' });
  assert.equal((await sb.mount.status(sb.store.requireHost('plain'))).state, 'unconfigured');
  await assert.rejects(() => sb.mount.mount(sb.store.requireHost('plain')), /remoteWorkspacePath/);
});

test('auto-mount selection + password never in sshfs argv', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { remoteWorkspacePath: '~/project', autoMount: true });
  sb.store.upsertHost({
    name: 'manual', host: 'h2', username: 'u', auth: 'agent',
    remoteWorkspacePath: '~/x', autoMount: false,
  });
  sb.store.upsertHost({
    name: 'off', host: 'h3', username: 'u', auth: 'agent',
    remoteWorkspacePath: '~/x', autoMount: true, enabled: false,
  });
  sb.store.upsertHost({
    name: 'pw', host: 'h4', username: 'u', auth: 'password', password: 'topsecret-pw',
    remoteWorkspacePath: '~/secret-project',
  });

  const candidates = sb.mount.autoMountCandidates(sb.store.listHostRecords());
  assert.deepEqual(candidates.map((r) => r.name), ['vps']);

  const results = await sb.mount.autoMountAll(sb.store.listHostRecords());
  assert.deepEqual(results.map((r) => [r.host, r.ok]), [['vps', true]]);
  assert.equal((await sb.mount.status(sb.store.requireHost('manual'))).state, 'not-mounted');

  await sb.mount.mount(sb.store.requireHost('pw'));
  const log = fs.readFileSync(sb.mountLogFile, 'utf8');
  assert.equal(log.includes('topsecret-pw'), false);
  assert.match(log, /PreferredAuthentications=password/);
});

test('routes: workspace actions + status workspaces, same-origin guard', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { remoteWorkspacePath: '~/project' });
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, logger: { warn() {} },
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  const call = async (route, method, body, headers = { host: 'localhost:3000' }) => {
    let status; let payload;
    await route.handler({ method, headers, body }, {
      writeHead: (s) => { status = s; },
      end: (text) => { payload = JSON.parse(text); },
    });
    return { status, payload };
  };

  const mounted = await call(byPath['/dsh-ssh/workspace'], 'POST', { name: 'vps', action: 'mount' });
  assert.equal(mounted.status, 200);
  assert.equal(mounted.payload.result.state, 'mounted');

  const status = await call(byPath['/dsh-ssh/status'], 'GET');
  assert.equal(status.payload.workspaces[0].state, 'mounted');
  assert.ok(status.payload.workspaces[0].mountpoint.includes(sb.store.requireHost('vps').id));

  const cross = await call(byPath['/dsh-ssh/workspace'], 'POST',
    { name: 'vps', action: 'unmount' },
    { host: 'localhost:3000', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);
  assert.equal((await sb.mount.status(sb.store.requireHost('vps'))).state, 'mounted');

  const unmounted = await call(byPath['/dsh-ssh/workspace'], 'POST', { name: 'vps', action: 'unmount' });
  assert.equal(unmounted.payload.result.state, 'not-mounted');
});

test('apply: workspace tools + /ssh workspace + startup auto-mount registers', async (t) => {
  const sb = makeSandbox(t);
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = sb.env.DSH_HOME;
  t.after(() => { if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome; });

  // seed an autoMount host in the same DSH_HOME apply() will read
  addHost(sb.store, { remoteWorkspacePath: '~/project', autoMount: true });

  const registry = mockRegistry();
  const tools = new Map();
  const commands = new Map();
  const ctx = {
    logger: { info() {}, warn() {} },
    tools: { register: (tool) => tools.set(tool.name, tool) },
    commands: { register: (cmd) => commands.set(cmd.name, cmd) },
    get: (name) => (name === 'workspaceRegistry' ? registry : undefined),
    inject: () => {},
    effect: (fn) => fn(),
  };
  const rt = apply(ctx, {
    sshBinary: sb.config.sshBinary, scpBinary: sb.config.scpBinary,
    sshfsBinary: sb.config.sshfsBinary, fusermountBinary: sb.config.fusermountBinary,
    umountBinary: sb.config.umountBinary, procMountsFile: sb.config.procMountsFile,
    sshKeyscanBinary: sb.config.sshKeyscanBinary, hostKeyPolicy: 'accept-new',
    connectionReuse: false,
  });
  rt.runner.env = sb.env;
  rt.mount.env = sb.env;

  const mounted = await waitFor(async () => {
    const s = await tools.get('ssh_workspace_status').execute({ host: 'vps' });
    return s.state === 'mounted' && s.workspace.registered ? s : undefined;
  });
  assert.ok(mounted, 'auto-mount on startup');
  assert.equal(mounted.workspace.registered, true);
  assert.equal(registry.workspaces[0].title, 'SSH: vps');

  const all = await tools.get('ssh_workspace_status').execute({});
  assert.equal(all.workspaces.length, 1);

  const cmd = await commands.get('ssh').handler({ rawInput: 'workspace vps status' });
  assert.equal(cmd.kind, 'success');
  assert.match(cmd.text, /mounted/);
  assert.match(cmd.text, /registered/);

  const un = await tools.get('ssh_workspace_unmount').execute({ host: 'vps' });
  assert.equal(un.state, 'not-mounted');
  const re = await tools.get('ssh_workspace_mount').execute({ host: 'vps' });
  assert.equal(re.state, 'mounted');
});
