import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, addHost, HOSTKEY_BLOB_V1, HOSTKEY_BLOB_V2 } from './helpers.js';
import { fingerprintOfBlob } from '../lib/hostkey.js';
import { createSshRoutes } from '../lib/routes.js';

const FREE_NAME = 'US 6-8 (107.175.127.199)';

function routeCaller(sb) {
  const routes = createSshRoutes({
    store: sb.store, runner: sb.runner, mount: sb.mount, remoteWs: sb.remoteWs,
    logger: { info() {}, warn() {} },
  });
  const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
  return async (routePath, method, body) => {
    let status; let payload;
    await byPath[routePath].handler(
      { method, headers: { host: 'localhost:3000' }, body },
      { writeHead: (s) => { status = s; }, end: (text) => { payload = JSON.parse(text); } },
    );
    return { status, payload };
  };
}

test('free-form host name works everywhere; id is path-safe', async (t) => {
  const sb = makeSandbox(t);
  const created = sb.store.upsertHost({
    name: FREE_NAME, host: '107.175.127.199', port: 22, username: 'hung', auth: 'agent',
    remoteDir: '~/project',
  });
  assert.equal(created.name, FREE_NAME);
  assert.match(created.id, /^us-6-8-107-175-127-199-[0-9a-f]{6}$/);
  assert.ok(!/[ ()]/.test(created.id), 'id has no spaces/parens');

  // Resolve by display name and by id.
  assert.equal(sb.store.requireHost(FREE_NAME).id, created.id);
  assert.equal(sb.store.requireHost(created.id).name, FREE_NAME);

  fs.mkdirSync(path.join(sb.remoteHome, 'project'), { recursive: true });
  // Exec + job by display name.
  const exec = await sb.runner.exec(sb.store.requireHost(FREE_NAME), 'echo free-name-ok');
  assert.match(exec.stdout, /free-name-ok/);
  assert.equal(exec.host, FREE_NAME);
  const job = await sb.runner.jobStart(sb.store.requireHost(created.id), 'true', { label: 'x' });
  assert.equal(job.host, FREE_NAME);
  assert.equal(job.hostId, created.id);
  assert.equal(sb.store.listJobs(created.id).length, 1);
  assert.equal(sb.store.listJobs(FREE_NAME).length, 1);

  // Remote workspace bound by display name, then by id via picker.
  const ws = await sb.remoteWs.create({ name: 'demo ws', host: FREE_NAME, remotePath: '~/project' });
  assert.equal(ws.host, FREE_NAME);
  assert.equal(ws.hostId, created.id);
  assert.ok(!/[ ()]/.test(ws.localDir), 'placeholder path has no spaces/parens');

  const call = routeCaller(sb);
  const picker = await call('/dsh-ssh/picker', 'GET');
  assert.equal(picker.payload.hosts[0].name, FREE_NAME);
  assert.equal(picker.payload.hosts[0].id, created.id);
  const made = await call('/dsh-ssh/picker/create', 'POST', {
    name: 'picker ws', host: created.id, remotePath: '~/project',
  });
  assert.equal(made.status, 200);
  assert.equal(made.payload.result.host, FREE_NAME);

  // Mountpoint derives from id, never from the display name.
  const mp = sb.mount.resolveMountpoint(sb.store.requireHost(FREE_NAME));
  assert.equal(mp, path.join(sb.store.mountsDir, created.id));

  // Duplicate display names are rejected (case-insensitive).
  assert.throws(
    () => sb.store.upsertHost({ name: FREE_NAME.toLowerCase(), host: 'example.org', username: 'u' }),
    /already exists/,
  );

  // Rename keeps the id; workspace/job bindings keep resolving.
  const renamed = sb.store.upsertHost({ id: created.id, name: 'US West (backup)' });
  assert.equal(renamed.id, created.id);
  assert.equal(sb.store.requireHost(created.id).name, 'US West (backup)');
  assert.equal(sb.remoteWs.list().find((w) => w.name === 'demo ws').host, 'US West (backup)');
  const read = await sb.remoteWs.exec(sb.store.getWorkspace('demo ws'), 'pwd');
  assert.equal(read.exitCode, 0);
});

