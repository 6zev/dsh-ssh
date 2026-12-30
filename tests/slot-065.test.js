// 0.6.5: dsh 0.4 adds a 4th directoryFlow slot
// (workspace.dialogs.directoryFlow, EditProjectDialog "Add folder").
// Owner props verified from 0.4.0-rc.2 host source: identical
// { open, busy, onPicked, onCancel, onError }; onPicked(path) APPENDS
// the folder to the edited project (existing folders untouched).
// Remote picks there must create the binding + placeholder WITHOUT
// registering a separate dsh workspace (the placeholder becomes an
// extra folder of the edited project, not a duplicate workspace).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';

const SLOTS = [
  'sidebar.workspaces.directoryFlow',
  'conversation.hero.workspace.directoryFlow',
  'workspace.picker.directoryFlow',
  'workspace.dialogs.directoryFlow',
];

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

test('client registers all four directoryFlow slots at priority -100', () => {
  const mod = loadClient();
  assert.deepEqual(mod.__test.DIRECTORY_FLOW_SLOTS, SLOTS);
  const injections = [];
  mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => { injections.push({ slot, register }); },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  });
  assert.deepEqual(injections.map((i) => i.slot), ['settings.section', ...SLOTS]);
  for (const injection of injections.slice(1)) {
    const reg = injection.register();
    assert.equal(reg.meta.name, injection.slot);
    assert.equal(reg.meta.id, 'dsh-ssh');
    assert.equal(reg.meta.priority, -100);
  }
  // Edit-project slot renders the picker in edit-project context;
  // Add-workspace slots keep the default context.
  const dialogs = injections.at(-1).register();
  const el = dialogs.render({ open: false, busy: false, onPicked: () => {}, onCancel: () => {} });
  assert.equal(el.props.flowContext, 'edit-project');
  const sidebar = injections[1].register();
  const el2 = sidebar.render({ open: false, busy: false, onPicked: () => {}, onCancel: () => {} });
  assert.notEqual(el2.props.flowContext, 'edit-project');
});

test('absent dialogs slot (rc.4) does not break the other three slots', () => {
  const mod = loadClient();
  const injections = [];
  assert.doesNotThrow(() => mod.apply({
    locale: { register: () => () => {}, bind: () => (key) => mod.__test.en[key] },
    slots: {
      inject: (slot, register) => {
        if (slot === 'workspace.dialogs.directoryFlow') throw new Error('unknown slot');
        injections.push({ slot, register });
      },
      register: (meta, render) => ({ meta, render }),
    },
    effect: (fn) => fn(),
  }));
  assert.deepEqual(injections.map((i) => i.slot), ['settings.section', ...SLOTS.slice(0, 3)]);
});

test('picker route lists four slots; create register:false skips registry', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  fs.mkdirSync(path.join(sb.remoteHome, 'project'), { recursive: true });
  let registryCreates = 0;
  sb.remoteWs.getWorkspaceRegistry = () => ({
    resolveByPath: async () => undefined,
    create: async () => { registryCreates += 1; return { id: 'ws-1', title: 'x' }; },
  });
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  const call = async (routePath, method, body) => {
    let status; let payload;
    const res = {
      writeHead(code) { status = code; },
      setHeader() {},
      end(text) { payload = JSON.parse(text); },
    };
    await byPath[routePath].handler({ method, headers: { host: 'localhost:3000' }, body }, res);
    return { status, payload };
  };
  const picker = await call('/dsh-ssh/picker', 'GET');
  assert.deepEqual(picker.payload.slots, SLOTS);

  // Edit-project pick: binding + placeholder, NO separate workspace.
  const created = await call('/dsh-ssh/picker/create', 'POST', {
    name: 'demo', host: 'vps', remotePath: '~/project', register: false,
  });
  assert.equal(created.status, 200);
  assert.ok(created.payload.placeholderPath);
  assert.equal(fs.existsSync(path.join(created.payload.placeholderPath, '.dsh-ssh-workspace.json')), true);
  assert.equal(registryCreates, 0, 'edit-project pick must not register a duplicate workspace');
  assert.equal(created.payload.result.registration.registered, false);

  // Default (Add workspace) still registers.
  const again = await call('/dsh-ssh/picker/create', 'POST', {
    name: 'demo', host: 'vps', remotePath: '~/project',
  });
  assert.equal(again.status, 200);
  assert.equal(registryCreates, 1);
  assert.equal(again.payload.result.registration.registered, true);
});
