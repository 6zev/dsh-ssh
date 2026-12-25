// Settings-tab HTTP routes. Plugin routes are not behind DSH's token
// gate, so every route requires a same-origin browser request (or a
// non-browser caller sending no Origin/Referer/sec-fetch-site).
// Responses are always redacted: secrets are accepted on write, never
// returned.
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { scrubSecrets } from './ssh.js';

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
  const body = JSON.stringify(payload);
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
export function createSshRoutes({ store, runner, mount, remoteWs, logger } = {}) {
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
          const result = store.deleteHost(String(body.id ?? body.name ?? ''));
          sendJson(res, 200, { ok: true, ...result, hosts: store.listHosts() });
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
            record = store.getHostRecord(String(body.id ?? body.name ?? ''));
            if (!record) throw new Error(`unknown SSH host "${body.name ?? body.id}"`);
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
          const record = store.getHostRecord(String(body.id ?? body.name ?? ''));
          if (!record) throw new Error(`unknown SSH host "${body.name ?? body.id}"`);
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
          const record = store.getHostRecord(String(body.id ?? body.name ?? ''));
          if (!record) throw new Error(`unknown SSH host "${body.name ?? body.id}"`);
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
          else throw new Error(`unknown remote-workspace action "${action}" (create|use|remove)`);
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
          ],
          hosts: store.listHosts()
            .filter((host) => host.enabled)
            .map((host) => ({
              id: host.id, name: host.name, host: host.host, port: host.port,
              username: host.username, enabled: true,
              remoteDir: host.remoteDir || undefined,
              defaultCwd: host.defaultCwd || undefined,
            })),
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
          });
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
          const entries = await readdir(path, { withFileTypes: true });
          const dirs = entries
            .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
            .map((e) => e.name)
            .sort((a, b) => a.localeCompare(b))
            .slice(0, 500);
          sendJson(res, 200, {
            ok: true,
            result: { path, parent: dirname(path), home: homedir(), dirs },
          });
        } catch (error) {
          fail(res, error);
        }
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
        sendJson(res, 200, {
          ok: true,
          hosts: store.listHosts(),
          jobs: store.listJobs().slice(0, 20),
          workspaces,
          remoteWorkspaces: remoteWs ? remoteWs.list() : [],
          dataDir: store.dataDir,
        });
      },
    },
  ];
}
