import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, waitFor } from './helpers.js';
import { normalizeRelPath, META_FILE } from '../lib/workspace.js';
import { createSshRoutes } from '../lib/routes.js';

async function setupProject(t) {
  const sb = makeSandbox(t);
  addHost(sb.store);
  const proj = path.join(sb.remoteHome, 'project');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'README.md'), '# demo\nhello workspace\n');
  fs.writeFileSync(path.join(proj, 'src', 'main.js'), 'const x = 1;\nconsole.log(x);\n');
  fs.writeFileSync(path.join(proj, 'node_modules', 'dep', 'index.js'), 'hello ignored\n');
  const created = await sb.remoteWs.create({ name: 'demo', host: 'vps', remotePath: '~/project' });
  return { ...sb, proj, created };
}

test('normalizeRelPath refuses escapes and absolutes', () => {
  assert.equal(normalizeRelPath('src/main.js'), 'src/main.js');
  assert.equal(normalizeRelPath('./src//main.js'), 'src/main.js');
  assert.equal(normalizeRelPath(''), '');
  assert.throws(() => normalizeRelPath('../etc/passwd'), /escapes/);
  assert.throws(() => normalizeRelPath('src/../../etc'), /escapes/);
  assert.throws(() => normalizeRelPath('/etc/passwd'), /workspace-relative/);
  assert.throws(() => normalizeRelPath('~/secret'), /workspace-relative/);
});

test('create binds host+remotePath, placeholder meta, active default', async (t) => {
  const { remoteWs, created, store } = await setupProject(t);
  assert.equal(created.name, 'demo');
  assert.equal(created.active, true);
  assert.equal(created.registration.registered, false); // no registry in sandbox
  assert.match(created.registration.hint, /no workspaceRegistry/);
  const meta = JSON.parse(fs.readFileSync(path.join(created.registration.localDir, META_FILE), 'utf8'));
  assert.equal(meta.host, 'vps');
  assert.equal(meta.remotePath, '~/project');
  assert.equal(store.activeWorkspace().name, 'demo');
  // binding: explicit, cwd placeholder, active fallback
  assert.equal(remoteWs.resolveBinding({ workspace: 'demo' }).via, 'explicit');
  const cwdCtx = { agent: { session: { header: { cwd: created.registration.localDir } } } };
  assert.equal(remoteWs.resolveBinding({ execCtx: cwdCtx }).via, 'session-cwd');
  assert.equal(remoteWs.resolveBinding({}).via, 'active');
  assert.throws(() => remoteWs.resolveBinding({ workspace: 'nope' }), /unknown remote workspace/);
});

test('create refuses missing remote dir and unknown host', async (t) => {
  const sb = makeSandbox(t);
  addHost(sb.store);
  await assert.rejects(
    () => sb.remoteWs.create({ name: 'bad', host: 'vps', remotePath: '~/no-such-dir' }),
    /dir check failed/,
  );
  await assert.rejects(
    () => sb.remoteWs.create({ name: 'bad2', host: 'ghost', remotePath: '~/x' }),
    /unknown SSH host/,
  );
});

test('read/write/edit/list/search confined to workspace', async (t) => {
  const { remoteWs, proj } = await setupProject(t);
  const ws = remoteWs.resolveBinding({}).ws;

  const read = await remoteWs.read(ws, 'README.md');
  assert.match(read.content, /hello workspace/);
  assert.equal(read.truncated, false);

  const page = await remoteWs.read(ws, 'src/main.js', { startLine: 2, endLine: 2 });
  assert.equal(page.content, 'console.log(x);');

  await remoteWs.write(ws, 'src/new.txt', 'fresh content\n');
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'new.txt'), 'utf8'), 'fresh content\n');

  await remoteWs.edit(ws, 'src/main.js', 'const x = 1;', 'const x = 42;');
  assert.match(fs.readFileSync(path.join(proj, 'src', 'main.js'), 'utf8'), /42/);
  await assert.rejects(() => remoteWs.edit(ws, 'src/main.js', 'nope', 'x'), /not found/);
  await remoteWs.write(ws, 'dup.txt', 'aa aa\n');
  await assert.rejects(() => remoteWs.edit(ws, 'dup.txt', 'aa', 'bb'), /occurs 2 times/);

  const list = await remoteWs.listFiles(ws, '', { depth: 3 });
  const paths = list.entries.map((e) => e.path);
  assert.ok(paths.includes('src/main.js'));
  assert.ok(!paths.some((p) => p.startsWith('node_modules')), 'ignored dir pruned');

  const content = await remoteWs.search(ws, 'hello workspace');
  assert.deepEqual(content.matches.map((m) => m.path), ['README.md']);
  const byName = await remoteWs.search(ws, 'main', { mode: 'name' });
  assert.deepEqual(byName.matches.map((m) => m.path), ['src/main.js']);

  // escapes: lexical and symlink
  await assert.rejects(() => remoteWs.read(ws, '../secret.txt'), /escapes/);
  fs.writeFileSync(path.join(path.dirname(proj), 'secret.txt'), 'top secret\n');
  fs.symlinkSync(path.join(path.dirname(proj), 'secret.txt'), path.join(proj, 'escape.txt'));
  await assert.rejects(() => remoteWs.read(ws, 'escape.txt'), /escapes/);
  await assert.rejects(() => remoteWs.write(ws, 'escape.txt', 'pwned'), /escapes|symlink/);
  assert.equal(fs.readFileSync(path.join(path.dirname(proj), 'secret.txt'), 'utf8'), 'top secret\n');

  // binary refused
  fs.writeFileSync(path.join(proj, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02]));
  await assert.rejects(() => remoteWs.read(ws, 'bin.dat'), /binary/);
});

