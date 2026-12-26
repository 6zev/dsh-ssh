import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeSandbox, addHost } from './helpers.js';
import { apply } from '../lib/index.js';
import { createSshRoutes, isSameOriginRequest } from '../lib/routes.js';

function mockCtx(env) {
  const tools = new Map();
  const commands = new Map();
  const routes = [];
  const sections = [];
  const ctx = {
    logger: { info() {}, warn() {} },
    tools: { register: (tool) => tools.set(tool.name, tool) },
    commands: { register: (cmd) => commands.set(cmd.name, cmd) },
    get: (name) => (name === 'webServer'
      ? { register: (route) => { routes.push(route); return () => {}; } }
      : name === 'systemPrompt'
        ? { section: (s) => sections.push(s) }
        : undefined),
    inject: () => {},
    effect: (fn) => fn(),
    env,
  };
  return { ctx, tools, commands, routes, sections };
}

test('apply registers tools, /ssh command, routes, prompt guide', async (t) => {
  const { env, config } = makeSandbox(t);
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = env.DSH_HOME;
  t.after(() => { if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome; });

  const { ctx, tools, commands, routes, sections } = mockCtx(env);
  const rt = apply(ctx, {
    sshBinary: config.sshBinary, scpBinary: config.scpBinary,
    sshKeyscanBinary: config.sshKeyscanBinary, connectionReuse: false,
    hostKeyPolicy: 'accept-new',
  });
  // runner env must carry the fake-remote vars for the stub
  rt.runner.env = env;

  for (const name of ['ssh_hosts', 'ssh_exec', 'ssh_job_start', 'ssh_job_status',
    'ssh_job_logs', 'ssh_job_list', 'ssh_job_kill', 'ssh_upload', 'ssh_download',
    'ssh_workspace_mount', 'ssh_workspace_unmount', 'ssh_workspace_status',
    'ssh_workspaces', 'ssh_ws_read', 'ssh_ws_write', 'ssh_ws_edit', 'ssh_ws_list',
    'ssh_ws_search', 'ssh_ws_exec', 'ssh_ws_job_start', 'ssh_tunnels', 'ssh_tunnel_start',
    'ssh_tunnel_stop', 'ssh_tunnel_create']) {
    assert.ok(tools.has(name), `tool ${name}`);
  }
  assert.ok(commands.has('ssh'));
  assert.deepEqual(routes.map((r) => r.path).sort(), [
    '/dsh-ssh/clone', '/dsh-ssh/hosts', '/dsh-ssh/hosts/delete', '/dsh-ssh/hosts/duplicate',
    '/dsh-ssh/hosts/exec', '/dsh-ssh/hosts/hostkey', '/dsh-ssh/hosts/test',
    '/dsh-ssh/hosts/test-all', '/dsh-ssh/hosts/transfer',
    '/dsh-ssh/import/ssh-config', '/dsh-ssh/jobs',
    '/dsh-ssh/local/browse', '/dsh-ssh/local/mkdir', '/dsh-ssh/picker', '/dsh-ssh/picker/browse', '/dsh-ssh/picker/create', '/dsh-ssh/picker/mkdir',
    '/dsh-ssh/remote-browse', '/dsh-ssh/remote-workspaces', '/dsh-ssh/status',
    '/dsh-ssh/tunnels',
    '/dsh-ssh/workspace',
  ]);
  assert.equal(sections[0]?.name, 'dsh-ssh:guide');

  addHost(rt.store);
  const hosts = await tools.get('ssh_hosts').execute({});
  assert.equal(hosts.hosts[0].name, 'vps');
  assert.equal(JSON.stringify(hosts).includes('password'), false);

  const exec = await tools.get('ssh_exec').execute({ host: 'vps', command: 'echo via-tool' });
  assert.match(exec.stdout, /via-tool/);

  // remote workspace through tools + /ssh ws, bound by session cwd
  const fs2 = await import('node:fs');
  const path2 = await import('node:path');
  fs2.mkdirSync(path2.join(env.FAKE_REMOTE_HOME, 'proj'), { recursive: true });
  fs2.writeFileSync(path2.join(env.FAKE_REMOTE_HOME, 'proj', 'a.txt'), 'remote hello\n');
  const created = await commands.get('ssh').handler({ rawInput: 'ws create demo vps ~/proj' });
  assert.equal(created.kind, 'success', created.text);
  const listed = await tools.get('ssh_workspaces').execute({});
  assert.equal(listed.defaultWorkspace.name, 'demo');
  const read = await tools.get('ssh_ws_read').execute({ path: 'a.txt' });
  assert.match(read.content, /remote hello/);
  const boundSection = sections.find((s) => s.name === 'dsh-ssh:remote-workspace');
  assert.ok(boundSection, 'dynamic binding section registered');
  const placeholder = listed.workspaces[0].localDir;
  const note = boundSection.text({ agent: { session: { header: { cwd: placeholder } } } });
  assert.match(note, /Remote workspace \(dsh-ssh\): demo = vps:~\/proj/);
  assert.equal(boundSection.text({ agent: { session: { header: { cwd: '/tmp/elsewhere' } } } }), '');

  // disabled host refuses every tool path
  rt.store.upsertHost({ name: 'vps', host: 'example.com', username: 'hung', auth: 'agent', enabled: false });
  await assert.rejects(() => tools.get('ssh_exec').execute({ host: 'vps', command: 'true' }), /disabled/);
  await assert.rejects(() => tools.get('ssh_job_start').execute({ host: 'vps', command: 'true' }), /disabled/);

  const status = await commands.get('ssh').handler({ rawInput: 'status' });
  assert.equal(status.kind, 'success');
  assert.match(status.text, /hosts: 1/);
});

