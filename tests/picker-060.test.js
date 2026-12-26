import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSandbox, addHost } from './helpers.js';
import { createSshRoutes } from '../lib/routes.js';
import {
  CloneManager, deriveCloneName, parseCloneUrl, redactCloneUrl, validateFolderName,
} from '../lib/clone.js';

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

async function waitClone(call, id, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { payload } = await call('/dsh-ssh/clone', 'POST', { action: 'status', id });
    if (payload.result.status !== 'running') return payload.result;
    if (Date.now() > deadline) throw new Error(`clone ${id} still running`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

test('clone URL parsing: forms, name derivation, credential stripping', () => {
  assert.deepEqual(parseCloneUrl('https://github.com/6zev/dsh-ssh.git'), {
    url: 'https://github.com/6zev/dsh-ssh.git', name: 'dsh-ssh',
    hadCredentials: false, protocol: 'https',
  });
  const cred = parseCloneUrl('https://user:ghp_secret123@github.com/owner/repo.git');
  assert.equal(cred.hadCredentials, true);
  assert.equal(cred.url.includes('ghp_secret123'), false);
  assert.equal(cred.name, 'repo');
  assert.equal(parseCloneUrl('git@github.com:owner/my-repo.git').name, 'my-repo');
  assert.equal(parseCloneUrl('ssh://git@host.xz:2222/a/b.git').name, 'b');
  assert.equal(parseCloneUrl('file:///tmp/fixture.git').name, 'fixture');
  assert.equal(deriveCloneName('/owner/repo/'), 'repo');
  assert.throws(() => parseCloneUrl('--upload-pack=touch /tmp/x'), /must not start/);
  assert.throws(() => parseCloneUrl('https://exa mple.com/x.git'), /spaces/);
  assert.throws(() => parseCloneUrl('ftp://host/repo.git'), /unsupported/);
  assert.throws(() => parseCloneUrl(''), /required/);
  assert.equal(redactCloneUrl('fatal: https://u:tok@github.com/x'), 'fatal: https://***@github.com/x');
  assert.equal(validateFolderName('my folder'), 'my folder');
  assert.throws(() => validateFolderName('a/b'), /single name/);
  assert.throws(() => validateFolderName('..'), /not a folder name/);
  assert.throws(() => validateFolderName('  '), /required/);
});

test('picker mkdir: local + remote, exists and validation errors', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {});
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const { call } = routeCaller(routes);
  const localParent = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-mkdir-'));
  t.after(() => fs.rmSync(localParent, { recursive: true, force: true }));

  const made = await call('/dsh-ssh/local/mkdir', 'POST', { parentPath: localParent, name: 'fresh' });
  assert.equal(made.status, 200);
  assert.equal(fs.statSync(path.join(localParent, 'fresh')).isDirectory(), true);
  const again = await call('/dsh-ssh/local/mkdir', 'POST', { parentPath: localParent, name: 'fresh' });
  assert.equal(again.status, 400);
  assert.match(again.payload.error, /already exists/);
  const escape = await call('/dsh-ssh/local/mkdir', 'POST', { parentPath: localParent, name: '../evil' });
  assert.equal(escape.status, 400);
  assert.equal(fs.existsSync(path.join(path.dirname(localParent), 'evil')), false);
  const cross = await call('/dsh-ssh/local/mkdir', 'POST',
    { parentPath: localParent, name: 'evil2' },
    { host: 'localhost:3000', origin: 'https://evil.example' });
  assert.equal(cross.status, 403);

  const remote = await call('/dsh-ssh/picker/mkdir', 'POST',
    { host: 'vps', parentPath: '~', name: 'remote-fresh' });
  assert.equal(remote.status, 200, JSON.stringify(remote.payload));
  assert.equal(fs.statSync(path.join(sb.remoteHome, 'remote-fresh')).isDirectory(), true);
  const remoteAgain = await call('/dsh-ssh/picker/mkdir', 'POST',
    { host: 'vps', parentPath: '~', name: 'remote-fresh' });
  assert.equal(remoteAgain.status, 400);
  assert.match(remoteAgain.payload.error, /already exists/);
  const remoteEscape = await call('/dsh-ssh/picker/mkdir', 'POST',
    { host: 'vps', parentPath: '~', name: 'a/b' });
  assert.equal(remoteEscape.status, 400);

  // Browse now carries entries with hidden flags for the Show-hidden toggle.
  fs.mkdirSync(path.join(localParent, '.hidden-dir'));
  const browse = await call('/dsh-ssh/local/browse', 'POST', { path: localParent });
  const hidden = browse.payload.result.entries.find((e) => e.name === '.hidden-dir');
  assert.equal(hidden.hidden, true);
  assert.equal(browse.payload.result.dirs.includes('.hidden-dir'), false);
  const remoteBrowse = await call('/dsh-ssh/picker/browse', 'POST', { host: 'vps', path: '~' });
  assert.ok(remoteBrowse.payload.result.entries.some((e) => e.name === 'remote-fresh' && e.hidden === false));
});

