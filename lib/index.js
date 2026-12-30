// dsh-ssh — SSH hosts in Settings + agent tools to offload heavy /
// long-running work from the dsh host to remote machines.
//
// Host APIs (verified against dsh-custom-api / dsh-self-evolve, Dec 2026):
//   ctx.tools.register / ctx.commands.register
//   ctx.webServer.register({kind:'exact', path, handler})  (optional)
//   ctx.inject(['systemPrompt'|'profileContext'|'webServer'|'settings'])
//   settings namespace = cordis entry id, Config schema via schemastery
// Every optional API is feature-detected; absence degrades, never crashes.
import z from '@deepseek-ai/schemastery';
import { normalizeConfig } from './config.js';
import { Store, redactHost, hostAliases } from './store.js';
import { SshRunner } from './ssh.js';
import { createSshRoutes } from './routes.js';
import { MountManager } from './mount.js';
import { RemoteWorkspaceManager } from './workspace.js';
import { TunnelManager } from './tunnel.js';
import { toLosslessJson } from './json.js';

export const name = 'dsh-ssh';
export const inject = ['tools', 'commands'];

/** Global guardrails, editable via the settings namespace `dsh-ssh`.
 *  Host definitions/secrets are NOT here — they live in the store and
 *  are managed from the plugin's own Settings tab via its routes. */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  connectTimeoutSeconds: z.number().step(1).min(1).max(120).default(10).volatile(),
  defaultTimeoutSeconds: z.number().step(1).min(1).max(86400).default(120).volatile(),
  maxTimeoutSeconds: z.number().step(1).min(10).max(86400).default(3600).volatile(),
  maxOutputBytes: z.number().step(1024).min(1024).max(4194304).default(65536).volatile(),
  connectionReuse: z.boolean().default(true).volatile(),
  hostKeyPolicy: z.string().default('prompt').volatile(), // prompt | accept-new | off
});

const GUIDE = [
  'SSH offload (dsh-ssh): configured remote hosts are available via ssh_hosts / ssh_exec / ssh_job_start / ssh_job_status / ssh_job_logs / ssh_job_kill / ssh_upload / ssh_download.',
  'Prefer offloading heavy or long-running work (builds, downloads, training, long test suites, anything likely > ~1 minute) to a remote host with ssh_job_start instead of blocking on the dsh host; poll with ssh_job_status and read ssh_job_logs instead of waiting inline.',
  'Use ssh_exec only for short commands. Pick hosts by name/notes from ssh_hosts. The host argument accepts any alias ssh_hosts lists for a host — exact display name (preferred), stable id, address, user@host[:port], the name without its parenthetical suffix, or a unique prefix/substring — so pass whichever form you have instead of guessing a new one. If resolution reports ambiguity, retry with the exact name or id of the intended host; never guess between candidates. If no host fits or all are disabled, say so instead of guessing. Never ask for or print SSH credentials — auth is configured by the user in Settings > SSH. If a host key is not trusted yet, tools refuse: tell the user to click Test in Settings > SSH and confirm the fingerprint; never try to bypass host-key checking.',
  'SSH workspaces (ssh_workspace_status / ssh_workspace_mount / ssh_workspace_unmount): a host remote directory can be SSHFS-mounted at a local mountpoint and registered as a dsh workspace. When mounted, read/edit files there with the normal file tools at the mountpoint path. Run heavy commands/builds/tests via ssh_job_start with cwd set to the REMOTE path, never through the FUSE mount; avoid large recursive scans/greps over the mount (FUSE latency) — run those remotely via ssh_exec/ssh_job_start instead. If status is stale, remount instead of retrying file tools.',
  'SSH tunnels (ssh_tunnels / ssh_tunnel_start / ssh_tunnel_stop / ssh_tunnel_create): local (-L), remote (-R) and dynamic SOCKS5 (-D) forwards managed as ssh -N processes, honouring ProxyJump chains and host-key trust. Start a defined tunnel when a service on/behind a remote host must be reachable (e.g. a dev server or database behind a jump host); prefer loopback binds — a non-loopback listenHost exposes the service to the network and needs explicit user confirmation. Hosts may sit behind a jump host (ssh_hosts shows jumpChain); every hop must be fingerprint-trusted before use.',
  'Remote workspaces (ssh_workspaces / ssh_ws_read / ssh_ws_write / ssh_ws_edit / ssh_ws_list / ssh_ws_search / ssh_ws_exec / ssh_ws_job_start): a remote workspace binds one SSH host + one remote directory; files live ONLY on the remote — there is no local copy and no mount. Use ssh_ws_* tools with workspace-relative paths to read/edit/search/build there; do NOT use local file tools for remote files and never assume a local path exists. Heavy builds/tests: ssh_ws_job_start (detached on the remote), then ssh_job_status/ssh_job_logs. Binding: explicit workspace argument wins, else the session workspace binding, else the active workspace (ssh_workspaces shows which).',
].join('\n');

