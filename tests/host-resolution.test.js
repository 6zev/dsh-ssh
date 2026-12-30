// Host reference resolution (0.5.3): regression for the real-dsh
// verdict where ssh_exec/ssh_job_start with host "US 6-8" and host
// "107.175.127.199" were rejected for the configured host named
// "US 6-8 (107.175.127.199)".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox } from './helpers.js';
import { apply } from '../lib/index.js';
import { createSshRoutes } from '../lib/routes.js';
import { hostAliases } from '../lib/store.js';

function setup(t) {
  const sb = makeSandbox(t);
  const main = sb.store.upsertHost({
    name: 'US 6-8 (107.175.127.199)', host: '107.175.127.199',
    port: 22, username: 'root', auth: 'agent',
  });
  const other = sb.store.upsertHost({
    name: 'US 6-9 (107.175.127.200)', host: '107.175.127.200',
    port: 2222, username: 'root', auth: 'agent',
  });
  const gpu = sb.store.upsertHost({
    name: 'gpu box', host: 'gpu.example.com', port: 22,
    username: 'hung', auth: 'agent',
  });
  return { ...sb, main, other, gpu };
}

test('every reference form resolves to the configured host', (t) => {
  const { store, main, gpu } = setup(t);
  const forms = [
    'US 6-8 (107.175.127.199)', // exact display name
    main.id, // exact id
    '107.175.127.199', // bare address / parenthetical content
    'root@107.175.127.199', // user@host
    '107.175.127.199:22', // host:port
    'root@107.175.127.199:22', // user@host:port
    '[107.175.127.199]:22', // bracketed
    'root@[107.175.127.199]:22',
    'US 6-8', // parenthetical suffix stripped
    'us 6-8', // case-insensitive
    '  US   6-8  ', // whitespace-normalized
    'us 6-8 (107.175.127.199)', // normalized full name
    'root @ 107.175.127.199 : 22', // spaces around @ and :
    '6-8', // unique substring
    main.id.slice(0, 12), // unique id prefix
  ];
  for (const form of forms) {
    assert.equal(store.requireHost(form).id, main.id, `form ${JSON.stringify(form)}`);
  }
  // unique prefix / substring / normalized address on another host
  assert.equal(store.requireHost('gpu').id, gpu.id);
  assert.equal(store.requireHost('box').id, gpu.id);
  assert.equal(store.requireHost('GPU.EXAMPLE.COM').id, gpu.id);
  assert.equal(store.requireHost('hung@gpu.example.com:22').id, gpu.id);
  // aliases advertised to the agent cover name/id/address forms
  assert.deepEqual(hostAliases(store.getHostRecord(main.id)), [
    'US 6-8 (107.175.127.199)', main.id, 'US 6-8', '107.175.127.199',
    'root@107.175.127.199', '107.175.127.199:22', 'root@107.175.127.199:22',
  ]);
  assert.deepEqual(store.listHosts()[0].aliases, hostAliases(store.getHostRecord(main.id)));
});

test('ambiguous references error listing candidates, never guess', (t) => {
  const { store, main, other } = setup(t);
  // unique-prefix tier with two matches
  assert.throws(() => store.requireHost('US 6'), (error) => {
    assert.match(error.message, /ambiguous SSH host "US 6"/);
    assert.ok(error.message.includes(`"US 6-8 (107.175.127.199)" (${main.id}, root@107.175.127.199:22)`));
    assert.ok(error.message.includes(`"US 6-9 (107.175.127.200)" (${other.id}, root@107.175.127.200:2222)`));
    return true;
  });
  // substring tier with two matches
  assert.throws(() => store.requireHost('6-'), /ambiguous SSH host/);
  // stripped-name collision
  store.upsertHost({ name: 'box (a.example)', host: 'a.example', username: 'u', auth: 'agent' });
  store.upsertHost({ name: 'box (b.example)', host: 'b.example', username: 'u', auth: 'agent' });
  assert.throws(() => store.requireHost('box'), /ambiguous SSH host "box": matches "box \(a\.example\)".*"box \(b\.example\)"/);
  // same address, two accounts: bare address ambiguous, endpoint forms pick one
  const alt = store.upsertHost({
    name: 'alt login', host: '107.175.127.199', port: 2222, username: 'admin', auth: 'agent',
  });
  assert.throws(() => store.requireHost('107.175.127.199'), /ambiguous SSH host/);
  assert.equal(store.requireHost('root@107.175.127.199:22').id, main.id);
  assert.equal(store.requireHost('admin@107.175.127.199').id, alt.id);
  assert.equal(store.requireHost('US 6-8').id, main.id);
});