test('exec and job run with workspace cwd on remote', async (t) => {
  const { remoteWs, store, runner } = await setupProject(t);
  const ws = remoteWs.resolveBinding({}).ws;
  const exec = await remoteWs.exec(ws, 'pwd; ls src');
  assert.equal(exec.exitCode, 0);
  assert.match(exec.stdout, /project/);
  assert.match(exec.stdout, /main\.js/);
  assert.match(exec.remoteCwd, /project$/);

  const job = await remoteWs.jobStart(ws, 'echo building; sleep 0.2; echo done > build.out');
  assert.equal(job.workspace, 'demo');
  const record = store.requireHost('vps');
  const finished = await waitFor(async () => {
    const status = await runner.jobStatus(record, store.getJob(job.id));
    return status.status === 'finished' ? status : undefined;
  });
  assert.equal(finished.exitCode, 0);
  const out = await remoteWs.read(ws, 'build.out');
  assert.match(out.content, /done/);
});

test('browse lists remote dirs for the picker', async (t) => {
  const { remoteWs, store, remoteHome } = await setupProject(t);
  fs.mkdirSync(path.join(remoteHome, 'other'), { recursive: true });
  const result = await remoteWs.browse(store.requireHost('vps'), '~');
  assert.ok(result.dirs.includes('project'));
  assert.ok(result.dirs.includes('other'));
  assert.equal(result.parent, path.dirname(result.path));
  await assert.rejects(() => remoteWs.browse(store.requireHost('vps'), '~/nope'), /not a directory/);
});

test('remove deletes placeholder+record, remote files untouched', async (t) => {
  const { remoteWs, created, proj } = await setupProject(t);
  const removed = await remoteWs.remove('demo');
  assert.equal(removed.deleted, 'demo');
  assert.equal(fs.existsSync(created.registration.localDir), false);
  assert.equal(fs.existsSync(path.join(proj, 'README.md')), true);
  assert.deepEqual(remoteWs.list(), []);
});

test('routes: remote workspace CRUD + browse, same-origin guard', async (t) => {
  const sb = await setupProject(t);
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { warn() {} },
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  assert.ok(byPath['/dsh-ssh/remote-workspaces']);
  assert.ok(byPath['/dsh-ssh/remote-browse']);
  const call = async (route, method, body, headers = { host: 'localhost:3000' }) => {
    const req = { method, headers, body };
    let status; let payload;
    const res = {
      writeHead(code) { status = code; },
      setHeader() {},
      end(text) { payload = JSON.parse(text); },
    };
    await route.handler(req, res);
    return { status, payload };
  };
  const list = await call(byPath['/dsh-ssh/remote-workspaces'], 'GET');
  assert.equal(list.payload.remoteWorkspaces[0].name, 'demo');
  const browse = await call(byPath['/dsh-ssh/remote-browse'], 'POST', { host: 'vps', path: '~' });
  assert.ok(browse.payload.result.dirs.includes('project'));
  const cross = await call(byPath['/dsh-ssh/remote-workspaces'], 'POST',
    { action: 'remove', name: 'demo' }, { host: 'localhost:3000', origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  const removed = await call(byPath['/dsh-ssh/remote-workspaces'], 'POST', { action: 'remove', name: 'demo' });
  assert.equal(removed.payload.ok, true);
  assert.deepEqual(removed.payload.remoteWorkspaces, []);
});