const textOutput = {
  schema: { type: 'object' },
  render(args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
  },
};

export function createRuntime(pluginConfig, env = process.env, deps = {}) {
  const config = normalizeConfig(pluginConfig ?? {});
  const store = new Store(config, env);
  const runner = new SshRunner(store, config, env);
  const mount = new MountManager({
    store, runner, config, env,
    logger: deps.logger,
    getWorkspaceRegistry: deps.getWorkspaceRegistry,
  });
  const remoteWs = new RemoteWorkspaceManager({
    store, runner, config, env,
    logger: deps.logger,
    getWorkspaceRegistry: deps.getWorkspaceRegistry,
  });
  const tunnels = new TunnelManager({
    store, runner, config, env, logger: deps.logger,
  });
  return { config, store, runner, mount, remoteWs, tunnels };
}

export function apply(ctx, pluginConfig) {
  const logger = ctx.logger;
  const optionalService = (serviceName) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(serviceName) : ctx[serviceName];
    } catch {
      return undefined;
    }
  };
  const runtimeDeps = { logger, getWorkspaceRegistry: () => optionalService('workspaceRegistry') };
  const rt = createRuntime(pluginConfig, process.env, runtimeDeps);
  // profileContext may relocate DSH_HOME; adopt before first use.
  const adoptProfile = (profile) => {
    if (profile?.home && !pluginConfig?.dshHome && !process.env.DSH_HOME) {
      Object.assign(rt, createRuntime({ ...pluginConfig, dshHome: profile.home }, process.env, runtimeDeps));
    }
  };
  adoptProfile(optionalService('profileContext'));
  const store = new Proxy({}, { get: (_, k) => rt.store[k]?.bind?.(rt.store) ?? rt.store[k] });
  const runner = new Proxy({}, { get: (_, k) => rt.runner[k]?.bind?.(rt.runner) ?? rt.runner[k] });
  const mount = new Proxy({}, { get: (_, k) => rt.mount[k]?.bind?.(rt.mount) ?? rt.mount[k] });
  const remoteWs = new Proxy({}, { get: (_, k) => rt.remoteWs[k]?.bind?.(rt.remoteWs) ?? rt.remoteWs[k] });
  const tunnels = new Proxy({}, { get: (_, k) => rt.tunnels[k]?.bind?.(rt.tunnels) ?? rt.tunnels[k] });
  const config = new Proxy({}, { get: (_, k) => rt.config[k] });
  const receipt = (message) => logger?.info?.(`dsh-ssh: ${message}`);

  const assertEnabled = () => {
    if (!config.enabled) throw new Error('dsh-ssh is disabled in plugin config');
  };
  const hostRecord = (hostName) => {
    assertEnabled();
    return store.requireHost(hostName);
  };
  const jobAndRecord = (jobId) => {
    assertEnabled();
    const job = store.getJob(String(jobId ?? ''));
    if (!job) throw new Error(`unknown job "${jobId}". Use ssh_job_list to see known jobs.`);
    return { job, record: store.requireHost(job.hostId ?? job.host) };
  };

  // ---- tools ---------------------------------------------------------------
  // Every tool result passes toLosslessJson: the host rejects outputs
  // that are not lossless JSON (undefined optional fields, NaN, Date,
  // BigInt, cycles). Optional record fields leak undefined easily —
  // e.g. ssh_hosts on a never-tested host — so sanitize at the boundary.
  const registerTool = (tool) => ctx.tools.register({
    ...tool,
    execute: async (...args) => toLosslessJson(await tool.execute(...args)),
  });
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    registerTool({
      name: 'ssh_hosts',
      description: 'List configured SSH hosts (id, name, aliases, host, port, username, notes, enabled, remoteDir, hostKeyTrusted, hostKeyFingerprint, jumpChain when behind a ProxyJump host). Host names are free-form display names; the host argument of other tools accepts any listed alias (exact name preferred, also id, address, user@host[:port], shortened name, unique fragment). No credentials are ever exposed. Add/edit hosts in Settings > SSH.',
      parameters: { type: 'object', properties: {} },
      output: textOutput,
      execute: async () => ({
        hosts: store.listHosts().map((h) => ({
          id: h.id, name: h.name, aliases: h.aliases ?? hostAliases(h),
          host: h.host, port: h.port, username: h.username,
          auth: h.auth, enabled: h.enabled === true, notes: h.notes ?? '',
          ...(h.remoteDir ? { remoteDir: h.remoteDir } : {}),
          hostKeyTrusted: h.hostKeyTrusted === true,
          ...(h.hostKeyFingerprint ? { hostKeyFingerprint: h.hostKeyFingerprint } : {}),
          autoMount: h.autoMount === true,
          readOnly: h.readOnly === true,
          ...(Array.isArray(h.jumpChain) && h.jumpChain.length ? { jumpChain: h.jumpChain } : {}),
        })),
      }),
    });
    registerTool({
      name: 'ssh_exec',
      description: 'Run a SHORT shell command on a named SSH host and wait for it. Returns exitCode/stdout/stderr (output capped, truncation marked). For anything heavy or > ~1 minute use ssh_job_start instead.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host name/id/address (any alias from ssh_hosts; exact name preferred)' },
          command: { type: 'string', description: 'Remote shell command' },
          cwd: { type: 'string', description: 'Remote working directory (default: host defaultCwd)' },
          timeoutSeconds: { type: 'number', description: 'Kill after this many seconds' },
        },
        required: ['host', 'command'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const result = await runner.exec(hostRecord(args.host), args.command, args);
        receipt(`exec ${args.host}: exit=${result.exitCode} ${result.durationMs}ms`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_job_start',
      description: 'Start a heavy/long-running job DETACHED on a named SSH host (survives disconnect and dsh restart) and return its job id immediately. Poll with ssh_job_status, read output with ssh_job_logs. This is the preferred path for builds/downloads/training/long tests.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string' },
          command: { type: 'string', description: 'Remote shell command to run detached' },
          cwd: { type: 'string' },
          label: { type: 'string', description: 'Short human label for the job' },
        },
        required: ['host', 'command'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const job = await runner.jobStart(hostRecord(args.host), args.command, args);
        receipt(`job ${job.id} started on ${job.host} pid=${job.pid ?? '?'}`);
        return job;
      },
    });
    registerTool({
      name: 'ssh_job_status',
      description: 'Check an offloaded job: running / finished (+exitCode) / dead / unreachable.',
      parameters: {
        type: 'object',
        properties: { jobId: { type: 'string' } },
        required: ['jobId'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const { job, record } = jobAndRecord(args.jobId);
        return runner.jobStatus(record, job);
      },
    });
    registerTool({
      name: 'ssh_job_logs',
      description: 'Tail the log of an offloaded job (last N lines, output capped).',
      parameters: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          lines: { type: 'number', description: 'Lines to tail (default 100, max 2000)' },
        },
        required: ['jobId'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const { job, record } = jobAndRecord(args.jobId);
        return runner.jobLogs(record, job, args.lines);
      },
    });
    registerTool({
      name: 'ssh_job_list',
      description: 'List known offloaded jobs (newest first), optionally filtered by host. Status is as last recorded; use ssh_job_status for a live check.',
      parameters: {
        type: 'object',
        properties: { host: { type: 'string' } },
      },
      output: textOutput,
      execute: async (args = {}) => ({ jobs: store.listJobs(args.host) }),
    });
    registerTool({
      name: 'ssh_job_kill',
      description: 'Kill an offloaded job (whole remote process group). Only jobs this plugin started can be killed; pid identity is verified remotely.',
      parameters: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          signal: { type: 'string', enum: ['TERM', 'KILL', 'INT'] },
        },
        required: ['jobId'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const { job, record } = jobAndRecord(args.jobId);
        const result = await runner.jobKill(record, job, args.signal);
        receipt(`job ${job.id} kill: ${result.state}`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_upload',
      description: 'Upload a local file (or directory with recursive=true) to a named SSH host via scp. Size-capped by plugin config.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string' },
          localPath: { type: 'string' },
          remotePath: { type: 'string' },
          recursive: { type: 'boolean' },
          timeoutSeconds: { type: 'number' },
        },
        required: ['host', 'localPath', 'remotePath'],
      },
      output: textOutput,
      execute: async (args = {}) => runner.upload(hostRecord(args.host), args.localPath, args.remotePath, args),
    });
    registerTool({
      name: 'ssh_download',
      description: 'Download a remote file (or directory with recursive=true) from a named SSH host via scp.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string' },
          remotePath: { type: 'string' },
          localPath: { type: 'string' },
          recursive: { type: 'boolean' },
          timeoutSeconds: { type: 'number' },
        },
        required: ['host', 'remotePath', 'localPath'],
      },
      output: textOutput,
      execute: async (args = {}) => runner.download(hostRecord(args.host), args.remotePath, args.localPath, args),
    });
    registerTool({
      name: 'ssh_workspace_mount',
      description: 'SSHFS-mount a host\'s remoteWorkspacePath at its local mountpoint and register it as a dsh workspace (when this dsh supports workspaceRegistry). Then edit files with normal file tools at the mountpoint; run heavy commands via ssh_job_start with cwd=remote path, not through the mount.',
      parameters: {
        type: 'object',
        properties: { host: { type: 'string', description: 'Host name/id/address (any alias from ssh_hosts; exact name preferred)' } },
        required: ['host'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        const result = await mount.mount(hostRecord(args.host));
        receipt(`workspace mount ${args.host}: ${result.state} at ${result.mountpoint}`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_workspace_unmount',
      description: 'Unmount a host\'s SSH workspace mount. Workspace registration is kept by default (sessions stay grouped); pass unregister=true to remove it. force=true does a lazy detach — only when explicitly needed (stale/busy mount).',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string' },
          force: { type: 'boolean' },
          unregister: { type: 'boolean' },
        },
        required: ['host'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        assertEnabled();
        const record = store.requireHost(String(args.host ?? ''), { allowDisabled: true });
        const result = await mount.unmount(record, {
          force: args.force === true,
          unregister: typeof args.unregister === 'boolean' ? args.unregister : undefined,
        });
        receipt(`workspace unmount ${args.host}: ${result.state}`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_workspace_status',
      description: 'Workspace mount status for one host, or all hosts: state (mounted/stale/not-mounted/unconfigured), local mountpoint path, remote path, and whether it is registered as a dsh workspace.',
      parameters: {
        type: 'object',
        properties: { host: { type: 'string', description: 'Optional host name; omit for all' } },
      },
      output: textOutput,
      execute: async (args = {}) => {
        assertEnabled();
        if (args.host) {
          const record = store.requireHost(String(args.host), { allowDisabled: true });
          return mount.status(record);
        }
        return { workspaces: await mount.statusAll(store.listHostRecords()) };
      },
    });

    // ---- remote workspaces (no SSHFS; files stay on the remote) -------------
    const wsBinding = (args, execCtx) => {
      assertEnabled();
      const { ws, via } = remoteWs.resolveBinding({ workspace: args?.workspace, execCtx });
      return { ws, via };
    };
    const wsParam = {
      type: 'string',
      description: 'Remote workspace name/id (default: session-bound workspace, else active)',
    };
    registerTool({
      name: 'ssh_workspaces',
      description: 'List remote workspaces (name, host, remotePath, active) and which one ssh_ws_* tools will use by default. Create/remove them in Settings > SSH or via /ssh ws.',
      parameters: { type: 'object', properties: {} },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        assertEnabled();
        let bound;
        try { bound = remoteWs.resolveBinding({ execCtx }); } catch { bound = undefined; }
        return {
          workspaces: remoteWs.list(),
          ...(bound ? { defaultWorkspace: { name: bound.ws.name, via: bound.via } } : {}),
        };
      },
    });
    registerTool({
      name: 'ssh_ws_read',
      description: 'Read a text file inside a remote workspace (path is workspace-relative). Size-capped; binary files refused (use ssh_download).',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          path: { type: 'string', description: 'Workspace-relative file path' },
          startLine: { type: 'number' },
          endLine: { type: 'number' },
        },
        required: ['path'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        return remoteWs.read(ws, args.path, args);
      },
    });
    registerTool({
      name: 'ssh_ws_write',
      description: 'Write/overwrite a text file inside a remote workspace (creates parent dirs; atomic replace on the remote). Path is workspace-relative; escapes and symlink writes are refused.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        const result = await remoteWs.write(ws, args.path, args.content);
        receipt(`ws write ${ws.name}:${args.path} (${result.bytes}B)`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_ws_edit',
      description: 'Exact-string patch inside a remote workspace file: oldText must occur exactly once.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          path: { type: 'string' },
          oldText: { type: 'string' },
          newText: { type: 'string' },
        },
        required: ['path', 'oldText', 'newText'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        const result = await remoteWs.edit(ws, args.path, args.oldText, args.newText);
        receipt(`ws edit ${ws.name}:${args.path}`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_ws_list',
      description: 'List files/dirs inside a remote workspace (ignore-aware: .git/node_modules/etc pruned). Path is workspace-relative, default root.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          path: { type: 'string' },
          depth: { type: 'number', description: 'Max depth (default 2, max 6)' },
          maxEntries: { type: 'number' },
        },
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        return remoteWs.listFiles(ws, args.path ?? '', args);
      },
    });
    registerTool({
      name: 'ssh_ws_search',
      description: 'Search inside a remote workspace on the remote host: mode=content (grep, fixed string unless regex=true) or mode=name (filename glob). Ignore-aware, matches capped.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          query: { type: 'string' },
          mode: { type: 'string', enum: ['content', 'name'] },
          regex: { type: 'boolean' },
          path: { type: 'string', description: 'Workspace-relative subdir to search under' },
          maxMatches: { type: 'number' },
        },
        required: ['query'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        return remoteWs.search(ws, args.query, { ...args, relPath: args.path ?? '' });
      },
    });
    registerTool({
      name: 'ssh_ws_exec',
      description: 'Run a SHORT command on the remote workspace host with cwd inside the workspace (optional workspace-relative subdir). For builds/long work use ssh_ws_job_start.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          command: { type: 'string' },
          cwd: { type: 'string', description: 'Workspace-relative subdir' },
          timeoutSeconds: { type: 'number' },
        },
        required: ['command'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        const result = await remoteWs.exec(ws, args.command, args);
        receipt(`ws exec ${ws.name}: exit=${result.exitCode} ${result.durationMs}ms`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_ws_job_start',
      description: 'Start a heavy/long job DETACHED on the remote workspace host with cwd inside the workspace; returns job id immediately. Poll ssh_job_status / ssh_job_logs.',
      parameters: {
        type: 'object',
        properties: {
          workspace: wsParam,
          command: { type: 'string' },
          cwd: { type: 'string', description: 'Workspace-relative subdir' },
          label: { type: 'string' },
        },
        required: ['command'],
      },
      output: textOutput,
      execute: async (args = {}, execCtx) => {
        const { ws } = wsBinding(args, execCtx);
        const job = await remoteWs.jobStart(ws, args.command, args);
        receipt(`ws job ${job.id} started in ${ws.name} pid=${job.pid ?? '?'}`);
        return job;
      },
    });

    // ---- SSH tunnels ---------------------------------------------------------
    registerTool({
      name: 'ssh_tunnels',
      description: 'List SSH tunnel definitions with live state: type local (-L) / remote (-R) / dynamic SOCKS5 (-D), listen endpoint, target, host, running pid, restarts, last error.',
      parameters: { type: 'object', properties: {} },
      output: textOutput,
      execute: async () => {
        assertEnabled();
        return { tunnels: tunnels.list() };
      },
    });
    registerTool({
      name: 'ssh_tunnel_start',
      description: 'Start a defined SSH tunnel by name/id (managed ssh -N process; honours ProxyJump + host-key trust; auto-restarts on crash while desired). Returns the live endpoint to connect to.',
      parameters: {
        type: 'object',
        properties: { tunnel: { type: 'string', description: 'Tunnel name or id from ssh_tunnels' } },
        required: ['tunnel'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        assertEnabled();
        const result = await tunnels.start(args.tunnel);
        receipt(`tunnel ${result.name} started: ${result.endpoint} pid=${result.pid ?? '?'}`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_tunnel_stop',
      description: 'Stop a running SSH tunnel by name/id.',
      parameters: {
        type: 'object',
        properties: { tunnel: { type: 'string' } },
        required: ['tunnel'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        assertEnabled();
        const result = await tunnels.stop(args.tunnel);
        receipt(`tunnel ${result.name} stopped`);
        return result;
      },
    });
    registerTool({
      name: 'ssh_tunnel_create',
      description: 'Define a new SSH tunnel on a configured host (does not start it unless start=true). type=local: listen here, forward to targetHost:targetPort as seen from the remote. type=remote: listen on the remote, forward to target as seen from here. type=dynamic: SOCKS5 proxy here. listenPort 0 auto-picks a free port (local/dynamic). A non-loopback listenHost exposes the service to the network and requires allowPublicBind=true — only pass that when the user explicitly asked for a public bind.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          host: { type: 'string', description: 'Host name/id/address (any alias from ssh_hosts; exact name preferred)' },
          type: { type: 'string', enum: ['local', 'remote', 'dynamic'] },
          listenHost: { type: 'string', description: 'Default 127.0.0.1' },
          listenPort: { type: 'number', description: '0 = auto-pick (local/dynamic)' },
          targetHost: { type: 'string' },
          targetPort: { type: 'number' },
          autoStart: { type: 'boolean' },
          allowPublicBind: { type: 'boolean' },
          start: { type: 'boolean' },
        },
        required: ['name', 'host', 'type'],
      },
      output: textOutput,
      execute: async (args = {}) => {
        assertEnabled();
        const record = hostRecord(args.host);
        const created = await tunnels.update({
          name: args.name,
          hostId: record.id,
          type: args.type,
          listenHost: args.listenHost,
          listenPort: args.listenPort,
          targetHost: args.targetHost,
          targetPort: args.targetPort,
          autoStart: args.autoStart === true,
          publicBindConfirmed: args.allowPublicBind === true,
        });
        receipt(`tunnel ${created.name} defined (${created.type} via ${record.name})${created.restarted ? ' — restarted with new spec' : ''}`);
        if (args.start === true) {
          const started = await tunnels.start(created.id);
          return { ...started, warnings: created.warnings };
        }
        return created;
      },
    });
  }

  // ---- /ssh command ----------------------------------------------------------
  if (ctx.commands && typeof ctx.commands.register === 'function') {
    ctx.commands.register({
      name: 'ssh',
      description: 'SSH hosts, offloaded jobs, tunnels, workspace mounts, remote workspaces: status, hosts, jobs, tunnels, tunnel start|stop <name>, test <name>, workspace <name> [mount|unmount|remount|status], ws [list|create <name> <host> <remotePath>|use <name>|remove <name>]',
      input: { hint: '[status|hosts|jobs|tunnels|tunnel start|stop <name>|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create <name> <host> <remotePath>|use <name>|remove <name>]]' },
      async handler(invocation) {
        const tokens = String(invocation.rawInput ?? '').trim().split(/\s+/).filter(Boolean);
        const [sub = 'status', arg, arg2, arg3, arg4] = tokens;
        try {
          switch (sub) {
            case 'status': {
              const hosts = store.listHosts();
              const jobs = store.listJobs();
              return {
                kind: 'success',
                text: [
                  `dsh-ssh: ${config.enabled ? 'ON' : 'OFF'} · data ${store.dataDir}`,
                  `hosts: ${hosts.length} (${hosts.filter((h) => h.enabled).length} enabled)`,
                  `jobs known: ${jobs.length} (${jobs.filter((j) => j.status === 'running').length} last-seen running)`,
                  `tunnels: ${tunnels.list().map((t) => `${t.name} [${t.state}] ${t.endpoint}`).join(', ') || '(none)'}`,
                  `remote workspaces: ${remoteWs.list().map((w) => `${w.active ? '*' : ''}${w.name} (${w.host}:${w.remotePath})`).join(', ') || '(none)'}`,
                  'add workspace: Add workspace -> Select Workspace Directory -> Remote tab (directoryFlow slots, priority -100, dsh-remote mechanism); on dsh 0.4 Edit project -> Add folder has the same Local/Remote dialog (Remote adds the placeholder as an extra project folder, existing folders untouched); if no Remote tab: check browser console for "[dsh-ssh] directoryFlow registered" and dsh version, or use /ssh ws create',
                  'commands: /ssh status|hosts|jobs|tunnels|tunnel start|stop <name>|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create <name> <host> <remotePath>|use <name>|remove <name>] · manage in Settings > SSH',
                ].join('\n'),
              };
            }
            case 'hosts': {
              const hosts = store.listHosts();
              return {
                kind: 'success',
                text: hosts.length
                  ? hosts.map((h) => `${h.enabled ? '🟢' : '⚪'} ${h.name} — ${h.username}@${h.host}:${h.port} [${h.auth}]${h.jumpChain ? ` via ${h.jumpChain.slice(0, -1).join(' -> ')}` : ''}${h.hostKeyTrusted ? ` 🔑 ${h.hostKeyFingerprint}` : ' 🔑 untrusted'}`).join('\n')
                  : 'No SSH hosts configured. Add one in Settings > SSH.',
              };
            }
            case 'jobs': {
              const jobs = store.listJobs().slice(0, 20);
              return {
                kind: 'success',
                text: jobs.length
                  ? jobs.map((j) => `${j.id} [${j.status}] ${j.host} ${j.label || j.command.slice(0, 60)} (started ${j.startedAt})`).join('\n')
                  : 'No offloaded jobs yet.',
              };
            }
            case 'tunnels': {
              const list = tunnels.list();
              return {
                kind: 'success',
                text: list.length
                  ? list.map((t) => `${t.running ? '🟢' : '⚪'} ${t.name} [${t.type}/${t.state}] ${t.endpoint} via ${t.hostName}${t.autoStart ? ' · auto-start' : ''}`).join('\n')
                  : 'No tunnels defined. Add one in Settings > SSH > Tunnels.',
              };
            }
            case 'tunnel': {
              const action = arg;
              const name = tokens.slice(2).join(' ');
              if (!['start', 'stop', 'restart'].includes(action) || !name) {
                return { kind: 'error', text: 'Usage: /ssh tunnel start|stop|restart <name>' };
              }
              const result = action === 'start' ? await tunnels.start(name)
                : action === 'stop' ? await tunnels.stop(name)
                  : await tunnels.restart(name);
              return {
                kind: 'success',
                text: `tunnel ${result.name}: ${result.state} · ${result.endpoint}${result.pid ? ` · pid ${result.pid}` : ''}`,
              };
            }
            case 'test': {
              const ref = tokens.slice(1).join(' ');
              if (!ref) return { kind: 'error', text: 'Usage: /ssh test <name|id|address>' };
              const result = await runner.testConnection(store.requireHost(ref));
              return {
                kind: result.ok ? 'success' : 'error',
                text: `${result.host}: ${result.ok ? 'OK' : 'FAILED'} (${result.durationMs}ms) ${result.detail}`,
              };
            }
            case 'workspace': {
              const rest = tokens.slice(1);
              if (!rest.length) return { kind: 'error', text: 'Usage: /ssh workspace <name|id|address> [mount|unmount|remount|status]' };
              const actions = ['mount', 'unmount', 'remount', 'status'];
              const action = rest.length > 1 && actions.includes(rest[rest.length - 1])
                ? rest[rest.length - 1] : 'status';
              const ref = (action === 'status' && !(rest.length > 1 && rest[rest.length - 1] === 'status')
                ? rest : rest.slice(0, -1)).join(' ');
              const record = store.requireHost(ref, { allowDisabled: true });
              let result;
              if (action === 'mount') result = await mount.mount(store.requireHost(ref));
              else if (action === 'unmount') result = await mount.unmount(record);
              else if (action === 'remount') result = await mount.remount(store.requireHost(ref));
              else if (action === 'status') result = await mount.status(record);
              else return { kind: 'error', text: `Unknown workspace action "${action}". Use mount|unmount|remount|status` };
              const ws = result.workspace ?? {};
              return {
                kind: 'success',
                text: [
                  `${result.host}: ${result.state} · ${result.remoteWorkspacePath ?? '(no remoteWorkspacePath)'} -> ${result.mountpoint}`,
                  `workspace: ${ws.registered ? `registered (${ws.title ?? ''})` : 'not registered'}${ws.registryAvailable === false ? ' (no workspaceRegistry in this dsh)' : ''}`,
                  ...(ws.hint ? [ws.hint] : []),
                ].join('\n'),
              };
            }
            case 'ws': {
              const action = arg ?? 'list';
              if (action === 'list') {
                const list = remoteWs.list();
                return {
                  kind: 'success',
                  text: list.length
                    ? list.map((w) => `${w.active ? '* ' : '  '}${w.name} — ${w.host}:${w.remotePath} (local placeholder ${w.localDir})`).join('\n')
                    : 'No remote workspaces. Create: /ssh ws create <name> <host> <remotePath> or Settings > SSH.',
                };
              }
              if (action === 'create') {
                if (tokens.length < 5) return { kind: 'error', text: 'Usage: /ssh ws create <name> <host> <remotePath>' };
                const created = await remoteWs.create({
                  name: arg2,
                  host: tokens.slice(3, -1).join(' '),
                  remotePath: tokens[tokens.length - 1],
                });
                return {
                  kind: 'success',
                  text: [
                    `remote workspace "${created.name}" -> ${created.host}:${created.remotePath} (active)`,
                    `local placeholder: ${created.registration.localDir}${created.registration.registered ? ' · registered as dsh workspace' : ''}`,
                    ...(created.registration.hint ? [created.registration.hint] : []),
                    'Open that workspace in dsh, or just use ssh_ws_* tools (they default to the active workspace).',
                  ].join('\n'),
                };
              }
              if (action === 'use') {
                if (!arg2) return { kind: 'error', text: 'Usage: /ssh ws use <name>' };
                const used = store.setActiveWorkspace(arg2);
                return { kind: 'success', text: `active remote workspace: ${used.name} (${used.host}:${used.remotePath})` };
              }
              if (action === 'remove') {
                if (!arg2) return { kind: 'error', text: 'Usage: /ssh ws remove <name>' };
                const removed = await remoteWs.remove(arg2);
                return { kind: 'success', text: `removed remote workspace "${removed.deleted}" (remote files untouched)` };
              }
              return { kind: 'error', text: `Unknown ws action "${action}". Use list|create|use|remove` };
            }
            default:
              return { kind: 'error', text: `Unknown subcommand "${sub}". Use /ssh status|hosts|jobs|tunnels|tunnel start|stop <name>|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create|use|remove]` };
          }
        } catch (error) {
          return { kind: 'error', text: `Error: ${error?.message ?? error}` };
        }
      },
    });
  }

  // ---- prompt guide ------------------------------------------------------------
  const registerPrompt = (systemPrompt) => {
    if (!systemPrompt || typeof systemPrompt.section !== 'function') return;
    try {
      systemPrompt.section({
        name: 'dsh-ssh:guide',
        order: 1650,
        interpolate: false,
        text: GUIDE,
        retirement: 'The SSH offload instructions no longer apply.',
      });
      // Session-aware binding note (same seam dsh-remote uses: section
      // text as a function of promptContext.agent.session.header.cwd).
      // Hosts that only accept static text throw here — caught, guide
      // above still applies and tools resolve binding themselves.
      try {
        systemPrompt.section({
          name: 'dsh-ssh:remote-workspace',
          order: 1651,
          interpolate: false,
          text: (promptContext) => {
            const cwd = promptContext?.agent?.session?.header?.cwd;
            const ws = cwd ? remoteWs.resolveFromCwd(String(cwd)) : undefined;
            if (!ws) return '';
            return [
              `## Remote workspace (dsh-ssh): ${ws.name} = ${ws.host}:${ws.remotePath}`,
              'This session is bound to that remote directory. Files live ONLY on the remote host; the local workspace dir is an empty placeholder. Use ssh_ws_list / ssh_ws_read / ssh_ws_write / ssh_ws_edit / ssh_ws_search with workspace-relative paths, ssh_ws_exec for short commands, ssh_ws_job_start for builds/tests/heavy work. Local file tools and local shell do NOT see or save remote files.',
            ].join('\n');
          },
          retirement: 'The remote workspace binding no longer applies.',
        });
      } catch { /* static-text-only host */ }
    } catch (error) {
      logger?.warn?.(`dsh-ssh: guide section failed: ${error?.message ?? error}`);
    }
  };

  // ---- settings routes -----------------------------------------------------------
  const registeredWebServers = new WeakSet();
  const registerRoutes = (webServer, scoped = ctx) => {
    if (!webServer || typeof webServer.register !== 'function') return;
    if (registeredWebServers.has(webServer)) return;
    registeredWebServers.add(webServer);
    const routes = createSshRoutes({ store, runner, mount, remoteWs, tunnels, logger, config });
    const registerAll = () => {
      const disposers = [];
      try {
        for (const route of routes) disposers.push(webServer.register(route));
      } catch (error) {
        for (const dispose of disposers) { try { dispose?.(); } catch { /* partial */ } }
        logger?.warn?.(`dsh-ssh: settings routes unavailable (${error?.message ?? error})`);
        return () => {};
      }
      return () => {
        for (const dispose of disposers) { try { dispose?.(); } catch { /* gone */ } }
      };
    };
    if (typeof scoped.effect === 'function') scoped.effect(registerAll, 'dsh-ssh: settings routes');
    else registerAll();
  };
  registerRoutes(optionalService('webServer'));
  registerPrompt(optionalService('systemPrompt'));

  if (typeof ctx.inject === 'function') {
    ctx.inject(['profileContext'], (scoped) => adoptProfile(scoped.profileContext));
    ctx.inject(['webServer'], (scoped) => registerRoutes(scoped.webServer, scoped));
    ctx.inject(['systemPrompt'], (scoped) => registerPrompt(scoped.systemPrompt));
    ctx.inject(['workspaceRegistry'], () => {
      // Registry arrived after startup mounts: (re)register mounted ones.
      mount.autoMountAll(store.listHostRecords()).catch(() => {});
      remoteWs.registerAll().catch(() => {});
    });
    ctx.inject(['settings'], (scoped) => {
      // Own Settings tab ships with the plugin; suppress the auto page.
      if (scoped.settings && typeof scoped.settings.configure === 'function') {
        scoped.effect(() => scoped.settings.configure({ auto: false }, ctx.fiber));
      }
    });
  }

  receipt(`loaded (enabled=${config.enabled}, hosts=${store.listHosts().length}, data=${store.dataDir})`);
  if (config.enabled) {
    // Async auto-mount; failures logged inside, never fatal to startup.
    mount.autoMountAll(store.listHostRecords()).catch((error) => {
      logger?.warn?.(`dsh-ssh: auto-mount failed: ${error?.message ?? error}`);
    });
    remoteWs.registerAll().catch((error) => {
      logger?.warn?.(`dsh-ssh: remote workspace registration failed: ${error?.message ?? error}`);
    });
    tunnels.startAuto().catch((error) => {
      logger?.warn?.(`dsh-ssh: tunnel auto-start failed: ${error?.message ?? error}`);
    });
  }
  return rt;
}

export const __internals = { normalizeConfig, Store, SshRunner, MountManager, RemoteWorkspaceManager, TunnelManager, createSshRoutes, redactHost, hostAliases, GUIDE };