test('clone local: file:// fixture end-to-end, exists, cancel, error tail', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {});
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const { call } = routeCaller(routes);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-clone-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'fixture');
  fs.mkdirSync(src);
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(['init', '-q', '-b', 'main'], src);
  git(['config', 'user.email', 't@example.com'], src);
  git(['config', 'user.name', 't'], src);
  fs.writeFileSync(path.join(src, 'hello.txt'), 'hello\n');
  git(['add', '.'], src);
  git(['commit', '-qm', 'init'], src);

  const parent = path.join(root, 'dest');
  fs.mkdirSync(parent);
  const started = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'local', parentPath: parent, url: `file://${src}`,
  });
  assert.equal(started.status, 200, JSON.stringify(started.payload));
  assert.equal(started.payload.result.name, 'fixture');
  const done = await waitClone(call, started.payload.result.id);
  assert.equal(done.status, 'done', done.error ?? done.log);
  assert.equal(fs.readFileSync(path.join(parent, 'fixture', 'hello.txt'), 'utf8'), 'hello\n');

  const exists = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'local', parentPath: parent, url: `file://${src}`,
  });
  assert.equal(exists.status, 400);
  assert.match(exists.payload.error, /already exists/);

  const bad = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'local', parentPath: parent,
    url: 'https://user:tok123@127.0.0.1:9/nope.git', name: 'nope',
  });
  assert.equal(bad.status, 200);
  assert.equal(bad.payload.result.hadCredentials, true);
  assert.equal(JSON.stringify(bad.payload).includes('tok123'), false);
  const failed = await waitClone(call, bad.payload.result.id);
  assert.equal(failed.status, 'failed');
  assert.ok(failed.error.includes('git clone failed'));
  assert.equal(JSON.stringify(failed).includes('tok123'), false);

  // Cancel: a clone of a repo with a slow transport is hard to fixture;
  // cancelling a finished/unknown job must still behave sanely.
  const cancelled = await call('/dsh-ssh/clone', 'POST',
    { action: 'cancel', id: started.payload.result.id });
  assert.equal(cancelled.payload.result.status, 'done');
  const unknown = await call('/dsh-ssh/clone', 'POST', { action: 'status', id: 'clone-nope' });
  assert.equal(unknown.status, 400);
});

test('clone local cancel kills a running git process', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-clone-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Fake git that sleeps: proves cancel reaches the process group.
  const fakeGit = path.join(root, 'fake-git');
  fs.writeFileSync(fakeGit, '#!/bin/sh\necho cloning...\nsleep 30\n', { mode: 0o755 });
  const manager = new CloneManager({ gitBin: fakeGit });
  const job = await manager.start({
    kind: 'local', parentPath: root, url: 'https://example.com/slow.git',
  });
  assert.equal(job.status, 'running');
  const cancelled = await manager.cancel(job.id);
  assert.equal(cancelled.status, 'cancelled');
  const status = await manager.status(job.id);
  assert.equal(status.status, 'cancelled');
});

test('clone remote: detached job on host, poll to done, target exists', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store, {});
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const { call } = routeCaller(routes);
  // Fixture repo inside the fake remote home; clone it via file:// there.
  const src = path.join(sb.remoteHome, 'fixture');
  fs.mkdirSync(src);
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(['init', '-q', '-b', 'main'], src);
  git(['config', 'user.email', 't@example.com'], src);
  git(['config', 'user.name', 't'], src);
  fs.writeFileSync(path.join(src, 'remote.txt'), 'remote\n');
  git(['add', '.'], src);
  git(['commit', '-qm', 'init'], src);
  fs.mkdirSync(path.join(sb.remoteHome, 'work'));

  const started = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'remote', host: 'vps', parentPath: '~/work',
    url: `file://${src}`, shallow: true,
  });
  assert.equal(started.status, 200, JSON.stringify(started.payload));
  assert.equal(started.payload.result.kind, 'remote');
  const done = await waitClone(call, started.payload.result.id);
  assert.equal(done.status, 'done', done.error ?? done.log);
  assert.equal(done.targetPath.endsWith('/work/fixture'), true);
  assert.equal(
    fs.readFileSync(path.join(sb.remoteHome, 'work', 'fixture', 'remote.txt'), 'utf8'),
    'remote\n',
  );
  const exists = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'remote', host: 'vps', parentPath: '~/work',
    url: `file://${src}`,
  });
  assert.equal(exists.status, 400);
  assert.match(exists.payload.error, /already exists/);
  // The stored job command must never carry URL credentials.
  const cred = await call('/dsh-ssh/clone', 'POST', {
    action: 'start', kind: 'remote', host: 'vps', parentPath: '~/work',
    url: 'https://user:tok999@127.0.0.1:9/nope.git', name: 'nope',
  });
  assert.equal(cred.payload.result.hadCredentials, true);
  assert.equal(JSON.stringify(sb.store.listJobs()).includes('tok999'), false);
  const failed = await waitClone(call, cred.payload.result.id);
  assert.equal(failed.status, 'failed');
  assert.equal(JSON.stringify(failed).includes('tok999'), false);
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

function flattenText(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) flattenText(child, out); return out; }
  if (typeof node.type === 'function') return flattenText(node.type(node.props), out);
  for (const child of node.children ?? []) flattenText(child, out);
  return out;
}

test('picker dialog: native-parity structure, New folder + Clone in footer', () => {
  const mod = loadClient();
  const tree = mod.__test.DirectoryFlowPicker({
    open: true, busy: false, onPicked: () => {}, onCancel: () => {},
  });
  const text = flattenText(tree).join(' | ');
  for (const label of ['Select Workspace Directory', 'Local', 'Remote',
    'New folder', 'Clone repository', 'Show hidden', 'Cancel', 'Open']) {
    assert.ok(text.includes(label), `dialog shows "${label}": ${text}`);
  }
  assert.equal(mod.__test.deriveCloneNameClient('git@github.com:owner/repo.git'), 'repo');
  assert.equal(mod.__test.cloneUrlHasCredentials('https://u:tok@github.com/x.git'), true);
  assert.equal(mod.__test.cloneUrlHasCredentials('git@github.com:x/y.git'), false);
  assert.equal(mod.__test.folderNameError('a/b') !== '', true);
  assert.equal(mod.__test.folderNameError('fine name'), '');
});
