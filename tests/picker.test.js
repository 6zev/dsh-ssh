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
  assert.deepEqual(picker.payload.slots, ['sidebar.workspaces.directoryFlow','conversation.hero.workspace.directoryFlow','workspace.picker.directoryFlow','workspace.dialogs.directoryFlow']);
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

  const local = await call('/dsh-ssh/local/browse', 'POST', { path: '~' });
  assert.equal(local.status, 200);
  assert.ok(local.payload.result.path.length > 1);
  assert.ok(Array.isArray(local.payload.result.dirs));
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

test('client registers directoryFlow slots at priority -100 (dsh-remote mechanism)', () => {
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
    'settings.section',
    'sidebar.workspaces.directoryFlow',
    'conversation.hero.workspace.directoryFlow',
    'workspace.picker.directoryFlow',
    'workspace.dialogs.directoryFlow',
  ]);
  for (const injection of injections.slice(1)) {
    const reg = injection.register();
    assert.equal(reg.meta.name, injection.slot);
    assert.equal(reg.meta.id, 'dsh-ssh');
    assert.equal(reg.meta.priority, -100);
  }
  // Owner props: { open, busy, onPicked, onCancel, onError }; closed renders null.
  const flow = injections[1].register();
  const closed = flow.render({ open: false, busy: false, onPicked: () => {}, onCancel: () => {} });
  assert.equal(closed.type(closed.props), null);
  const open = flow.render({ open: true, busy: false, onPicked: () => {}, onCancel: () => {} });
  const tree = open.type(open.props);
  // Native-parity layout: overlay wraps the dialog card (like host Modal).
  const findDialog = (node) => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.props?.role === 'dialog') return node;
    for (const child of node.children ?? []) {
      const found = findDialog(child);
      if (found) return found;
    }
    return undefined;
  };
  const dialog = findDialog(tree);
  assert.ok(dialog, 'dialog card present');
  assert.equal(dialog.props['aria-label'], 'Select Workspace Directory');
  assert.equal(mod.__test.defaultWorkspaceName('~/My Project/', 'vps'), 'my-project');
  assert.equal(mod.__test.defaultWorkspaceName('~/', 'vps-sg'), 'vps-sg');
  // Settings section no longer contains the Remote workspaces block.
  const clientCode = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.equal(clientCode.includes('Remote workspaces (no mount'), false);
  assert.equal(clientCode.includes('Create remote workspace'), false);
  assert.equal(clientCode.includes('Browse remote folders'), false);
  assert.equal(clientCode.includes('No remote workspaces yet'), false);
});

test('client degrades gracefully when directoryFlow slots are absent (older dsh)', () => {
  const mod = loadClient();
  const injections = [];
  assert.doesNotThrow(() => mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => {
        if (slot.endsWith('directoryFlow')) throw new Error('unknown slot');
        injections.push({ slot, register });
      },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  }));
  assert.deepEqual(injections.map((i) => i.slot), ['settings.section']);
  // No slots service at all must not throw either (settings would fail
  // on its own path, but directoryFlow registration is guarded).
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