test('routes: CRUD redacted, same-origin guard, test endpoint', async (t) => {
  const { store, runner } = makeSandbox(t);
  const routes = createSshRoutes({ store, runner, logger: { warn() {} } });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));

  const call = async (route, method, body, headers = { host: 'localhost:3000' }) => {
    const req = { method, headers, body };
    let status; let payload;
    const res = {
      writeHead: (s) => { status = s; },
      end: (text) => { payload = JSON.parse(text); },
    };
    await route.handler(req, res);
    return { status, payload };
  };

  const created = await call(byPath['/dsh-ssh/hosts'], 'POST', {
    name: 'vps', host: 'example.com', username: 'hung', auth: 'password', password: 'topsecret',
  });
  assert.equal(created.status, 200);
  assert.equal(created.payload.host.hasPassword, true);
  assert.equal(JSON.stringify(created.payload).includes('topsecret'), false);

  const listed = await call(byPath['/dsh-ssh/hosts'], 'GET');
  assert.equal(listed.payload.hosts.length, 1);
  assert.equal(JSON.stringify(listed.payload).includes('topsecret'), false);

  const cross = await call(byPath['/dsh-ssh/hosts'], 'POST',
    { name: 'evil', host: 'x', username: 'u' },
    { host: 'localhost:3000', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);
  assert.equal(store.listHosts().length, 1);

  const tested = await call(byPath['/dsh-ssh/hosts/test'], 'POST', { name: 'vps' });
  assert.equal(tested.payload.result.ok, true);

  const deleted = await call(byPath['/dsh-ssh/hosts/delete'], 'POST', { name: 'vps' });
  assert.equal(deleted.payload.hosts.length, 0);

  assert.equal(isSameOriginRequest({ headers: {} }), true);
  assert.equal(isSameOriginRequest({ headers: { host: 'a:1', origin: 'http://b:2' } }), false);
});

test('client.js registers settings section with mock ctx', async (t) => {
  const { root } = makeSandbox(t);
  void root;
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let captured;
  const window = { __ModuleLoader__: { load: (def) => { captured = def; } } };
  new Function('window', code)(window);
  assert.equal(captured.id, 'dsh-ssh');
  const react = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (v) => [v, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
  };
  const mod = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require ${name}`);
  });
  assert.equal(mod.name, 'dsh-ssh-ui');
  const injections = [];
  mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => { injections.push({ slot, register }); },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  });
  const section = injections.find((i) => i.slot === 'settings.section');
  assert.ok(section, 'settings section registered');
  assert.ok(
    injections.some((i) => i.slot === 'sidebar.workspaces.directoryFlow'),
    'directoryFlow registered',
  );
  const registered = section.register();
  assert.equal(registered.meta.id, 'ssh');
  assert.equal(registered.meta.label(), 'SSH');
});