test('legacy records migrate: deterministic id, legacy mount dir, name refs', async (t) => {
  const sb = makeSandbox(t);
  sb.store.ensureDirs();
  // Pre-0.3.4 hosts.json: no id, separate defaultCwd/remoteWorkspacePath.
  fs.writeFileSync(sb.store.hostsFile, JSON.stringify({
    hosts: [{
      name: 'vps', host: 'example.com', port: 2222, username: 'hung', auth: 'agent',
      defaultCwd: '~/work', remoteWorkspacePath: '~/project', tags: ['gpu'],
      mountpoint: '', autoMount: false, readOnly: false, notes: '', enabled: true,
    }],
  }));
  const legacyMount = path.join(sb.store.mountsDir, 'vps');
  fs.mkdirSync(legacyMount, { recursive: true });

  const record = sb.store.requireHost('vps');
  assert.match(record.id, /^vps-[0-9a-f]{6}$/);
  assert.equal(sb.store.requireHost(record.id).name, 'vps');
  assert.equal(record.remoteDir, '~/project', 'remoteDir derives from legacy workspace path');
  assert.equal(sb.mount.resolveMountpoint(record), legacyMount, 'existing mount dir keeps working');

  // Legacy workspace record referencing the host by name only.
  fs.mkdirSync(path.join(sb.remoteHome, 'project'), { recursive: true });
  fs.writeFileSync(sb.store.workspacesFile, JSON.stringify({
    workspaces: [{
      id: 'ws-legacy', name: 'legacy', host: 'vps', remotePath: '~/project',
      localDir: '', workspaceId: '', createdAt: '', updatedAt: '',
    }],
    activeId: 'ws-legacy',
  }));
  const ws = sb.store.getWorkspace('legacy');
  const exec = await sb.remoteWs.exec(ws, 'echo legacy-ok');
  assert.match(exec.stdout, /legacy-ok/);
});

test('one Remote directory; pruned fields preserved, not required', (t) => {
  const sb = makeSandbox(t);
  const created = addHost(sb.store, {
    remoteDir: '~/project', tags: 'gpu', mountpoint: '/tmp/custom-mount',
  });
  assert.equal(created.remoteDir, '~/project');
  assert.equal(created.defaultCwd, '~/project', 'mirrored for legacy readers');
  assert.equal(created.remoteWorkspacePath, '~/project');

  // Form-style update: no tags/mountpoint/enabled keys at all.
  const updated = sb.store.upsertHost({
    id: created.id, name: 'vps', host: 'example.com', port: 2222,
    username: 'hung', auth: 'agent', remoteDir: '~/other', notes: 'n',
  });
  assert.equal(updated.remoteDir, '~/other');
  assert.deepEqual(updated.tags, ['gpu'], 'tags preserved though form dropped them');
  assert.equal(updated.mountpoint, '/tmp/custom-mount', 'mountpoint preserved');
  assert.equal(updated.enabled, true, 'enabled preserved (list-row toggle owns it)');

  // Clearing Remote directory clears both legacy mirrors.
  const cleared = sb.store.upsertHost({ id: created.id, name: 'vps', remoteDir: '' });
  assert.equal(cleared.remoteDir, '');
  assert.equal(cleared.defaultCwd, '');
  assert.equal(cleared.remoteWorkspacePath, '');

  // Client form no longer renders the pruned fields.
  const client = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(!client.includes('Tags, comma separated'));
  assert.ok(!client.includes('Local mountpoint'));
  assert.ok(!client.includes("t('defaultCwd')"));
  assert.ok(!client.includes("t('remoteWorkspacePath')"));
  assert.ok(client.includes("t('remoteDir')"));
  assert.ok(client.includes("t('sshfsAdvanced')"), 'SSHFS options in advanced disclosure');
});

