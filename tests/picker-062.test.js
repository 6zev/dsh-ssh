import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Interactive harness: stateful React stub + fetch stub driving the real
// DirectoryFlowPicker component (VS Code-style tree, 0.6.2).
function loadPicker() {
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
  const localTree = {
    '~': { path: '/home/u', entries: [
      { name: 'codes', path: '/home/u/codes', hidden: false },
      { name: '.hidden', path: '/home/u/.hidden', hidden: true },
    ] },
    '/home/u': null, '/home/u/codes': { path: '/home/u/codes', entries: [
      { name: 'proj', path: '/home/u/codes/proj', hidden: false },
    ] },
    '/home/u/codes/proj': { path: '/home/u/codes/proj', entries: [
      { name: 'src', path: '/home/u/codes/proj/src', hidden: false },
    ] },
    '/home/u/codes/proj/src': { path: '/home/u/codes/proj/src', entries: [] },
  };
  localTree['/home/u'] = localTree['~'];
  const remoteTree = {
    '~/': { path: '~/', entries: [{ name: 'srv', path: '~/srv', hidden: false }] },
    '~': { path: '~/', entries: [{ name: 'srv', path: '~/srv', hidden: false }] },
    '~/srv': { path: '~/srv', entries: [
      { name: 'app', path: '~/srv/app', hidden: false },
    ] },
    '~/srv/app': { path: '~/srv/app', entries: [] },
  };
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ url, body });
    let payload;
    if (url === '/dsh-ssh/picker') {
      payload = { ok: true, hosts: [{
        id: 'h1', name: 'vps', username: 'u', host: 'example.org',
        hostKeyTrusted: true, remoteDir: '~/',
      }], recentFolders: [] };
    } else if (url === '/dsh-ssh/local/browse') {
      payload = { ok: true, result: localTree[body.path]
        ?? { path: body.path, entries: [] } };
    } else if (url === '/dsh-ssh/picker/browse') {
      payload = { ok: true, result: remoteTree[body.path]
        ?? { path: body.path, entries: [] } };
    } else if (url === '/dsh-ssh/local/mkdir') {
      payload = { ok: true, result: { path: `${body.parentPath}/${body.name}` } };
    } else if (url === '/dsh-ssh/picker/mkdir') {
      payload = { ok: true, result: { path: `${body.parentPath}/${body.name}` } };
    } else if (url === '/dsh-ssh/clone') {
      payload = { ok: true, result: {
        id: 'job1', kind: body.kind, status: 'done',
        targetPath: `${body.parentPath}/${body.name || 'repo'}`,
      } };
    } else if (url === '/dsh-ssh/picker/create') {
      payload = { ok: true, placeholderPath: '/tmp/placeholder' };
    } else throw new Error(`unexpected fetch ${url}`);
    return { ok: true, json: async () => payload };
  };
  globalThis.document = {
    activeElement: null,
    getElementById: () => ({ }),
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
    for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); render(); }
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
const browseCount = (h, path) => h.calls.filter(
  (c) => c.url.endsWith('/browse') && c.body.path === path).length;
const crumbs = (h) => nodes(h).filter(
  (n) => n.type === 'button' && n.props.className === 'dsh-ssh-crumb');
const allText = (h) => nodes(h).map(textOf).join(' | ');

test('tree: lazy expand once, collapse/re-expand cached, click selects+toggles', async () => {
  const h = loadPicker();
  h.render(); await h.flush();
  assert.deepEqual(dirRows(h).map((r) => r.props['data-path']),
    ['/home/u', '/home/u/codes'], 'root expanded, hidden filtered');
  assert.equal(rowByPath(h, '/home/u').props['aria-expanded'], true);
  assert.equal(rowByPath(h, '/home/u').props['aria-selected'], true);
  assert.equal(browseCount(h, '/home/u/codes'), 0, 'children not fetched yet');
  // Click folder: select + expand (lazy fetch).
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush();
  assert.deepEqual(dirRows(h).map((r) => r.props['data-path']),
    ['/home/u', '/home/u/codes', '/home/u/codes/proj']);
  assert.equal(rowByPath(h, '/home/u/codes').props['aria-selected'], true);
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  assert.equal(browseCount(h, '/home/u/codes'), 1);
  // Click again: collapse, selection stays.
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush();
  assert.deepEqual(dirRows(h).map((r) => r.props['data-path']),
    ['/home/u', '/home/u/codes']);
  assert.equal(rowByPath(h, '/home/u/codes').props['aria-expanded'], false);
  // Chevron re-expand: instant from cache, no refetch, selection unchanged.
  chevronOf(h, '/home/u/codes').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes/proj'));
  assert.equal(browseCount(h, '/home/u/codes'), 1, 'cached, no refetch');
  // Chevron collapse does not change selection (still codes).
  chevronOf(h, '/home/u/codes').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  // Select proj (expand), Open opens the selected folder.
  chevronOf(h, '/home/u/codes').props.onClick({ stopPropagation: () => {} });
  await h.flush();
  rowByPath(h, '/home/u/codes/proj').props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes/proj/src'));
  buttons(h, 'Open')[0].props.onClick(); await h.flush();
  assert.deepEqual(h.picked, ['/home/u/codes/proj']);
});

