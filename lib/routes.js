// Settings-tab HTTP routes. Plugin routes are not behind DSH's token
// gate, so every route requires a same-origin browser request (or a
// non-browser caller sending no Origin/Referer/sec-fetch-site).
// Responses are always redacted: secrets are accepted on write, never
// returned.
import { mkdir as fsMkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { scrubSecrets } from './ssh.js';
import { scanSshConfig } from './sshconfig.js';
import { toLosslessJson } from './json.js';
import { CloneManager, redactCloneUrl, resolveLocalDir, validateFolderName } from './clone.js';
import os from 'node:os';

const MAX_BODY_BYTES = 256 * 1024;

function headerValue(req, name) {
  const headers = req?.headers ?? {};
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) return direct[0];
  if (typeof direct === 'string') return direct;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

export function isSameOriginRequest(req) {
  const fetchSite = headerValue(req, 'sec-fetch-site');
  if (typeof fetchSite === 'string' && fetchSite.toLowerCase() === 'cross-site') return false;
  const host = headerValue(req, 'host');
  for (const name of ['origin', 'referer']) {
    const value = headerValue(req, name);
    if (typeof value !== 'string' || value.length === 0) continue;
    if (value === 'null') return false;
    let parsed;
    try { parsed = new URL(value); } catch { return false; }
    if (typeof host !== 'string' || host.length === 0) return false;
    if (parsed.host.toLowerCase() !== host.toLowerCase()) return false;
  }
  return true;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(toLosslessJson(payload));
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
  } else {
    res.statusCode = status;
    res.setHeader?.('content-type', 'application/json; charset=utf-8');
    res.setHeader?.('cache-control', 'no-store');
  }
  res.end(body);
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object') return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

/**
 * Route definitions for ctx.webServer.register().
 * deps: { store, runner, mount, logger }
 */
export function createSshRoutes({ store, runner, mount, remoteWs, tunnels, logger, config = {}, env = process.env, cloneManager } = {}) {
  const clones = cloneManager ?? new CloneManager({ runner, gitBin: config.gitBin });
  const guard = (req, res, method) => {
    if (req.method !== method) {
      sendJson(res, 405, { ok: false, error: `method not allowed; use ${method}` });
      return false;
    }
    if (!isSameOriginRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'cross-origin request rejected' });
      return false;
    }
    return true;
  };
  const fail = (res, error, status = 400) => {
    const message = scrubSecrets(error?.message ?? error);
    logger?.warn?.(`dsh-ssh: route failed (${message})`);
    sendJson(res, status, { ok: false, error: message });
  };

  return [
    {
      kind: 'exact',
      path: '/dsh-ssh/hosts',
      async handler(req, res) {
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          sendJson(res, 200, { ok: true, hosts: store.listHosts() });
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const host = store.upsertHost(body);
          sendJson(res, 200, { ok: true, host, hosts: store.listHosts() });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/hosts/delete',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          // Cascade (0.6.4): related records go with the host.
          // Order matters: jump-dependent check first (blocked delete
          // changes nothing), unmount next (busy mount aborts before
          // anything is removed), then stop tunnel processes and
          // remove workspace bindings/placeholders, then the store
          // drops jobs/tunnels/bindings/key/host-key records.
          // Remote files are never touched.
          const record = store.requireHost(String(body.id ?? body.name ?? ''),
            { allowDisabled: true });
          store.assertHostDeletable(record);
          const related = store.relatedToHost(record);
          const warnings = [];
          let unmounted = false;
          if (mount) {
            const status = await mount.status(record).catch(() => undefined);
            if (status && (status.state === 'mounted' || status.state === 'stale')) {
              await mount.unmount(record, { unregister: true });
              unmounted = true;
            }
            // Remove our mountpoint dir (marker proves ownership,
            // empty besides the marker) + registry entry left over.
            try {
              const { MARKER_FILE } = await import('./mount.js');
              const { readdirSync, readFileSync, rmSync } = await import('node:fs');
              const mp = mount.resolveMountpoint(record);
              const marker = JSON.parse(readFileSync(`${mp}/${MARKER_FILE}`, 'utf8'));
              const entries = readdirSync(mp).filter((e) => e !== MARKER_FILE);
              if ((marker.hostId === record.id || marker.host === record.name)
                && entries.length === 0) {
                rmSync(mp, { recursive: true, force: true });
              }
            } catch { /* no mountpoint dir / not ours: leave it */ }
          }
          if (tunnels) {
            for (const tunnel of related.tunnels) {
              try { await tunnels.stop(tunnel.id); }
              catch (error) {
                warnings.push(`tunnel "${tunnel.name}" stop failed: ${error?.message ?? error}`);
              }
            }
          }
          if (remoteWs) {
            for (const ws of related.workspaces) {
              try { await remoteWs.remove(ws.id); }
              catch (error) {
                warnings.push(`workspace "${ws.name}" remove failed: ${error?.message ?? error}`);
              }
            }
          }
          const result = store.deleteHost(record.id);
          sendJson(res, 200, {
            ok: true, ...result,
            // Counts from before process-level cleanup (workspace
            // bindings were already removed by remoteWs.remove).
            removed: {
              jobs: related.jobs.length,
              runningJobs: related.jobs.filter((j) => j.status === 'running').length,
              tunnels: related.tunnels.length,
              workspaces: related.workspaces.length,
              unmounted,
            },
            ...(warnings.length ? { warnings } : {}),
            hosts: store.listHosts(),
          });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/hosts/test',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          // Test the saved record, or an unsaved draft merged over it.
          let record;
          if (body.host || body.username) {
            const existing = store.getHostRecord(String(body.id ?? body.name ?? ''));
            const { validateHostInput } = await import('./store.js');
            const clean = validateHostInput(body, { existing });
            record = {
              ...existing, ...clean, id: existing?.id,
              password: body.password || existing?.password || '',
              keyFile: existing?.keyFile ?? '',
            };
            if (clean.auth === 'keyPaste' && body.keyPaste) {
              // Don't persist a draft key just to test: save-then-test is
              // the documented flow for pasted keys.
              throw new Error('save the host first, then test (pasted key is stored on save)');
            }
          } else {
            record = store.requireHost(String(body.id ?? body.name ?? body.host ?? ''),
              { allowDisabled: true });
          }
          const result = await runner.testConnection(record);
          sendJson(res, 200, { ok: true, result });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      // Host-key fingerprint trust (TOFU): check fetches the presented
      // key, trust pins it, reset forgets it. Same-origin only, like
      // every route here; fingerprints are public, never secret.
      kind: 'exact',
      path: '/dsh-ssh/hosts/hostkey',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.id ?? body.name ?? body.host ?? ''),
            { allowDisabled: true });
          const action = String(body.action ?? 'check');
          let result;
          if (action === 'check') result = await runner.hostKeyStatus(record, { fetch: true });
          else if (action === 'trust') result = await runner.trustHostKey(record);
          else if (action === 'reset') result = runner.resetHostKey(record);
          else throw new Error(`unknown hostkey action "${action}" (check|trust|reset)`);
          sendJson(res, 200, { ok: true, result, hosts: store.listHosts() });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/workspace',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          if (!mount) throw new Error('workspace mounts unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.id ?? body.name ?? body.host ?? ''),
            { allowDisabled: true });
          const action = String(body.action ?? 'status');
          let result;
          if (action === 'mount') result = await mount.mount(store.requireHost(record.id ?? record.name));
          else if (action === 'unmount') {
            result = await mount.unmount(record, {
              force: body.force === true,
              unregister: typeof body.unregister === 'boolean' ? body.unregister : undefined,
            });
          } else if (action === 'remount') result = await mount.remount(store.requireHost(record.id ?? record.name), { force: body.force === true });
          else if (action === 'status') result = await mount.status(record);
          else throw new Error(`unknown workspace action "${action}" (mount|unmount|remount|status)`);
          sendJson(res, 200, { ok: true, result, hosts: store.listHosts() });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/remote-workspaces',
      async handler(req, res) {
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          sendJson(res, 200, { ok: true, remoteWorkspaces: remoteWs ? remoteWs.list() : [] });
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          if (!remoteWs) throw new Error('remote workspaces unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const action = String(body.action ?? 'create');
          let result;
          if (action === 'create') result = await remoteWs.create(body);
          else if (action === 'use') result = store.setActiveWorkspace(String(body.name ?? ''));
          else if (action === 'remove') result = await remoteWs.remove(String(body.name ?? ''));
          else if (action === 'rename') result = await remoteWs.rename(String(body.name ?? body.id ?? ''), String(body.newName ?? ''));
          else throw new Error(`unknown remote-workspace action "${action}" (create|use|remove|rename)`);
          sendJson(res, 200, { ok: true, result, remoteWorkspaces: remoteWs.list() });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/remote-browse',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          if (!remoteWs) throw new Error('remote workspaces unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.host ?? ''));
          const result = await remoteWs.browse(record, body.path ?? '~');
          sendJson(res, 200, { ok: true, result });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      // Data + creation for the directory-flow picker (Remote tab of
      // Select Workspace Directory). Hosts are redacted and enabled-only.
      kind: 'exact',
      path: '/dsh-ssh/picker',
      async handler(req, res) {
        if (!guard(req, res, 'GET')) return;
        sendJson(res, 200, {
          ok: true,
          slots: [
            'sidebar.workspaces.directoryFlow',
            'conversation.hero.workspace.directoryFlow',
            'workspace.picker.directoryFlow',
            'workspace.dialogs.directoryFlow',
          ],
          hosts: store.listHosts()
            .filter((host) => host.enabled)
            .map((host) => ({
              id: host.id, name: host.name, host: host.host, port: host.port,
              username: host.username, enabled: true,
              remoteDir: host.remoteDir || undefined,
              defaultCwd: host.defaultCwd || undefined,
              hostKeyTrusted: host.hostKeyTrusted === true,
              jumpChain: host.jumpChain,
              lastTestOk: host.lastTestOk,
              lastLatencyMs: host.lastLatencyMs,
            })),
          recentFolders: (remoteWs ? remoteWs.list() : [])
            .slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
            .slice(0, 8)
            .map((w) => ({ workspace: w.name, host: w.host, hostId: w.hostId, remotePath: w.remotePath })),
          remoteWorkspaces: remoteWs ? remoteWs.list() : [],
        });
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/picker/browse',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          if (!remoteWs) throw new Error('remote workspaces unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.host ?? ''));
          const result = await remoteWs.browse(record, body.path ?? '~');
          sendJson(res, 200, { ok: true, result });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/picker/create',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          if (!remoteWs) throw new Error('remote workspaces unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const result = await remoteWs.create({
            name: body.name, host: body.host, remotePath: body.remotePath,
          }, { register: body.register !== false });
          sendJson(res, 200, {
            ok: true,
            result,
            // The picker hands this local placeholder path to the host
            // via onPicked(), which creates/finds the Workspace and
            // opens a Session in it.
            placeholderPath: result.registration?.localDir ?? result.localDir,
            remoteWorkspaces: remoteWs.list(),
          });
        } catch (error) {
          fail(res, error);
        }
      },
    },
    {
      // Local tab of the directory-flow picker: list subdirectories on
      // the dsh host (same capability the host's own dialog provides).
      kind: 'exact',
      path: '/dsh-ssh/local/browse',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          let path = String(body.path ?? '~').trim() || '~';
          if (path === '~') path = homedir();
          else if (path.startsWith('~/')) path = join(homedir(), path.slice(2));
          path = resolve(path);
          const info = await stat(path);
          if (!info.isDirectory()) throw new Error(`not a directory: ${path}`);
          const raw = await readdir(path, { withFileTypes: true });
          const all = raw
            .filter((e) => e.isDirectory())
            .map((e) => ({
              name: e.name,
              path: join(path, e.name),
              hidden: e.name.startsWith('.'),
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
          const entries = all.slice(0, 500);
          sendJson(res, 200, {
            ok: true,
            result: {
              path, parent: dirname(path), home: homedir(),
              dirs: entries.filter((e) => !e.hidden).map((e) => e.name),
              entries, truncated: all.length > entries.length,
            },
          });
        } catch (error) {
          fail(res, error);
        }
      },
    },

    {
      // Picker "New folder" — local tab. Single validated segment
      // under an existing parent; never recursive, never overwrites.
      kind: 'exact',
      path: '/dsh-ssh/local/mkdir',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const name = validateFolderName(body.name);
          const parent = resolveLocalDir(body.parentPath ?? body.path ?? '~');
          const info = await stat(parent).catch(() => null);
          if (!info?.isDirectory()) throw new Error(`parent folder does not exist: ${parent}`);
          const created = join(parent, name);
          try {
            await fsMkdir(created);
          } catch (error) {
            if (error?.code === 'EEXIST') throw new Error(`"${name}" already exists in ${parent}`);
            throw error;
          }
          sendJson(res, 200, { ok: true, result: { parent, name, path: created } });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Picker "New folder" — Remote tab (mkdir on the SSH host).
      kind: 'exact',
      path: '/dsh-ssh/picker/mkdir',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          if (!remoteWs) throw new Error('remote workspaces unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.host ?? ''));
          const result = await remoteWs.mkdir(record, body.parentPath ?? body.path ?? '~', body.name);
          sendJson(res, 200, { ok: true, result });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Picker "Clone repository" (0.6.0): start/status/cancel for
      // local (git on dsh host) and remote (detached job on SSH host)
      // clones. URL credentials are stripped server-side and redacted
      // in every response/log; nothing secret is stored.
      kind: 'exact',
      path: '/dsh-ssh/clone',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const action = String(body.action ?? 'start');
          let result;
          if (action === 'start') {
            const kind = String(body.kind ?? 'local');
            const hostRecord = kind === 'remote'
              ? store.requireHost(String(body.host ?? '')) : undefined;
            result = await clones.start({
              kind, hostRecord,
              parentPath: body.parentPath ?? body.path,
              url: body.url, name: body.name,
              branch: body.branch, shallow: body.shallow === true,
            });
          } else if (action === 'status') result = await clones.status(body.id);
          else if (action === 'cancel') result = await clones.cancel(body.id);
          else if (action === 'cleanup') result = await clones.cleanup(body.id);
          else throw new Error(`unknown clone action "${action}" (start|status|cancel|cleanup)`);
          sendJson(res, 200, { ok: true, result });
        } catch (error) {
          fail(res, new Error(redactCloneUrl(error?.message ?? error)));
        }
      },
    },
    {
      // Jobs panel (0.4.0): list across hosts, tail logs, kill.
      // GET lists stored records (no SSH); POST refresh probes live
      // status for running jobs, logs/kill hit the remote.
      // clear-orphaned (0.6.4) drops records whose host was deleted;
      // the server computes the orphan set, client ids are ignored.
      kind: 'exact',
      path: '/dsh-ssh/jobs',
      async handler(req, res) {
        const panelJobs = () => ({
          jobs: store.annotateJobs(store.listJobs().slice(0, 50)),
          orphanedCount: store.orphanedJobs().length,
        });
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          sendJson(res, 200, { ok: true, ...panelJobs() });
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const action = String(body.action ?? 'refresh');
          if (action === 'clear-orphaned') {
            const result = store.clearOrphanedJobs();
            sendJson(res, 200, { ok: true, result, ...panelJobs() });
            return;
          }
          if (action === 'refresh') {
            const jobs = [];
            for (const job of store.listJobs().slice(0, 50)) {
              if (job.status !== 'running') { jobs.push(job); continue; }
              const record = store.getHostRecord(job.hostId ?? job.host)
                ?? (() => { try { return store.resolveHost(job.hostId ?? job.host); } catch { return undefined; } })();
              if (!record || record.enabled === false) { jobs.push(job); continue; }
              try { jobs.push(await runner.jobStatus(record, job)); }
              catch { jobs.push(job); }
            }
            sendJson(res, 200, {
              ok: true,
              jobs: store.annotateJobs(jobs),
              orphanedCount: store.orphanedJobs().length,
            });
            return;
          }
          const job = store.getJob(String(body.id ?? ''));
          if (!job) throw new Error(`unknown job "${body.id}"`);
          const record = store.requireHost(job.hostId ?? job.host);
          let result;
          if (action === 'logs') result = await runner.jobLogs(record, job, body.lines ?? 100);
          else if (action === 'kill') result = await runner.jobKill(record, job, body.signal ?? 'TERM');
          else throw new Error(`unknown jobs action "${action}" (refresh|logs|kill|clear-orphaned)`);
          sendJson(res, 200, { ok: true, result, ...panelJobs() });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Test all enabled hosts (health sweep). Untrusted hosts report
      // needsTrust instead of connecting — same gate as single test.
      kind: 'exact',
      path: '/dsh-ssh/hosts/test-all',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const results = [];
          for (const record of store.listHostRecords()) {
            if (record.enabled === false) {
              results.push({ host: record.name, ok: false, skipped: true, detail: 'disabled' });
              continue;
            }
            try { results.push(await runner.testConnection(record)); }
            catch (error) {
              results.push({ host: record.name, ok: false, detail: scrubSecrets(error?.message ?? error) });
            }
          }
          sendJson(res, 200, { ok: true, results, hosts: store.listHosts() });
        } catch (error) { fail(res, error); }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/hosts/duplicate',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const host = store.duplicateHost(String(body.id ?? body.name ?? ''));
          sendJson(res, 200, { ok: true, host, hosts: store.listHosts() });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Quick exec from the host card: one command, output tail.
      // Same trust gate as agent tools (runner.exec asserts host key).
      kind: 'exact',
      path: '/dsh-ssh/hosts/exec',
      async handler(req, res) {
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const record = store.requireHost(String(body.id ?? body.name ?? body.host ?? ''));
          const command = String(body.command ?? '').trim();
          if (!command) throw new Error('command is required');
          if (command.length > 2000) throw new Error('command too long (max 2000 chars)');
          const result = await runner.exec(record, command, {
            timeoutSeconds: Math.min(120, Math.max(1, Number(body.timeoutSeconds) || 30)),
          });
          const tail = (text) => String(text ?? '').split('\n').slice(-60).join('\n');
          sendJson(res, 200, {
            ok: true,
            result: {
              host: result.host, exitCode: result.exitCode, timedOut: result.timedOut,
              stdout: tail(result.stdout), stderr: tail(result.stderr),
              durationMs: result.durationMs,
            },
          });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Scan ~/.ssh/config for importable Host entries (paths only).
      kind: 'exact',
      path: '/dsh-ssh/import/ssh-config',
      async handler(req, res) {
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          try {
            const scan = scanSshConfig(config.sshConfigPath, env);
            const existing = new Set(store.listHosts().map((h) => h.name.toLowerCase()));
            sendJson(res, 200, {
              ok: true, path: scan.path, exists: scan.exists,
              entries: scan.entries.map((e) => ({
                ...e, alreadyExists: existing.has(e.name.toLowerCase()),
              })),
            });
          } catch (error) { fail(res, error); }
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const scan = scanSshConfig(config.sshConfigPath, env);
          const wanted = Array.isArray(body.names) ? new Set(body.names.map(String)) : null;
          const fallbackUser = (() => { try { return os.userInfo().username; } catch { return ''; } })();
          const list = scan.entries
            .filter((e) => !wanted || wanted.has(e.name))
            .map((e) => ({ ...e, username: e.username || fallbackUser }));
          const result = store.importHosts(list);
          sendJson(res, 200, { ok: true, result, hosts: result.hosts });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // Export/import host definitions as JSON (secrets excluded).
      kind: 'exact',
      path: '/dsh-ssh/hosts/transfer',
      async handler(req, res) {
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          sendJson(res, 200, { ok: true, export: store.exportHosts() });
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          const body = await readJsonBody(req);
          const list = Array.isArray(body) ? body : (body.hosts ?? body.export?.hosts);
          const result = store.importHosts(list);
          sendJson(res, 200, { ok: true, result, hosts: result.hosts });
        } catch (error) { fail(res, error); }
      },
    },
    {
      // SSH tunnels (0.5.0): definitions + managed ssh -N processes.
      kind: 'exact',
      path: '/dsh-ssh/tunnels',
      async handler(req, res) {
        if (req.method === 'GET') {
          if (!guard(req, res, 'GET')) return;
          sendJson(res, 200, { ok: true, tunnels: tunnels ? tunnels.list() : [] });
          return;
        }
        if (!guard(req, res, 'POST')) return;
        try {
          if (!tunnels) throw new Error('tunnels unavailable in this dsh-ssh build');
          const body = await readJsonBody(req);
          const action = String(body.action ?? 'list');
          let result;
          if (action === 'create' || action === 'update') {
            // Via the manager so editing a running tunnel restarts it
            // with the new spec instead of silently keeping the old.
            result = await tunnels.update(body.tunnel ?? body);
          } else if (action === 'delete') {
            await tunnels.stop(String(body.id ?? body.name ?? '')).catch(() => {});
            result = store.deleteTunnel(String(body.id ?? body.name ?? ''));
          } else if (action === 'start') result = await tunnels.start(String(body.id ?? body.name ?? ''));
          else if (action === 'stop') result = await tunnels.stop(String(body.id ?? body.name ?? ''));
          else if (action === 'restart') result = await tunnels.restart(String(body.id ?? body.name ?? ''));
          else if (action === 'logs') result = tunnels.logs(String(body.id ?? body.name ?? ''), body.lines ?? 100);
          else throw new Error(`unknown tunnels action "${action}" (create|update|delete|start|stop|restart|logs)`);
          sendJson(res, 200, { ok: true, result, tunnels: tunnels.list() });
        } catch (error) { fail(res, error); }
      },
    },
    {
      kind: 'exact',
      path: '/dsh-ssh/status',
      async handler(req, res) {
        if (!guard(req, res, 'GET')) return;
        let workspaces = [];
        if (mount) {
          try { workspaces = await mount.statusAll(store.listHostRecords()); }
          catch { workspaces = []; }
        }
        const allJobs = store.listJobs();
        const remoteList = remoteWs ? remoteWs.list() : [];
        // Per-host related counts (delete-host confirm dialog, 0.6.4).
        const counts = {};
        for (const record of store.listHostRecords()) {
          const related = store.relatedToHost(record);
          counts[record.id] = {
            jobs: related.jobs.length,
            runningJobs: related.jobs.filter((j) => j.status === 'running').length,
            workspaces: related.workspaces.length,
            tunnels: related.tunnels.length,
          };
        }
        sendJson(res, 200, {
          ok: true,
          hosts: store.listHosts().map((h) => ({
            ...h,
            counts: counts[h.id] ?? { jobs: 0, runningJobs: 0, workspaces: 0, tunnels: 0 },
          })),
          jobs: store.annotateJobs(allJobs.slice(0, 50)),
          orphanedJobCount: store.orphanedJobs().length,
          tunnels: tunnels ? tunnels.list() : [],
          workspaces,
          remoteWorkspaces: remoteList,
          dataDir: store.dataDir,
        });
      },
    },
  ];
}
