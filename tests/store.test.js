import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeSandbox, addHost } from './helpers.js';

test('host CRUD + persistence + redaction', (t) => {
  const { store } = makeSandbox(t);
  const created = addHost(store);
  assert.equal(created.name, 'vps');
  assert.deepEqual(created.tags, ['build', 'gpu']);
  assert.equal(created.hasPassword, false);

  const listed = store.listHosts();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].host, 'example.com');
  assert.equal(listed[0].port, 2222);

  // persisted on disk with 0600
  const mode = fs.statSync(store.hostsFile).mode & 0o777;
  assert.equal(mode, 0o600);

  // update keeps identity, changes fields
  const updated = store.upsertHost({ name: 'vps', host: 'example.org', username: 'hung', auth: 'agent', enabled: false });
  assert.equal(updated.host, 'example.org');
  assert.equal(updated.enabled, false);
  assert.throws(() => store.requireHost('vps'), /disabled/);

  store.deleteHost('vps');
  assert.equal(store.listHosts().length, 0);
  assert.throws(() => store.requireHost('vps'), /unknown SSH host/);
});

test('secrets: password + pasted key stored, never exposed, keep-on-empty', (t) => {
  const { store } = makeSandbox(t);
  store.upsertHost({
    name: 'pw', host: 'h.example', username: 'u', auth: 'password', password: 's3cret-pw',
  });
  const view = store.listHosts()[0];
  assert.equal(view.hasPassword, true);
  assert.equal('password' in view, false);
  assert.equal(JSON.stringify(view).includes('s3cret-pw'), false);
  assert.equal(store.getHostRecord('pw').password, 's3cret-pw');

  // empty password on update keeps the stored one
  store.upsertHost({ name: 'pw', host: 'h.example', username: 'u', auth: 'password', password: '', notes: 'x' });
  assert.equal(store.getHostRecord('pw').password, 's3cret-pw');

  const keyMaterial = '-----BEGIN OPENSSH PRIVATE KEY-----\nfakefakefake\n-----END OPENSSH PRIVATE KEY-----';
  const keyHost = store.upsertHost({
    name: 'keyed', host: 'h2.example', username: 'u', auth: 'keyPaste', keyPaste: keyMaterial,
  });
  assert.equal(keyHost.hasPastedKey, true);
  assert.equal(JSON.stringify(keyHost).includes('fakefake'), false);
  const record = store.getHostRecord('keyed');
  assert.equal(fs.readFileSync(record.keyFile, 'utf8').includes('fakefake'), true);
  assert.equal(fs.statSync(record.keyFile).mode & 0o777, 0o600);

  store.deleteHost('keyed');
  assert.equal(fs.existsSync(record.keyFile), false);
});

test('validation rejects shell-ish and incomplete hosts', (t) => {
  const { store } = makeSandbox(t);
  assert.throws(() => store.upsertHost({ name: 'x/y', host: 'h', username: 'u' }), /name/);
  assert.throws(() => store.upsertHost({ name: 'x\ny', host: 'h', username: 'u' }), /name/);
  assert.throws(() => store.upsertHost({ name: 'x', host: 'h; rm -rf /', username: 'u' }), /host/);
  assert.throws(() => store.upsertHost({ name: 'x', host: 'h', username: '-oProxyCommand=evil' }), /username/);
  assert.throws(() => store.upsertHost({ name: 'x', host: 'h', username: 'u', port: 99999 }), /port/);
  assert.throws(() => store.upsertHost({ name: 'x', host: 'h', username: 'u', auth: 'keyPath' }), /keyPath/);
  assert.throws(() => store.upsertHost({ name: 'x', host: 'h', username: 'u', auth: 'password' }), /password/);
});
