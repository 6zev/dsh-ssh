import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';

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

test('picker routes: enabled hosts redacted, browse, create returns placeholderPath', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, { auth: 'password', password: 'topsecret' });
  sb.store.upsertHost({
    name: 'off', host: 'example.org', username: 'hung', auth: 'agent', enabled: false,
  });
  fs.mkdirSync(path.join(sb.remoteHome, 'project', 'src'), { recursive: true });
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const { byPath, call } = routeCaller(routes);
  assert.ok(byPath['/dsh-ssh/picker']);
  assert.ok(byPath['/dsh-ssh/picker/browse']);
  assert.ok(byPath['/dsh-ssh/picker/create']);

  const picker = await call('/dsh-ssh/picker', 'GET');
  assert.equal(picker.status, 200);
  assert.equal(picker.payload.slot, 'sidebar.workspaces.header.action');
  assert.deepEqual(picker.payload.hosts.map((h) => h.name), ['vps'], 'enabled only');
  assert.equal(JSON.stringify(picker.payload).includes('topsecret'), false);
  assert.equal(JSON.stringify(picker.payload).includes('password'), false);

  const browse = await call('/dsh-ssh/picker/browse', 'POST', { host: 'vps', path: '~' });
  assert.equal(browse.status, 200);
  assert.ok(browse.payload.result.dirs.includes('project'));

  const created = await call('/dsh-ssh/picker/create', 'POST', {
    name: 'demo', host: 'vps', remotePath: '~/project',
  });
  assert.equal(created.status, 200);
  assert.equal(created.payload.result.name, 'demo');
  assert.equal(created.payload.result.active, true);
  assert.ok(created.payload.placeholderPath, 'placeholder path for host addWorkspace()');
  assert.equal(fs.existsSync(path.join(created.payload.placeholderPath, '.dsh-ssh-workspace.json')), true);
  // Identical record to the Settings path (same list, same shape).
  assert.deepEqual(
    created.payload.remoteWorkspaces.map((w) => [w.name, w.host, w.remotePath]),
    [['demo', 'vps', '~/project']],
  );
  assert.equal(JSON.stringify(created.payload).includes('topsecret'), false);

  const cross = await call('/dsh-ssh/picker/create', 'POST',
    { name: 'evil', host: 'vps', remotePath: '~/project' },
    { host: 'localhost:3000', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);
  const crossGet = await call('/dsh-ssh/picker', 'GET', undefined,
    { host: 'localhost:3000', origin: 'https://evil.example' });
  assert.equal(crossGet.status, 403);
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
  const mod = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require ${name}`);
  });
  return mod;
}

test('client registers header action slot next to Add workspace', () => {
  const mod = loadClient();
  const injections = [];
  mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => { injections.push({ slot, register }); },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  });
  assert.deepEqual(injections.map((i) => i.slot), [
    'settings.section', 'sidebar.workspaces.header.action',
  ]);
  const header = injections[1].register();
  assert.equal(header.meta.name, 'sidebar.workspaces.header.action');
  assert.equal(header.meta.id, 'add-remote-workspace-ssh');
  assert.equal(header.meta.order, 100);
  // Owner props shape from host contract: { busy, addWorkspace }.
  const element = header.render({ busy: false, addWorkspace: async () => true });
  const tree = element.type(element.props);
  const button = tree.children[0];
  assert.equal(button.type, 'button');
  assert.equal(button.props['aria-label'], 'Add remote workspace (SSH)');
  assert.equal(button.props.disabled, false);
  const busyElement = header.render({ busy: true, addWorkspace: async () => true });
  const busyTree = busyElement.type(busyElement.props);
  assert.equal(busyTree.children[0].props.disabled, true);
  assert.equal(mod.__test.defaultWorkspaceName('~/My Project/', 'vps'), 'my-project');
  assert.equal(mod.__test.defaultWorkspaceName('~/', 'vps-sg'), 'vps-sg');
});

test('client degrades gracefully when header slot is absent (older dsh)', () => {
  const mod = loadClient();
  const injections = [];
  assert.doesNotThrow(() => mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => {
        if (slot === 'sidebar.workspaces.header.action') throw new Error('unknown slot');
        injections.push({ slot, register });
      },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  }));
  assert.deepEqual(injections.map((i) => i.slot), ['settings.section']);
  // No slots service at all must not throw either (settings would fail
  // on its own path, but header-action registration is guarded).
  const mod2 = loadClient();
  assert.doesNotThrow(() => mod2.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod2.__test.en[key] },
    slots: {
      inject: (slot, register) => { if (slot !== 'settings.section') throw new Error('no'); },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  }));
});
