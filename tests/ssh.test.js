import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, waitFor } from './helpers.js';

test('exec success / failure / cwd / argv shape', async (t) => {
  const { store, runner, logFile, remoteHome } = makeSandbox(t);
  addHost(store);
  const record = store.requireHost('vps');

  const ok = await runner.exec(record, 'echo hello-remote');
  assert.equal(ok.exitCode, 0);
  assert.match(ok.stdout, /hello-remote/);

  const bad = await runner.exec(record, 'echo oops >&2; exit 3');
  assert.equal(bad.exitCode, 3);
  assert.match(bad.stderr, /oops/);

  fs.mkdirSync(path.join(remoteHome, 'work'), { recursive: true });
  const cwd = await runner.exec(record, 'pwd', { cwd: '~/work'.replace('~', remoteHome) });
  assert.match(cwd.stdout, /work/);

  const argv = fs.readFileSync(logFile, 'utf8');
  assert.match(argv, /-p 2222/);
  assert.match(argv, /BatchMode=yes/);
  assert.match(argv, /StrictHostKeyChecking=accept-new/);
  assert.match(argv, /hung@example\.com/);
});

test('exec timeout + output truncation', async (t) => {
  const { store, runner, config } = makeSandbox(t);
  addHost(store);
  const record = store.requireHost('vps');

  const slow = await runner.exec(record, 'sleep 5', { timeoutSeconds: 1 });
  assert.equal(slow.timedOut, true);
  assert.equal(slow.exitCode, null);

  config.maxOutputBytes = 2048;
  const big = await runner.exec(record, 'head -c 20000 /dev/zero | tr "\\0" "x"');
  assert.equal(big.truncated, true);
  assert.match(big.stdout, /truncated \d+ of 20000 bytes/);
  assert.ok(Buffer.byteLength(big.stdout) < 4096);
});

test('test connection', async (t) => {
  const { store, runner } = makeSandbox(t);
  addHost(store);
  const result = await runner.testConnection(store.requireHost('vps'));
  assert.equal(result.ok, true);
  assert.match(result.detail, /dsh-ssh-ok/);
});

test('job lifecycle: start detached, logs, status finished, kill', async (t) => {
  const { store, runner } = makeSandbox(t);
  addHost(store);
  const record = store.requireHost('vps');

  const job = await runner.jobStart(record, 'echo job-line-1; sleep 0.3; echo job-line-2', { label: 'demo' });
  assert.match(job.id, /^job-/);
  assert.ok(job.pid > 0);
  assert.equal(store.getJob(job.id).status, 'running');

  const finished = await waitFor(async () => {
    const status = await runner.jobStatus(record, store.getJob(job.id));
    return status.status === 'finished' ? status : undefined;
  });
  assert.equal(finished.exitCode, 0);

  const logs = await runner.jobLogs(record, store.getJob(job.id), 10);
  assert.match(logs.log, /job-line-1/);
  assert.match(logs.log, /job-line-2/);

  // long job + kill (whole process group, marker-verified)
  const long = await runner.jobStart(record, 'echo started; sleep 60', { label: 'long' });
  const running = await runner.jobStatus(record, store.getJob(long.id));
  assert.equal(running.status, 'running');
  const killed = await runner.jobKill(record, store.getJob(long.id));
  assert.equal(killed.state, 'killed');
  const after = await waitFor(async () => {
    const status = await runner.jobStatus(record, store.getJob(long.id));
    return status.status !== 'running' ? status : undefined;
  });
  assert.ok(['finished', 'dead'].includes(after.status));
});

test('upload / download round-trip + guards', async (t) => {
  const { store, runner, root, remoteHome } = makeSandbox(t);
  addHost(store);
  const record = store.requireHost('vps');

  const local = path.join(root, 'payload.txt');
  fs.writeFileSync(local, 'offload-me\n');
  const up = await runner.upload(record, local, '~/inbox/payload.txt');
  assert.equal(up.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(remoteHome, 'inbox/payload.txt'), 'utf8'), 'offload-me\n');

  const back = path.join(root, 'back.txt');
  const down = await runner.download(record, '~/inbox/payload.txt', back);
  assert.equal(down.exitCode, 0);
  assert.equal(fs.readFileSync(back, 'utf8'), 'offload-me\n');

  await assert.rejects(() => runner.upload(record, path.join(root, 'nope.txt'), '~/x'), /not found/);
  await assert.rejects(() => runner.download(record, '~/x', path.join(root, 'no-dir', 'y.txt')), /parent/);
});

test('missing ssh binary gives a clear error', async (t) => {
  const { store, runner } = makeSandbox(t);
  addHost(store);
  runner.sshBinary = '/nonexistent/ssh-xyz';
  await assert.rejects(
    () => runner.exec(store.requireHost('vps'), 'true'),
    /not found on the dsh host/,
  );
});