test('tree: New folder + Clone target selected; new node expanded+selected', async () => {
  const h = loadPicker();
  h.render(); await h.flush();
  rowByPath(h, '/home/u/codes').props.onClick(); await h.flush();
  buttons(h, 'New folder')[0].props.onClick(); await h.flush();
  assert.ok(allText(h).includes('Create in codes'));
  const nameInput = nodes(h).find(
    (n) => n.type === 'input' && n.props.placeholder === 'Untitled folder');
  nameInput.props.onChange({ target: { value: 'fresh' } });
  await h.flush();
  buttons(h, 'Create')[0].props.onClick(); await h.flush();
  const mkdir = h.calls.find((c) => c.url === '/dsh-ssh/local/mkdir');
  assert.deepEqual(mkdir.body, { parentPath: '/home/u/codes', name: 'fresh' });
  assert.ok(rowByPath(h, '/home/u/codes/fresh'), 'new node visible under expanded parent');
  assert.equal(rowByPath(h, '/home/u/codes/fresh').props['aria-selected'], true);
  // Clone into selected (reselect codes first via chevron-safe row click
  // would collapse; use breadcrumb crumb to select codes).
  crumbs(h).find((c) => textOf(c).trim() === 'codes').props.onClick();
  await h.flush();
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  buttons(h, 'Clone repository')[0].props.onClick(); await h.flush();
  assert.ok(allText(h).includes('Clone into codes'));
  const urlInput = nodes(h).find(
    (n) => n.type === 'input' && String(n.props.placeholder ?? '').includes('github.com'));
  urlInput.props.onChange({ target: { value: 'https://github.com/o/repo.git' } });
  await h.flush();
  buttons(h, 'Clone')[0].props.onClick(); await h.flush();
  const clone = h.calls.find((c) => c.url === '/dsh-ssh/clone');
  assert.equal(clone.body.parentPath, '/home/u/codes');
  assert.deepEqual(h.picked, ['/home/u/codes/repo']);
});

test('tree: path edit jumps expanding ancestors; hidden toggle uses cache', async () => {
  const h = loadPicker();
  h.render(); await h.flush();
  const pencil = nodes(h).find((n) => n.props['aria-label'] === 'Edit path');
  pencil.props.onClick(); await h.flush();
  const pathInput = nodes(h).find(
    (n) => n.type === 'input' && n.props['aria-label'] === 'Edit path');
  pathInput.props.onChange({ target: { value: '/home/u/codes/proj' } });
  await h.flush();
  const pathInput2 = nodes(h).find(
    (n) => n.type === 'input' && n.props['aria-label'] === 'Edit path');
  pathInput2.props.onKeyDown({
    key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
  });
  await h.flush();
  assert.ok(rowByPath(h, '/home/u/codes/proj'), 'ancestors expanded to target');
  assert.equal(rowByPath(h, '/home/u/codes').props['aria-expanded'], true);
  assert.equal(rowByPath(h, '/home/u/codes/proj').props['aria-selected'], true);
  // Show hidden: cached root children filtered, no refetch of root.
  const rootFetches = browseCount(h, '~');
  buttons(h, 'Show hidden')[0].props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '/home/u/.hidden'));
  assert.equal(browseCount(h, '~'), rootFetches);
  buttons(h, 'Show hidden')[0].props.onClick(); await h.flush();
  assert.equal(rowByPath(h, '/home/u/.hidden'), undefined);
});

