import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSandbox, addHost, sleep } from './helpers.js';
import { CloneManager, parseCloneUrl, redactCloneUrl } from '../lib/clone.js';

test('audit1: remote mkdir folder name cannot inject shell commands', async (t) => {
  const sb = makeSandbox(t);
  const record = addHost(sb.store, {});
  const evil = 'x$(id>pwned)z';
  const made = await sb.remoteWs.mkdir(record, '~', evil);
  assert.equal(fs.existsSync(path.join(sb.remoteHome, 'pwned')), false, 'id must not run');
  assert.equal(fs.statSync(path.join(sb.remoteHome, evil)).isDirectory(), true);
  assert.ok(made.path.endsWith(`/${evil}`), made.path);
  const evil2 = 'y`id>pwned2`$HOME';
  await sb.remoteWs.mkdir(record, '~', evil2);
  assert.equal(fs.existsSync(path.join(sb.remoteHome, 'pwned2')), false);
  assert.equal(fs.statSync(path.join(sb.remoteHome, evil2)).isDirectory(), true);
});

test('audit2: credential strip covers every scheme and sensitive query params', () => {
  const cases = [
    ['ssh://git:s3cret-ssh@host.xz/owner/repo.git', 's3cret-ssh', 'ssh://git@host.xz/owner/repo.git'],
    ['git://user:pw-git@host.xz/repo.git', 'pw-git', 'git://user@host.xz/repo.git'],
    ['https://github.com/owner/repo.git?access_token=tok-q1', 'tok-q1', 'https://github.com/owner/repo.git'],
    ['https://github.com/owner/repo.git?token=tok-q2&x=1', 'tok-q2', null],
    ['https://u:tok-h@github.com/owner/repo.git?password=tok-q3', 'tok-h', 'https://github.com/owner/repo.git'],
  ];
  for (const [input, secret, expected] of cases) {
    const parsed = parseCloneUrl(input);
    assert.equal(parsed.hadCredentials, true, input);
    assert.equal(parsed.url.includes(secret), false, parsed.url);
    assert.equal(parsed.name, 'repo');
    if (expected) assert.equal(parsed.url, expected);
  }
  // Plain ssh user is not a credential and must survive.
  const plain = parseCloneUrl('ssh://git@host.xz/owner/repo.git');
  assert.equal(plain.hadCredentials, false);
  assert.equal(plain.url, 'ssh://git@host.xz/owner/repo.git');
  assert.equal(redactCloneUrl('fatal ssh://git:s3cret@h/x?access_token=tok-zzz').includes('s3cret'), false);
  assert.equal(redactCloneUrl('fatal ssh://git:s3cret@h/x?access_token=tok-zzz').includes('tok-zzz'), false);
});

test('audit2: secrets never reach remote job command for ssh:// clone', async (t) => {
  const sb = makeSandbox(t);
  const record = addHost(sb.store, {});
  const manager = new CloneManager({ runner: sb.runner });
  const job = await manager.start({
    kind: 'remote', hostRecord: record, parentPath: '~',
    url: 'ssh://git:s3cret-remote@127.0.0.1:9/owner/nope.git', name: 'nope2',
  });
  assert.equal(job.hadCredentials, true);
  assert.equal(JSON.stringify(job).includes('s3cret-remote'), false);
  assert.equal(JSON.stringify(sb.store.listJobs()).includes('s3cret-remote'), false);
  const deadline = Date.now() + 20000;
  let status = job;
  while (status.status === 'running' && Date.now() < deadline) {
    await sleep(200);
    status = await manager.status(job.id);
  }
  assert.equal(status.status, 'failed');
  assert.equal(JSON.stringify(status).includes('s3cret-remote'), false);
});

test('audit3: concurrent remote clone status is one in-flight probe', async () => {
  let statusCalls = 0; let logCalls = 0;
  const runner = {
    async jobStart() { return { id: 'job-1' }; },
    async execScript() { return { exitCode: 0, stdout: 'DSHSSH parent=/home/x\n', stderr: '' }; },
    async jobStatus() { statusCalls++; await sleep(250); return { status: 'finished', exitCode: 0 }; },
    async jobLogs() { logCalls++; await sleep(250); return { log: 'done' }; },
    async jobKill() {},
  };
  const manager = new CloneManager({ runner });
  const job = await manager.start({
    kind: 'remote', hostRecord: { name: 'vps', id: 'vps-1' }, parentPath: '~',
    url: 'https://example.com/owner/repo.git',
  });
  const results = await Promise.all([
    manager.status(job.id), manager.status(job.id), manager.status(job.id),
  ]);
  assert.equal(statusCalls, 1);
  assert.equal(logCalls, 1);
  assert.ok(results.every((r) => r.status === 'done'));
});

