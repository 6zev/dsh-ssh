import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Audit 0.6.3 regression harness: stateful React stub + controllable
// (deferred) fetch stub driving the real DirectoryFlowPicker.
function loadPicker(handler) {
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  let captured;
  const window = {
    __ModuleLoader__: { load: (def) => { captured = def; } },
    localStorage: { getItem: () => '[]', setItem: () => {} },
  };
  new Function('window', code)(window);
  const slots = [];
  let cursor = 0;
  const react = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({
      type, children,
      props: { ...(props ?? {}), ...(children.length ? { children } : {}) },
    }),
    useState: (init) => {
      const i = cursor++;
      if (!slots[i]) {
        slots[i] = { value: typeof init === 'function' ? init() : init };
        slots[i].set = (next) => {
          slots[i].value = typeof next === 'function' ? next(slots[i].value) : next;
        };
      }
      return [slots[i].value, slots[i].set];
    },
    useEffect: (fn, deps) => {
      const i = cursor++;
      const prev = slots[i]?.deps;
      const changed = !prev || !deps || deps.length !== prev.length
        || deps.some((d, j) => !Object.is(d, prev[j]));
      slots[i] = { deps, pending: changed ? fn : null };
    },
    useCallback: (fn) => fn,
  };
  const mod = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require ${name}`);
  });
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ url, body });
    const payload = await handler(url, body, calls);
    return { ok: true, json: async () => payload };
  };
  globalThis.document = {
    activeElement: null,
    getElementById: () => ({}),
    createElement: () => ({}),
    head: { appendChild: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  };
  const picked = [];
  let tree;
  const render = () => {
    cursor = 0;
    tree = mod.__test.DirectoryFlowPicker({
      open: true, busy: false,
      onPicked: (p) => picked.push(p), onCancel: () => picked.push('CANCEL'),
    });
    for (const slot of slots) {
      if (slot?.pending) { const fn = slot.pending; slot.pending = null; fn(); }
    }
    return tree;
  };
  const flush = async () => {
    for (let i = 0; i < 14; i++) { await new Promise((r) => setImmediate(r)); render(); }
    return tree;
  };
  return { mod, calls, picked, render, flush, get tree() { return tree; } };
}
function expand(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') return out;
  if (Array.isArray(node)) { for (const c of node) expand(c, out); return out; }
  if (typeof node.type === 'function') return expand(node.type(node.props), out);
  out.push(node);
  for (const c of node.children ?? []) expand(c, out);
  return out;
}
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node.type === 'function') return textOf(node.type(node.props));
  return (node.children ?? []).map(textOf).join('');
}
const nodes = (h) => expand(h.tree);
const buttons = (h, label) => nodes(h).filter(
  (n) => n.type === 'button' && textOf(n).trim() === label);
const dirRows = (h) => nodes(h).filter((n) => n.props.role === 'treeitem');
const rowByPath = (h, path) => dirRows(h).find((r) => r.props['data-path'] === path);
const chevronOf = (h, path) => nodes(h).find((n) => n.props['data-chevron'] === path);
const allText = (h) => nodes(h).map(textOf).join(' | ');
const deferred = () => {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const level = (path, names) => ({
  ok: true,
  result: {
    path,
    entries: names.map((name) => ({
      name, hidden: name.startsWith('.'),
      path: `${path.replace(/\/$/, '')}/${name}`,
    })),
  },
});
const HOSTS = [
  { id: 'vps1', name: 'vps1', username: 'alice', host: 'one.example', hostKeyTrusted: true, remoteDir: '/home/alice' },
  { id: 'vps2', name: 'vps2', username: 'bob', host: 'two.example', hostKeyTrusted: true, remoteDir: '/srv/bob' },
];
const baseHandler = (overrides = {}) => async (url, body, calls) => {
  if (overrides[url]) return overrides[url](body, calls);
  if (url === '/dsh-ssh/picker') return { ok: true, hosts: HOSTS, recentFolders: [] };
  if (url === '/dsh-ssh/local/browse') {
    if (body.path === '~' || body.path === '/home/u') return level('/home/u', ['codes']);
    if (body.path === '/home/u/codes') return level(body.path, ['proj']);
    return level(body.path, []);
  }
  if (url === '/dsh-ssh/picker/browse') {
    if (body.host === 'vps1' && body.path === '/home/alice') return level(body.path, ['proj']);
    if (body.host === 'vps1') return level(body.path, []);
    if (body.host === 'vps2' && body.path === '/srv/bob') return level(body.path, ['site']);
    if (body.host === 'vps2') return level(body.path, []);
  }
  if (url === '/dsh-ssh/picker/create') return { ok: true, placeholderPath: '/tmp/ph' };
  if (url === '/dsh-ssh/local/mkdir') {
    return { ok: true, result: { path: `${body.parentPath}/${body.name}` } };
  }
  throw new Error(`unexpected fetch ${url} ${JSON.stringify(body)}`);
};
async function openRemote(h) {
  h.render(); await h.flush();
  buttons(h, 'Remote')[0].props.onClick(); await h.flush();
}
const hostSelect = (h) => nodes(h).find((n) => n.type === 'select');

test('audit1: host switch resets to new host remoteDir, Add uses new host+path', async () => {
  const h = loadPicker(baseHandler());
  await openRemote(h);
  rowByPath(h, '/home/alice/proj').props.onClick(); await h.flush();
  assert.ok(allText(h).includes('Selected folder: /home/alice/proj'));
  hostSelect(h).props.onChange({ target: { value: 'vps2' } });
  await h.flush();
  const browses = h.calls.filter((c) => c.url === '/dsh-ssh/picker/browse');
  assert.ok(browses.some((c) => c.body.host === 'vps2' && c.body.path === '/srv/bob'),
    'browses vps2 remoteDir');
  assert.equal(browses.some((c) => c.body.host === 'vps2' && c.body.path === '/home/alice/proj'),
    false, 'old host path never browsed on new host');
  assert.ok(allText(h).includes('Selected folder: /srv/bob'));
  assert.equal(allText(h).includes('/home/alice/proj'), false);
  buttons(h, 'Add remote workspace')[0].props.onClick(); await h.flush();
  const create = h.calls.find((c) => c.url === '/dsh-ssh/picker/create');
  assert.equal(create.body.host, 'vps2');
  assert.equal(create.body.remotePath, '/srv/bob');
});

test('audit1b: host switch browse error disables Add/New/Clone, no stale footer', async () => {
  const h = loadPicker(baseHandler({
    '/dsh-ssh/picker/browse': async (body) => {
      if (body.host === 'vps2') throw new Error('no such directory');
      if (body.path === '/home/alice') return level(body.path, ['proj']);
      return level(body.path, []);
    },
  }));
  await openRemote(h);
  rowByPath(h, '/home/alice/proj').props.onClick(); await h.flush();
  hostSelect(h).props.onChange({ target: { value: 'vps2' } });
  await h.flush();
  assert.ok(allText(h).includes('no such directory'));
  assert.equal(allText(h).includes('Selected folder: /home/alice/proj'), false);
  assert.equal(buttons(h, 'Add remote workspace')[0].props.disabled, true);
  assert.equal(buttons(h, 'New folder')[0].props.disabled, true);
  assert.equal(buttons(h, 'Clone repository')[0].props.disabled, true);
  assert.ok(buttons(h, 'Retry').length, 'retry affordance in error state');
});

test('audit2: stale expand from previous host does not overwrite/cache new host tree', async () => {
  const slow = deferred();
  const h = loadPicker(baseHandler({
    '/dsh-ssh/picker/browse': async (body) => {
      if (body.path === '/home/alice' || body.path === '/srv/bob') {
        return level(body.path, ['shared']);
      }
      if (body.path.endsWith('/shared') && body.host === 'vps1') {
        await slow.promise;
        return level(body.path, ['from-vps1']);
      }
      if (body.path.endsWith('/shared') && body.host === 'vps2') {
        return level(body.path, ['from-vps2']);
      }
      return level(body.path, []);
    },
  }));
  await openRemote(h);
  chevronOf(h, '/home/alice/shared').props.onClick({ stopPropagation: () => {} });
  await h.flush(); // vps1 expand in flight (deferred)
  hostSelect(h).props.onChange({ target: { value: 'vps2' } });
  await h.flush();
  chevronOf(h, '/srv/bob/shared').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  assert.ok(rowByPath(h, '/srv/bob/shared/from-vps2'));
  slow.resolve(); await h.flush(); // stale vps1 result lands late
  assert.ok(rowByPath(h, '/srv/bob/shared/from-vps2'), 'new host children kept');
  assert.equal(dirRows(h).some((r) => r.props['data-path'].includes('from-vps1')), false);
  // Collapse/re-expand: cache is vps2's, no poisoned entry.
  chevronOf(h, '/srv/bob/shared').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  chevronOf(h, '/srv/bob/shared').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  assert.ok(rowByPath(h, '/srv/bob/shared/from-vps2'));
});

test('audit2b: slow Refresh does not make just-created folder vanish', async () => {
  const slowRefresh = deferred();
  let codesBrowses = 0;
  const h = loadPicker(baseHandler({
    '/dsh-ssh/local/browse': async (body) => {
      if (body.path === '~' || body.path === '/home/u') return level('/home/u', ['codes']);
      if (body.path === '/home/u/codes') {
        codesBrowses++;
        if (codesBrowses === 1) return level(body.path, ['proj']); // expand
        if (codesBrowses === 2) { // slow Refresh, stale snapshot
          await slowRefresh.promise;
          return level(body.path, ['proj']);
        }
        return level(body.path, ['proj', 'fresh']); // create-flow refresh
      }
      return level(body.path, []);
    },
  }));
  h.render(); await h.flush();
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush();
  buttons(h, 'Refresh')[0].props.onClick(); await h.flush(); // in flight
  buttons(h, 'New folder')[0].props.onClick(); await h.flush();
  const nameInput = nodes(h).find(
    (n) => n.type === 'input' && n.props.placeholder === 'Untitled folder');
  nameInput.props.onChange({ target: { value: 'fresh' } }); await h.flush();
  buttons(h, 'Create')[0].props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes/fresh'));
  slowRefresh.resolve(); await h.flush(); // stale refresh lands
  assert.ok(rowByPath(h, '/home/u/codes/fresh'), 'created folder survives stale refresh');
  assert.equal(rowByPath(h, '/home/u/codes/fresh').props['aria-selected'], true);
});

test('audit3: switching to Remote before local browse returns does not empty Local', async () => {
  const slowLocal = deferred();
  const h = loadPicker(baseHandler({
    '/dsh-ssh/local/browse': async (body) => {
      await slowLocal.promise;
      if (body.path === '~' || body.path === '/home/u') return level('/home/u', ['codes']);
      return level(body.path, []);
    },
  }));
  h.render(); await h.flush();
  buttons(h, 'Remote')[0].props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/alice/proj'), 'remote loaded meanwhile');
  slowLocal.resolve(); await h.flush();
  buttons(h, 'Local')[0].props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes'), 'local tree present after return');
  assert.equal(buttons(h, 'Open')[0].props.disabled, false);
  assert.equal(buttons(h, 'New folder')[0].props.disabled, false);
});

test('audit3b: local browse error shows Retry and recovers', async () => {
  let attempts = 0;
  const h = loadPicker(baseHandler({
    '/dsh-ssh/local/browse': async (body) => {
      attempts++;
      if (attempts === 1) throw new Error('local browse boom');
      if (body.path === '~' || body.path === '/home/u') return level('/home/u', ['codes']);
      return level(body.path, []);
    },
  }));
  h.render(); await h.flush();
  assert.ok(allText(h).includes('local browse boom'));
  assert.equal(buttons(h, 'Open')[0].props.disabled, true);
  assert.ok(buttons(h, 'Retry').length, 'retry affordance');
  buttons(h, 'Retry')[0].props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes'));
  assert.equal(buttons(h, 'Open')[0].props.disabled, false);
});

test('audit4: chevron coarse hit box; collapse ancestor moves selection to it', async () => {
  const h = loadPicker(baseHandler());
  h.render(); await h.flush();
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush();
  rowByPath(h, '/home/u/codes/proj').props.onClick(); await h.flush();
  assert.ok(allText(h).includes('Selected folder: /home/u/codes/proj'));
  chevronOf(h, '/home/u/codes').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  assert.equal(rowByPath(h, '/home/u/codes/proj'), undefined, 'descendant hidden');
  assert.equal(rowByPath(h, '/home/u/codes').props['aria-selected'], true,
    'selection moved to visible collapsed ancestor');
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  assert.equal(allText(h).includes('Selected folder: /home/u/codes/proj'), false);
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(code.includes('dsh-ssh-chevron'), 'chevron class for hit-box CSS');
  assert.ok(/\.dsh-ssh-chevron\{[^}]*40px/.test(code), 'coarse chevron hit box >=40px');
  // Footer shows the full path (wraps, not ellipsis-truncated).
  const hint = nodes(h).find((n) => textOf(n).startsWith('Selected folder:'));
  assert.notEqual(hint.props.style.whiteSpace, 'nowrap');
  assert.notEqual(hint.props.style.textOverflow, 'ellipsis');
});

test('audit5: path-edit reveal inserts externally-created folder + scrolls to it', async () => {
  const h = loadPicker(baseHandler({
    '/dsh-ssh/local/browse': async (body) => {
      if (body.path === '~' || body.path === '/home/u') return level('/home/u', ['codes']);
      if (body.path === '/home/u/codes') return level(body.path, ['proj']); // cached, no external
      return level(body.path, []);
    },
  }));
  h.render(); await h.flush();
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush(); // cache codes children
  const pencil = nodes(h).find((n) => n.props['aria-label'] === 'Edit path');
  pencil.props.onClick(); await h.flush();
  const pathInput = nodes(h).find(
    (n) => n.type === 'input' && n.props['aria-label'] === 'Edit path');
  pathInput.props.onChange({ target: { value: '/home/u/codes/external' } });
  await h.flush();
  nodes(h).find((n) => n.type === 'input' && n.props['aria-label'] === 'Edit path')
    .props.onKeyDown({ key: 'Enter', preventDefault: () => {}, stopPropagation: () => {} });
  await h.flush();
  const row = rowByPath(h, '/home/u/codes/external');
  assert.ok(row, 'revealed folder visible in tree despite stale parent cache');
  assert.equal(row.props['aria-selected'], true);
  // Scroll helper: finds selected row, scrollIntoView block nearest.
  const { scrollSelectedIntoView } = h.mod.__test;
  assert.equal(typeof scrollSelectedIntoView, 'function');
  const seen = [];
  const fakeDoc = {
    querySelectorAll: () => [
      { dataset: { path: '/other' }, scrollIntoView: (o) => seen.push(['other', o]) },
      { dataset: { path: '/home/u/codes/external' }, scrollIntoView: (o) => seen.push(['ext', o]) },
    ],
  };
  assert.equal(scrollSelectedIntoView(fakeDoc, '/home/u/codes/external'), true);
  assert.deepEqual(seen, [['ext', { block: 'nearest' }]]);
});

test('audit2c: stale path-edit jump does not land on the new host', async () => {
  const slowJump = deferred();
  const h = loadPicker(baseHandler({
    '/dsh-ssh/picker/browse': async (body) => {
      if (body.host === 'vps1' && body.path === '/home/alice/deep') {
        await slowJump.promise;
        return level(body.path, []);
      }
      if (body.host === 'vps1' && body.path === '/home/alice') return level(body.path, ['proj']);
      if (body.host === 'vps2' && body.path === '/srv/bob') return level(body.path, ['site']);
      return level(body.path, []);
    },
  }));
  await openRemote(h);
  const pencil = nodes(h).find((n) => n.props['aria-label'] === 'Edit path');
  pencil.props.onClick(); await h.flush();
  const pathInput = nodes(h).find(
    (n) => n.type === 'input' && n.props['aria-label'] === 'Edit path');
  pathInput.props.onChange({ target: { value: '/home/alice/deep' } });
  await h.flush();
  nodes(h).find((n) => n.type === 'input' && n.props['aria-label'] === 'Edit path')
    .props.onKeyDown({ key: 'Enter', preventDefault: () => {}, stopPropagation: () => {} });
  await h.flush(); // jump browse in flight
  hostSelect(h).props.onChange({ target: { value: 'vps2' } });
  await h.flush();
  assert.ok(allText(h).includes('Selected folder: /srv/bob'));
  slowJump.resolve(); await h.flush(); // stale jump lands late
  assert.ok(allText(h).includes('Selected folder: /srv/bob'),
    'new host selection unchanged by stale jump');
  assert.equal(allText(h).includes('/home/alice/deep'), false);
  buttons(h, 'Add remote workspace')[0].props.onClick(); await h.flush();
  const create = h.calls.find((c) => c.url === '/dsh-ssh/picker/create');
  assert.equal(create.body.host, 'vps2');
  assert.equal(create.body.remotePath, '/srv/bob');
});
