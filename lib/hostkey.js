// Host-key trust (TOFU with explicit confirmation).
//
// The plugin keeps its OWN known_hosts at $DSH_HOME/ssh/known_hosts
// (0600) — it never reads or writes the user's ~/.ssh/known_hosts.
// Default policy "prompt": a host's key must be fetched (ssh-keyscan),
// shown as a SHA256 fingerprint in Settings > SSH, and explicitly
// trusted by the user before any ssh/scp/sshfs connection runs with
// StrictHostKeyChecking=yes. A changed key fails closed with the old
// and new fingerprints named; re-trusting is an explicit Settings
// action (Reset host key). Policy "accept-new" restores the pre-0.3.4
// behaviour (first key auto-accepted, changes still rejected by ssh).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** known_hosts lookup key for a host record: `host` or `[host]:port`. */
export function hostKeyName(record) {
  const host = String(record?.host ?? '');
  const port = Number(record?.port) || 22;
  return port === 22 ? host : `[${host}]:${port}`;
}

/** OpenSSH-style SHA256 fingerprint of a base64 public-key blob. */
export function fingerprintOfBlob(blob) {
  const der = Buffer.from(String(blob ?? ''), 'base64');
  if (!der.length) return undefined;
  const digest = crypto.createHash('sha256').update(der).digest('base64').replace(/=+$/, '');
  return `SHA256:${digest}`;
}

/**
 * Parse known_hosts / ssh-keyscan output lines.
 * Returns [{ names: [..], keyType, blob, fingerprint, line }].
 * Hashed entries (|1|...) and markers (@cert-authority) are kept as
 * opaque lines by callers that rewrite the file; they never match a
 * plain host lookup here.
 */
export function parseKnownHosts(text) {
  const entries = [];
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const [names, keyType, blob] = parts;
    entries.push({
      names: names.split(','),
      keyType,
      blob,
      fingerprint: fingerprintOfBlob(blob),
      line,
      opaque: names.startsWith('|') || names.startsWith('@'),
    });
  }
  return entries;
}

const KEY_PREFERENCE = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'];

/** Preferred entry (ed25519 first) from a list, for display. */
export function primaryEntry(entries) {
  if (!entries?.length) return undefined;
  return [...entries].sort(
    (a, b) => KEY_PREFERENCE.indexOf(a.keyType) - KEY_PREFERENCE.indexOf(b.keyType),
  )[0];
}

export function readKnownHosts(file) {
  try {
    return parseKnownHosts(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/** Trusted entries for one host record ([] = not trusted yet). */
export function trustedEntries(file, record) {
  const key = hostKeyName(record);
  return readKnownHosts(file).filter((e) => !e.opaque && e.names.includes(key));
}

export function trustedFingerprint(file, record) {
  return primaryEntry(trustedEntries(file, record))?.fingerprint;
}

function writeKnownHosts(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

function rawLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Replace this host's entries with freshly scanned ones (explicit
 * user trust). Other hosts' lines — including hashed/opaque ones —
 * are preserved verbatim.
 */
export function trustScannedKeys(file, record, scannedEntries) {
  const key = hostKeyName(record);
  const kept = rawLines(file).filter((line) => {
    const [entry] = parseKnownHosts(line);
    return !entry || entry.opaque || !entry.names.includes(key);
  });
  const added = scannedEntries.map((e) => `${key} ${e.keyType} ${e.blob}`);
  writeKnownHosts(file, [...kept, ...added]);
  return primaryEntry(scannedEntries);
}

/** Remove this host's entries (Reset host key). Returns count removed. */
export function removeTrustedKeys(file, record) {
  const key = hostKeyName(record);
  const lines = rawLines(file);
  const kept = lines.filter((line) => {
    const [entry] = parseKnownHosts(line);
    return !entry || entry.opaque || !entry.names.includes(key);
  });
  writeKnownHosts(file, kept);
  return lines.length - kept.length;
}

/** Effective policy for a record: per-host override > config. */
export function hostKeyPolicyFor(record, config) {
  const perHost = record?.hostKeyPolicy
    ?? (record?.strictHostKeyChecking === 'accept-new' ? 'accept-new'
      : record?.strictHostKeyChecking === 'yes' ? 'prompt'
        : record?.strictHostKeyChecking === 'no' ? 'off' : undefined);
  return perHost ?? config?.hostKeyPolicy ?? 'prompt';
}

/** StrictHostKeyChecking value implementing the policy. */
export function strictValueFor(record, config) {
  const policy = hostKeyPolicyFor(record, config);
  return policy === 'accept-new' ? 'accept-new' : policy === 'off' ? 'no' : 'yes';
}
