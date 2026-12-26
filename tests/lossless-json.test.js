import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, waitFor } from './helpers.js';
import { apply } from '../lib/index.js';
import { toLosslessJson } from '../lib/json.js';

// The dsh host rejects tool outputs that are not lossless JSON
// ("value is not lossless JSON"): undefined values, NaN/Infinity,
// BigInt, Date, functions, cycles. Regression for the ssh_hosts {}
// failure on a never-tested host (remoteDir/hostKeyFingerprint/
// jumpChain were literally undefined).
function assertLossless(value, label) {
  const walk = (v, at) => {
    assert.notEqual(v, undefined, `${label}: undefined at ${at}`);
    if (typeof v === 'number') assert.ok(Number.isFinite(v), `${label}: non-finite at ${at}`);
    assert.ok(!['bigint', 'function', 'symbol'].includes(typeof v), `${label}: ${typeof v} at ${at}`);
    assert.ok(!(v instanceof Date), `${label}: Date at ${at}`);
    if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) walk(child, `${at}.${k}`);
    }
  };
  walk(value, label);
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value, `${label}: JSON round-trip`);
}

test('toLosslessJson strips/coerces every non-JSON value', () => {
  const cycle = { name: 'x' };
  cycle.self = cycle;
  const out = toLosslessJson({
    undef: undefined, nan: NaN, inf: Infinity, negInf: -Infinity, negZero: -0,
    big: 10n, huge: 9007199254740993n, when: new Date('2026-12-26T00:00:00Z'),
    badDate: new Date(NaN), fn: () => 1, sym: Symbol('s'),
    arr: [undefined, NaN, 1n, () => 2], cycle,
    shared: { a: 1 }, map: new Map([['k', undefined]]), set: new Set([1, undefined]),
    nested: { keep: 'yes', drop: undefined },
  });
  assertLossless(out, 'sanitized');
  assert.deepEqual(Object.keys(out).sort(), [
    'arr', 'badDate', 'big', 'cycle', 'huge', 'inf', 'map', 'nan', 'negInf',
    'negZero', 'nested', 'set', 'shared', 'when',
  ]);
  assert.equal(out.big, 10);
  assert.equal(out.huge, '9007199254740993');
  assert.equal(out.when, '2026-12-26T00:00:00.000Z');
  assert.equal(out.cycle.self, null);
  assert.deepEqual(out.arr, [null, null, 1, null]);
  assert.equal(toLosslessJson(undefined), null);
});

function mockCtx() {
  const tools = new Map();
  const commands = new Map();
  const ctx = {
    logger: { info() {}, warn() {} },
    tools: { register: (tool) => tools.set(tool.name, tool) },
    commands: { register: (cmd) => commands.set(cmd.name, cmd) },
    get: () => undefined,
    inject: () => {},
    effect: (fn) => fn(),
  };
  return { ctx, tools, commands };
}