test('audit3: client poll guard blocks overlap and finish fires once', () => {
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
  const guard = mod.__test.createClonePollGuard();
  assert.equal(guard.tryAcquire(), true);
  assert.equal(guard.tryAcquire(), false, 'second poll while in flight is dropped');
  guard.release();
  assert.equal(guard.tryAcquire(), true);
  guard.release();
  assert.equal(guard.latchFinish('clone-1'), true);
  assert.equal(guard.latchFinish('clone-1'), false, 'finishClone once per job');
  assert.equal(guard.latchFinish('clone-2'), true);
  // UI credential warning mirrors server detection.
  assert.equal(mod.__test.cloneUrlHasCredentials('ssh://git:s3cret@h/x.git'), true);
  assert.equal(mod.__test.cloneUrlHasCredentials('git://user:pw@h/x.git'), true);
  assert.equal(mod.__test.cloneUrlHasCredentials('https://github.com/x/y.git?access_token=t'), true);
  assert.equal(mod.__test.cloneUrlHasCredentials('ssh://git@h/x.git'), false);
  assert.equal(mod.__test.cloneUrlHasCredentials('git@github.com:x/y.git'), false);
});

test('audit4: cancelled local clone can clean partial and retry same name', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-clone-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fakeGit = path.join(root, 'fake-git');
  // First run: create partial target then hang. Later runs: succeed.
  fs.writeFileSync(fakeGit, [
    '#!/bin/sh',
    'for last; do :; done',
    'if [ -f "$FAKE_GIT_OK" ]; then mkdir -p "$last/.git"; echo ok > "$last/file.txt"; exit 0; fi',
    'mkdir -p "$last/.git"; echo partial > "$last/partial.txt"; sleep 30',
  ].join('\n'), { mode: 0o755 });
  const okFlag = path.join(root, 'ok-flag');
  process.env.FAKE_GIT_OK = okFlag;
  t.after(() => { delete process.env.FAKE_GIT_OK; });
  const manager = new CloneManager({ gitBin: fakeGit });
  const job = await manager.start({
    kind: 'local', parentPath: root, url: 'https://example.com/slow.git',
  });
  await sleep(300);
  await manager.cancel(job.id);
  await assert.rejects(
    () => manager.start({ kind: 'local', parentPath: root, url: 'https://example.com/slow.git' }),
    /already exists/,
  );
  const cleaned = await manager.cleanup(job.id);
  assert.equal(cleaned.cleaned, true);
  assert.equal(fs.existsSync(path.join(root, 'slow')), false);
  fs.writeFileSync(okFlag, '1');
  const retry = await manager.start({
    kind: 'local', parentPath: root, url: 'https://example.com/slow.git',
  });
  const deadline = Date.now() + 10000;
  let status = retry;
  while (status.status === 'running' && Date.now() < deadline) {
    await sleep(100);
    status = await manager.status(retry.id);
  }
  assert.equal(status.status, 'done');
  assert.equal(fs.readFileSync(path.join(root, 'slow', 'file.txt'), 'utf8'), 'ok\n');
});

test('audit4: cleanup refuses pre-existing / non-clone content, remote too', async (t) => {
  const sb = makeSandbox(t);
  const record = addHost(sb.store, {});
  const manager = new CloneManager({ runner: sb.runner });
  // Remote: partial clone dir with .git cleans; dir with user files, no .git, refuses.
  const job = await manager.start({
    kind: 'remote', hostRecord: record, parentPath: '~',
    url: 'https://127.0.0.1:9/owner/partial.git', name: 'partial',
  });
  const deadline = Date.now() + 20000;
  let status = job;
  while (status.status === 'running' && Date.now() < deadline) {
    await sleep(200);
    status = await manager.status(job.id);
  }
  assert.equal(status.status, 'failed');
  const target = path.join(sb.remoteHome, 'partial');
  if (!fs.existsSync(target)) fs.mkdirSync(path.join(target, '.git'), { recursive: true });
  const cleaned = await manager.cleanup(job.id);
  assert.equal(cleaned.cleaned, true);
  assert.equal(fs.existsSync(target), false);
  // Now simulate user content appearing where a failed clone was: no .git.
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'mine.txt'), 'keep\n');
  await assert.rejects(() => manager.cleanup(job.id), /refusing|not.*partial|no \.git/i);
  assert.equal(fs.readFileSync(path.join(target, 'mine.txt'), 'utf8'), 'keep\n');
});

test('audit4: missing git keeps the clear ENOENT message', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ssh-nogit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = new CloneManager({ gitBin: path.join(root, 'no-such-git') });
  const job = await manager.start({
    kind: 'local', parentPath: root, url: 'https://example.com/repo.git',
  });
  const deadline = Date.now() + 10000;
  let status = job;
  while (status.status === 'running' && Date.now() < deadline) {
    await sleep(100);
    status = await manager.status(job.id);
  }
  assert.equal(status.status, 'failed');
  assert.match(status.error, /could not run git/);
  assert.match(status.error, /is git installed/);
  assert.equal(status.error.includes('exit -2'), false);
});