test('unknown, wrong user/port, and address-like fragments error listing configured', (t) => {
  const { store } = setup(t);
  for (const form of [
    'nope', 'admin@107.175.127.199', '107.175.127.199:2222',
    'root@107.175.127.199:2222', '10.0.0.1', '107.175.127.19', '',
  ]) {
    assert.throws(() => store.requireHost(form), (error) => {
      assert.match(error.message, /unknown SSH host/);
      assert.ok(error.message.includes('"US 6-8 (107.175.127.199)"'), error.message);
      assert.ok(error.message.includes('root@107.175.127.199:22'), error.message);
      assert.ok(error.message.includes('"gpu box"'), error.message);
      return true;
    }, `form ${JSON.stringify(form)}`);
  }
  assert.equal(store.resolveHost('nope'), undefined);
});

test('stronger tiers win: exact name over stripped, endpoint over parenthetical', (t) => {
  const { store } = makeSandbox(t);
  const exact = store.upsertHost({ name: 'box', host: 'box.example', username: 'u', auth: 'agent' });
  store.upsertHost({ name: 'box (other.example)', host: 'other.example', username: 'u', auth: 'agent' });
  assert.equal(store.requireHost('box').id, exact.id);
  const byAddress = store.upsertHost({ name: 'alpha', host: '1.2.3.4', username: 'u', auth: 'agent' });
  store.upsertHost({ name: 'beta (1.2.3.4)', host: 'beta.example', username: 'u', auth: 'agent' });
  assert.equal(store.requireHost('1.2.3.4').id, byAddress.id);
  // creating the shortened name is a new host, not an overwrite (identity stays exact)
  const { store: store2, main } = setup(t);
  const created = store2.upsertHost({
    name: 'US 6-8', host: '9.9.9.9', username: 'root', auth: 'agent',
  });
  assert.notEqual(created.id, main.id);
  assert.equal(store2.requireHost('US 6-8').id, created.id); // exact name now wins
  assert.equal(store2.requireHost('107.175.127.199').id, main.id);
});

test('disabled host: resolution still finds it, requireHost refuses unless allowed', (t) => {
  const { store, main } = setup(t);
  store.upsertHost({
    id: main.id, name: main.name, host: main.host, port: 22,
    username: 'root', auth: 'agent', enabled: false,
  });
  assert.throws(() => store.requireHost('107.175.127.199'), /disabled/);
  assert.equal(store.requireHost('US 6-8', { allowDisabled: true }).id, main.id);
});

test('resolution applies to workspaces, tunnels, jump refs, import, duplicate/delete, job filter', (t) => {
  const { store, main, gpu } = setup(t);
  // workspace create by address and by stripped name
  const ws = store.upsertWorkspace({ name: 'w1', host: '107.175.127.199', remotePath: '~/proj' });
  assert.equal(ws.hostId, main.id);
  assert.equal(ws.host, main.name);
  assert.throws(
    () => store.upsertWorkspace({ name: 'w2', host: 'US 6', remotePath: '~/x' }),
    /ambiguous SSH host/);
  assert.throws(
    () => store.upsertWorkspace({ name: 'w2', host: 'nope', remotePath: '~/x' }),
    /unknown SSH host "nope"\. Configured:/);
  // tunnel create by stripped name / endpoint
  const tun = store.upsertTunnel({
    name: 't1', host: 'US 6-8', type: 'dynamic', listenPort: 0,
  });
  assert.equal(tun.hostId, main.id);
  const tun2 = store.upsertTunnel({
    name: 't2', hostId: 'hung@gpu.example.com:22', type: 'dynamic', listenPort: 0,
  });
  assert.equal(tun2.hostId, gpu.id);
  // jump reference by address / stripped name, normalized to the stable id
  const inner = store.upsertHost({
    name: 'inner', host: '10.1.1.1', username: 'u', auth: 'agent',
    jumpHostId: '107.175.127.199',
  });
  assert.equal(inner.jumpHostId, main.id);
  const inner2 = store.upsertHost({
    name: 'inner2', host: '10.1.1.2', username: 'u', auth: 'agent', jumpHostId: 'gpu',
  });
  assert.equal(inner2.jumpHostId, gpu.id);
  assert.throws(() => store.upsertHost({
    name: 'inner3', host: '10.1.1.3', username: 'u', auth: 'agent', jumpHostId: 'US 6',
  }), /ambiguous SSH host/);
  // import jumpHost by stripped name
  const imported = store.importHosts([{
    name: 'imported', host: 'imp.example', username: 'u', auth: 'agent', jumpHost: 'US 6-8',
  }]);
  assert.deepEqual(imported.warnings, []);
  assert.equal(store.getHostRecord('imported').jumpHostId, main.id);
  // duplicate + delete by address (fresh host: gpu has a tunnel/jump dependent)
  const spare = store.upsertHost({
    name: 'spare (spare.example)', host: 'spare.example', username: 'u', auth: 'agent',
  });
  const copy = store.duplicateHost('spare.example');
  assert.equal(copy.name, 'spare (spare.example) copy');
  // the copy shares the endpoint, so the bare address is now ambiguous
  assert.throws(() => store.deleteHost('spare.example'), /ambiguous SSH host/);
  store.deleteHost(copy.id);
  assert.deepEqual(store.deleteHost('spare'), {
    deleted: 'spare (spare.example)', id: spare.id,
    removed: { jobs: 0, runningJobs: 0, tunnels: 0, workspaces: 0 },
  });
  // job filter by any form
  store.addJob({ id: 'job-1', host: main.name, hostId: main.id, status: 'finished' });
  assert.equal(store.listJobs('107.175.127.199').length, 1);
  assert.equal(store.listJobs('US 6-8').length, 1);
  assert.equal(store.listJobs('nope').length, 0);
});