test('every tool output is lossless JSON with edge-case records', async (t) => {
  const sb = makeSandbox(t);
  const savedEnv = { ...process.env };
  Object.assign(process.env, sb.env);
  t.after(() => { process.env = savedEnv; });

  const { ctx, tools, commands } = mockCtx();
  const rt = apply(ctx, {
    sshBinary: sb.config.sshBinary, scpBinary: sb.config.scpBinary,
    sshKeyscanBinary: sb.config.sshKeyscanBinary,
    sshfsBinary: sb.sshfsStub, fusermountBinary: sb.fusermountStub,
    procMountsFile: sb.procMountsFile,
    connectionReuse: false, hostKeyPolicy: 'accept-new',
  });
  rt.runner.env = sb.env;
  rt.tunnels.env = sb.env;
  rt.mount.env = sb.env;
  rt.remoteWs.env = sb.env;

  const run = async (name, args = {}, execCtx) => {
    const out = await tools.get(name).execute(args, execCtx);
    assertLossless(out, name);
    return out;
  };

  // Legacy/untested records written raw: no remoteDir/notes/tags,
  // never tested (no lastTestAt/lastLatencyMs/lastHealth), untrusted
  // (no fingerprint), direct (no jump) + one behind a jump host.
  fs.mkdirSync(path.dirname(rt.store.hostsFile), { recursive: true });
  fs.writeFileSync(rt.store.hostsFile, JSON.stringify({
    hosts: [
      { name: 'raw-untested', host: '192.0.2.10', username: 'hung', auth: 'agent' },
      { name: 'bastion', host: '192.0.2.1', username: 'hung', auth: 'agent', enabled: true },
      { name: 'inner', host: '10.0.0.5', username: 'hung', auth: 'agent', enabled: true },
    ],
  }));
  const bastion = rt.store.getHostRecord('bastion');
  rt.store.upsertHost({
    name: 'inner', host: '10.0.0.5', username: 'hung', auth: 'agent', jumpHostId: bastion.id,
  });

  // The reported failure: ssh_hosts with {}
  const hosts = await run('ssh_hosts', {});
  const raw = hosts.hosts.find((h) => h.name === 'raw-untested');
  assert.ok(raw, 'raw host listed');
  assert.equal('remoteDir' in raw, false);
  assert.equal('hostKeyFingerprint' in raw, false);
  assert.equal('jumpChain' in raw, false);
  const inner = hosts.hosts.find((h) => h.name === 'inner');
  assert.deepEqual(inner.jumpChain, ['bastion', 'inner']);

  addHost(rt.store, { remoteWorkspacePath: '~/project' });
  fs.mkdirSync(path.join(sb.remoteHome, 'project'), { recursive: true });
  fs.writeFileSync(path.join(sb.remoteHome, 'project', 'a.txt'), 'hello lossless\n');

  await run('ssh_exec', { host: 'vps', command: 'echo ok' });
  const job = await run('ssh_job_start', { host: 'vps', command: 'echo job-done' });
  await waitFor(async () => (await run('ssh_job_status', { jobId: job.id })).state === 'finished');
  await run('ssh_job_logs', { jobId: job.id });
  await run('ssh_job_list', {});
  await run('ssh_job_kill', { jobId: job.id });

  const localFile = path.join(sb.root, 'up.txt');
  fs.writeFileSync(localFile, 'payload');
  await run('ssh_upload', { host: 'vps', localPath: localFile, remotePath: '~/up.txt' });
  await run('ssh_download', { host: 'vps', remotePath: '~/up.txt', localPath: path.join(sb.root, 'down.txt') });

  await run('ssh_workspace_status', {}); // includes unconfigured hosts
  await run('ssh_workspace_status', { host: 'raw-untested' });
  await run('ssh_workspace_mount', { host: 'vps' });
  await run('ssh_workspace_unmount', { host: 'vps' });

  const unbound = await run('ssh_workspaces', {}); // no workspace yet
  assert.equal('defaultWorkspace' in unbound, false);
  const created = await commands.get('ssh').handler({ rawInput: 'ws create demo vps ~/project' });
  assert.equal(created.kind, 'success', created.text);
  await run('ssh_workspaces', {});
  await run('ssh_ws_read', { path: 'a.txt' });
  await run('ssh_ws_write', { path: 'b.txt', content: 'written\n' });
  await run('ssh_ws_edit', { path: 'b.txt', oldText: 'written', newText: 'edited' });
  await run('ssh_ws_list', {});
  await run('ssh_ws_search', { query: 'lossless' });
  await run('ssh_ws_exec', { command: 'echo ws-ok' });
  const wsJob = await run('ssh_ws_job_start', { command: 'echo ws-job' });
  await waitFor(async () => (await run('ssh_job_status', { jobId: wsJob.id })).state === 'finished');

  await run('ssh_tunnels', {}); // empty
  const tunnel = await run('ssh_tunnel_create', {
    name: 'never-started', host: 'vps', type: 'local', listenPort: 0,
    targetHost: '127.0.0.1', targetPort: 8080,
  });
  await run('ssh_tunnels', {}); // defined, never started (no pid/lastError)
  const started = await run('ssh_tunnel_start', { tunnel: tunnel.id });
  assert.equal(started.running, true);
  await run('ssh_tunnels', {});
  await run('ssh_tunnel_stop', { tunnel: tunnel.id });
  await run('ssh_tunnels', {}); // stopped
});
