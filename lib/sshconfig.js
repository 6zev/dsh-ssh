// Parse ~/.ssh/config Host entries for import (0.4.0). Read-only and
// conservative: only Host/HostName/Port/User/IdentityFile are read,
// wildcard/negated patterns are skipped, Include/Match blocks are not
// followed, and no secret material is ever read — IdentityFile is a
// path, exactly what key-path auth stores.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function defaultSshConfigPath(env = process.env) {
  return path.join(env.HOME || os.homedir(), '.ssh', 'config');
}

/**
 * Parse ssh_config text into importable entries:
 * [{ name, aliases, host, port, username, identityFile, proxyJump }]
 * First value wins per keyword (OpenSSH semantics for these options).
 */
export function parseSshConfig(text) {
  const entries = [];
  let current = null;
  const flush = () => { if (current) entries.push(current); current = null; };
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const match = /^([A-Za-z]+)[\s=]+(.+)$/.exec(line);
    if (!match) continue;
    const keyword = match[1].toLowerCase();
    const value = match[2].trim();
    if (keyword === 'host') {
      flush();
      const patterns = value.split(/\s+/).filter(Boolean);
      const usable = patterns.filter((p) => !/[*?!]/.test(p));
      if (!usable.length) continue; // wildcard-only block: defaults, not a host
      current = {
        name: usable[0],
        aliases: usable.slice(1),
        host: usable[0],
        port: 22,
        username: '',
        identityFile: '',
        proxyJump: '',
      };
      continue;
    }
    if (keyword === 'match') { flush(); continue; }
    if (!current) continue;
    if (keyword === 'hostname' && current.host === current.name) current.host = value.split(/\s+/)[0];
    else if (keyword === 'port' && current.port === 22) {
      const port = Number(value);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) current.port = port;
    } else if (keyword === 'user' && !current.username) current.username = value.split(/\s+/)[0];
    else if (keyword === 'identityfile' && !current.identityFile) {
      current.identityFile = value.replace(/^"|"$/g, '');
    } else if (keyword === 'proxyjump' && !current.proxyJump) current.proxyJump = value;
  }
  flush();
  return entries;
}

/** Read + parse the config file; missing file is an empty list, not an error. */
export function scanSshConfig(configPath, env = process.env) {
  const file = configPath || defaultSshConfigPath(env);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { path: file, exists: false, entries: [] };
    throw error;
  }
  return { path: file, exists: true, entries: parseSshConfig(text) };
}