test('tools, guide, commands, and quick-exec route accept alias forms', async (t) => {
  const { env, config, remoteHome } = setup(t);
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = env.DSH_HOME;
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
  });
  const tools = new Map();
  const commands = new Map();
  const sections = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    tools: { register: (tool) => tools.set(tool.name, tool) },
    commands: { register: (cmd) => commands.set(cmd.name, cmd) },
    get: (name) => (name === 'systemPrompt'
      ? { section: (s) => sections.push(s) } : undefined),
    inject: () => {},
    effect: (fn) => fn(),
  };
  const rt = apply(ctx, {
    sshBinary: config.sshBinary, scpBinary: config.scpBinary,
    sshKeyscanBinary: config.sshKeyscanBinary, connectionReuse: false,
    hostKeyPolicy: 'accept-new',
  });
  rt.runner.env = env;
  // hosts were added to the sandbox store; re-add through the runtime store
  // (same data dir, so they are already visible).
  assert.equal(rt.store.listHosts().length, 3);

  const guide = sections.find((s) => s.name === 'dsh-ssh:guide');
  assert.match(guide.text, /any alias ssh_hosts lists/);
  assert.match(guide.text, /exact display name \(preferred\)/);
  assert.match(guide.text, /ambiguity, retry with the exact name or id/);

  const hosts = await tools.get('ssh_hosts').execute({});
  const mainView = hosts.hosts.find((h) => h.name.startsWith('US 6-8'));
  assert.ok(mainView.aliases.includes('US 6-8'));
  assert.ok(mainView.aliases.includes('107.175.127.199'));
  assert.ok(mainView.aliases.includes('root@107.175.127.199:22'));
  assert.ok(mainView.aliases.includes(mainView.id));

  // the reported bug forms, through the actual tools
  const exec = await tools.get('ssh_exec').execute({ host: 'US 6-8', command: 'echo stripped-ok' });
  assert.match(exec.stdout, /stripped-ok/);
  const job = await tools.get('ssh_job_start').execute({ host: '107.175.127.199', command: 'true' });
  assert.equal(job.host, 'US 6-8 (107.175.127.199)');
  const jobs = await tools.get('ssh_job_list').execute({ host: 'root@107.175.127.199:22' });
  assert.ok(jobs.jobs.some((j) => j.id === job.id));
  await assert.rejects(
    () => tools.get('ssh_exec').execute({ host: 'US 6', command: 'true' }),
    /ambiguous SSH host/);
  await assert.rejects(
    () => tools.get('ssh_exec').execute({ host: 'nope', command: 'true' }),
    /unknown SSH host "nope"\. Configured:/);

  const status = await tools.get('ssh_workspace_status').execute({ host: 'gpu' });
  assert.equal(status.host, 'gpu box');
  const tunnel = await tools.get('ssh_tunnel_create').execute({
    name: 'via-alias', host: 'hung@gpu.example.com', type: 'dynamic', listenPort: 0,
  });
  assert.equal(tunnel.hostName, 'gpu box');

  // /ssh commands: spaced references and address forms
  const tested = await commands.get('ssh').handler({ rawInput: 'test US 6-8' });
  assert.equal(tested.kind, 'success', tested.text);
  const wsStatus = await commands.get('ssh').handler({ rawInput: 'workspace US 6-8 status' });
  assert.equal(wsStatus.kind, 'success', wsStatus.text);
  fs.mkdirSync(path.join(remoteHome, 'proj'), { recursive: true });
  const created = await commands.get('ssh').handler({ rawInput: 'ws create demo US 6-8 ~/proj' });
  assert.equal(created.kind, 'success', created.text);
  assert.match(created.text, /US 6-8 \(107\.175\.127\.199\):~\/proj/);

  // quick-exec route by address
  const routes = createSshRoutes({
    store: rt.store, runner: rt.runner, mount: rt.mount,
    remoteWs: rt.remoteWs, tunnels: rt.tunnels, logger: { warn() {} },
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  const call = async (route, body) => {
    let payload;
    await route.handler(
      { method: 'POST', headers: { host: 'localhost:3000' }, body },
      { writeHead: () => {}, end: (text) => { payload = JSON.parse(text); } });
    return payload;
  };
  const quick = await call(byPath['/dsh-ssh/hosts/exec'],
    { host: '107.175.127.199', command: 'echo quick-ok' });
  assert.equal(quick.ok, true, JSON.stringify(quick));
  assert.match(quick.result.stdout, /quick-ok/);
  const ambiguous = await call(byPath['/dsh-ssh/hosts/exec'],
    { name: 'US 6', command: 'true' });
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.error, /ambiguous SSH host/);
});