test('host key fingerprint: confirm on first connect, changed key blocked, reset', async (t) => {
  const sb = makeSandbox(t, { hostKeyPolicy: 'prompt' });
  addHost(sb.store);
  const record = sb.store.requireHost('vps');
  const fp1 = fingerprintOfBlob(HOSTKEY_BLOB_V1);
  const fp2 = fingerprintOfBlob(HOSTKEY_BLOB_V2);
  assert.match(fp1, /^SHA256:/);

  // Agent path blocked before trust, with actionable message.
  await assert.rejects(
    () => sb.runner.exec(record, 'true'),
    /not trusted yet.*Settings > SSH.*fingerprint/s,
  );
  assert.equal(sb.store.listHosts()[0].hostKeyTrusted, false);

  // Test connection reports the fingerprint instead of connecting.
  const probe = await sb.runner.testConnection(record);
  assert.equal(probe.ok, false);
  assert.equal(probe.needsTrust, true);
  assert.equal(probe.fingerprint, fp1);
  assert.equal(probe.keyType, 'ssh-ed25519');

  // Trust via route (what the Settings confirm dialog calls).
  const call = routeCaller(sb);
  const checked = await call('/dsh-ssh/hosts/hostkey', 'POST', { id: record.id, action: 'check' });
  assert.equal(checked.payload.result.state, 'untrusted');
  assert.equal(checked.payload.result.currentFingerprint, fp1);
  const trusted = await call('/dsh-ssh/hosts/hostkey', 'POST', { id: record.id, action: 'trust' });
  assert.equal(trusted.payload.result.fingerprint, fp1);
  assert.equal(trusted.payload.hosts[0].hostKeyTrusted, true);
  assert.equal(trusted.payload.hosts[0].hostKeyFingerprint, fp1);
  assert.equal(fs.statSync(sb.store.knownHostsFile).mode & 0o777, 0o600);

  const ok = await sb.runner.testConnection(sb.store.requireHost('vps'));
  assert.equal(ok.ok, true);
  assert.equal(ok.fingerprint, fp1);

  // Server rekeys: test + exec both fail closed naming old/new.
  fs.writeFileSync(sb.hostkeyBlobFile, HOSTKEY_BLOB_V2);
  const changed = await sb.runner.testConnection(sb.store.requireHost('vps'));
  assert.equal(changed.ok, false);
  assert.equal(changed.needsReset, true);
  assert.equal(changed.trustedFingerprint, fp1);
  assert.equal(changed.fingerprint, fp2);
  const blocked = await sb.runner.exec(sb.store.requireHost('vps'), 'true');
  assert.equal(blocked.exitCode, 255);
  assert.match(blocked.stderr, /host key verification failed/);
  assert.ok(blocked.stderr.includes(fp1) && blocked.stderr.includes(fp2));
  assert.match(blocked.stderr, /Reset host key/);

  // Reset forgets the pin; connections block again until re-trust.
  const reset = await call('/dsh-ssh/hosts/hostkey', 'POST', { id: record.id, action: 'reset' });
  assert.equal(reset.payload.result.state, 'untrusted');
  assert.equal(reset.payload.hosts[0].hostKeyTrusted, false);
  await assert.rejects(() => sb.runner.exec(sb.store.requireHost('vps'), 'true'), /not trusted yet/);

  const retrusted = await sb.runner.trustHostKey(sb.store.requireHost('vps'));
  assert.equal(retrusted.fingerprint, fp2);
  const after = await sb.runner.exec(sb.store.requireHost('vps'), 'echo rekeyed-ok');
  assert.match(after.stdout, /rekeyed-ok/);
});

test('accept-new policy keeps pre-0.3.4 auto-pin behaviour', async (t) => {
  const sb = makeSandbox(t); // helpers default: accept-new
  addHost(sb.store);
  const result = await sb.runner.exec(sb.store.requireHost('vps'), 'echo auto-pin');
  assert.match(result.stdout, /auto-pin/);
  const known = fs.readFileSync(sb.store.knownHostsFile, 'utf8');
  assert.ok(known.includes(HOSTKEY_BLOB_V1), 'first key pinned by ssh accept-new');
  assert.equal(sb.store.listHosts()[0].hostKeyTrusted, true);
  assert.equal(sb.store.listHosts()[0].hostKeyFingerprint, fingerprintOfBlob(HOSTKEY_BLOB_V1));
});
