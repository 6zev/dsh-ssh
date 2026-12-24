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
import { Store, redactHost } from './store.js';
import { SshRunner } from './ssh.js';
import { createSshRoutes } from './routes.js';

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
});

const GUIDE = [
  'SSH offload (dsh-ssh): configured remote hosts are available via ssh_hosts / ssh_exec / ssh_job_start / ssh_job_status / ssh_job_logs / ssh_job_kill / ssh_upload / ssh_download.',
  'Prefer offloading heavy or long-running work (builds, downloads, training, long test suites, anything likely > ~1 minute) to a remote host with ssh_job_start instead of blocking on the dsh host; poll with ssh_job_status and read ssh_job_logs instead of waiting inline.',
  'Use ssh_exec only for short commands. Pick hosts by tags/notes from ssh_hosts; if no host fits or all are disabled, say so instead of guessing. Never ask for or print SSH credentials — auth is configured by the user in Settings > SSH.',
].join('\n');

const textOutput = {
  schema: { type: 'object' },
  render(args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
  },
};

export function createRuntime(pluginConfig, env = process.env) {
  const config = normalizeConfig(pluginConfig ?? {});
  const store = new Store(config, env);
  const runner = new SshRunner(store, config, env);
  return { config, store, runner };
}

export function apply(ctx, pluginConfig) {
  const logger = ctx.logger;
  const rt = createRuntime(pluginConfig);
  const optionalService = (serviceName) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(serviceName) : ctx[serviceName];
    } catch {
      return undefined;
    }
  };
  // profileContext may relocate DSH_HOME; adopt before first use.
  const adoptProfile = (profile) => {
    if (profile?.home && !pluginConfig?.dshHome && !process.env.DSH_HOME) {
      Object.assign(rt, createRuntime({ ...pluginConfig, dshHome: profile.home }));
    }
  };
  adoptProfile(optionalService('profileContext'));
  const store = new Proxy({}, { get: (_, k) => rt.store[k]?.bind?.(rt.store) ?? rt.store[k] });
  const runner = new Proxy({}, { get: (_, k) => rt.runner[k]?.bind?.(rt.runner) ?? rt.runner[k] });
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
    return { job, record: store.requireHost(job.host) };
  };

  // ---- tools ---------------------------------------------------------------
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    ctx.tools.register({
      name: 'ssh_hosts',
      description: 'List configured SSH hosts (name, host, port, username, tags, notes, enabled, defaultCwd). No credentials are ever exposed. Add/edit hosts in Settings > SSH.',
      parameters: { type: 'object', properties: {} },
      output: textOutput,
      execute: async () => ({
        hosts: store.listHosts().map((h) => ({
          name: h.name, host: h.host, port: h.port, username: h.username,
          auth: h.auth, enabled: h.enabled, tags: h.tags, notes: h.notes,
          defaultCwd: h.defaultCwd || undefined,
        })),
      }),
    });
    ctx.tools.register({
      name: 'ssh_exec',
      description: 'Run a SHORT shell command on a named SSH host and wait for it. Returns exitCode/stdout/stderr (output capped, truncation marked). For anything heavy or > ~1 minute use ssh_job_start instead.',
      parameters: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Host name from ssh_hosts' },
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
    ctx.tools.register({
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
    ctx.tools.register({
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
    ctx.tools.register({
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
    ctx.tools.register({
      name: 'ssh_job_list',
      description: 'List known offloaded jobs (newest first), optionally filtered by host. Status is as last recorded; use ssh_job_status for a live check.',
      parameters: {
        type: 'object',
        properties: { host: { type: 'string' } },
      },
      output: textOutput,
      execute: async (args = {}) => ({ jobs: store.listJobs(args.host) }),
    });
    ctx.tools.register({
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
    ctx.tools.register({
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
    ctx.tools.register({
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
  }

  // ---- /ssh command ----------------------------------------------------------
  if (ctx.commands && typeof ctx.commands.register === 'function') {
    ctx.commands.register({
      name: 'ssh',
      description: 'SSH hosts and offloaded jobs: status, hosts, jobs, test <name>',
      input: { hint: '[status|hosts|jobs|test <name>]' },
      async handler(invocation) {
        const [sub = 'status', arg] = String(invocation.rawInput ?? '').trim().split(/\s+/).filter(Boolean);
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
                  'commands: /ssh status|hosts|jobs|test <name> · manage hosts in Settings > SSH',
                ].join('\n'),
              };
            }
            case 'hosts': {
              const hosts = store.listHosts();
              return {
                kind: 'success',
                text: hosts.length
                  ? hosts.map((h) => `${h.enabled ? '🟢' : '⚪'} ${h.name} — ${h.username}@${h.host}:${h.port} [${h.auth}]${h.tags.length ? ` (${h.tags.join(', ')})` : ''}`).join('\n')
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
            case 'test': {
              if (!arg) return { kind: 'error', text: 'Usage: /ssh test <name>' };
              const result = await runner.testConnection(store.requireHost(arg));
              return {
                kind: result.ok ? 'success' : 'error',
                text: `${result.host}: ${result.ok ? 'OK' : 'FAILED'} (${result.durationMs}ms) ${result.detail}`,
              };
            }
            default:
              return { kind: 'error', text: `Unknown subcommand "${sub}". Use /ssh status|hosts|jobs|test <name>` };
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
    const routes = createSshRoutes({ store, runner, logger });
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
    ctx.inject(['settings'], (scoped) => {
      // Own Settings tab ships with the plugin; suppress the auto page.
      if (scoped.settings && typeof scoped.settings.configure === 'function') {
        scoped.effect(() => scoped.settings.configure({ auto: false }, ctx.fiber));
      }
    });
  }

  receipt(`loaded (enabled=${config.enabled}, hosts=${store.listHosts().length}, data=${store.dataDir})`);
  return rt;
}

export const __internals = { normalizeConfig, Store, SshRunner, createSshRoutes, redactHost, GUIDE };