test('tree: remote host root, lazy expand, Add = selected', async () => {
  const h = loadPicker();
  h.render(); await h.flush();
  buttons(h, 'Remote')[0].props.onClick(); await h.flush();
  assert.ok(nodes(h).some((n) => n.type === 'select'),
    'host picker stays visible to change host');
  assert.deepEqual(dirRows(h).map((r) => r.props['data-path']), ['~/', '~/srv']);
  rowByPath(h, '~/srv').props.onClick(); await h.flush();
  assert.ok(rowByPath(h, '~/srv/app'));
  assert.ok(allText(h).includes('Selected folder: ~/srv'));
  buttons(h, 'Add remote workspace')[0].props.onClick(); await h.flush();
  const create = h.calls.find((c) => c.url === '/dsh-ssh/picker/create');
  assert.equal(create.body.remotePath, '~/srv');
  assert.deepEqual(h.picked, ['/tmp/placeholder']);
});

test('tree keyboard: Down/Up select, Right expand/child, Left collapse/parent, Enter opens', async () => {
  const h = loadPicker();
  h.render(); await h.flush();
  const key = async (k) => {
    const content = nodes(h).find((n) => n.props.className === 'dsh-ssh-picker-content');
    content.props.onKeyDown({
      key: k, target: { tagName: 'DIV' }, preventDefault: () => {},
      currentTarget: { querySelectorAll: () => [] },
    });
    await h.flush();
  };
  await key('ArrowDown'); // root -> codes
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  await key('ArrowRight'); // expand codes
  assert.ok(rowByPath(h, '/home/u/codes/proj'));
  await key('ArrowRight'); // move to first child
  assert.ok(allText(h).includes('Selected folder: /home/u/codes/proj'));
  await key('ArrowLeft'); // proj collapsed -> parent codes
  assert.ok(allText(h).includes('Selected folder: /home/u/codes'));
  await key('ArrowLeft'); // codes expanded -> collapse
  assert.equal(rowByPath(h, '/home/u/codes/proj'), undefined);
  await key('ArrowUp'); // codes -> root
  assert.ok(allText(h).includes('Selected folder: /home/u'));
  await key('ArrowDown');
  await key('Enter'); // opens selected
  assert.deepEqual(h.picked, ['/home/u/codes']);
});

test('tree helpers + render smoke + responsive CSS', () => {
  const h = loadPicker();
  const {
    parentPath, isPathUnder, ancestorPaths, createTreeState,
    treeSetChildren, treeSetExpanded, flattenVisibleTree,
  } = h.mod.__test;
  assert.equal(parentPath('/a/b/c'), '/a/b');
  assert.equal(parentPath('/'), '/');
  assert.equal(parentPath('~/srv/app'), '~/srv');
  assert.equal(isPathUnder('/a/b', '/a'), true);
  assert.equal(isPathUnder('/ab', '/a'), false);
  assert.deepEqual(ancestorPaths('/home/u', '/home/u/codes/proj'),
    ['/home/u', '/home/u/codes', '/home/u/codes/proj']);
  assert.equal(ancestorPaths('/home/u', '/etc'), null);
  let tree = createTreeState({ name: 'u', path: '/home/u' }, [
    { name: 'codes', path: '/home/u/codes', hidden: false },
    { name: '.h', path: '/home/u/.h', hidden: true },
  ]);
  tree = treeSetChildren(tree, '/home/u/codes', [
    { name: 'proj', path: '/home/u/codes/proj', hidden: false },
  ]);
  assert.deepEqual(flattenVisibleTree(tree, false).map((r) => r.node.path),
    ['/home/u', '/home/u/codes'], 'collapsed child cached but not visible');
  tree = treeSetExpanded(tree, '/home/u/codes', true);
  assert.deepEqual(flattenVisibleTree(tree, false).map((r) => [r.node.path, r.depth]),
    [['/home/u', 0], ['/home/u/codes', 1], ['/home/u/codes/proj', 2]]);
  assert.equal(flattenVisibleTree(tree, true).length, 4, 'hidden shown on toggle');
  const code = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(code.includes("role: 'tree'"));
  assert.ok(code.includes("'aria-expanded'"));
  assert.ok(code.includes('dsh-ssh-guide'), 'indent guides');
  assert.ok(code.includes('@media (max-width:640px)'), 'narrow stacking CSS');
  assert.ok(code.includes('dsh-ssh-picker-titlerow{flex-wrap:wrap!important}'));
  assert.ok(code.includes('@media (pointer:coarse)'), 'touch targets CSS');
  assert.ok(code.includes('.dsh-ssh-dir{min-height:40px!important}'));
  assert.ok(code.includes("width: 'min(680px, calc(100vw - 32px))'"));
  assert.equal(code.includes('millerRow'), false);
});
