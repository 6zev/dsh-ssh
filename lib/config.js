// Plugin config normalization. Hosts themselves live in the store
// ($DSH_HOME/ssh/hosts.json), not in plugin config — config only holds
// global guardrails editable via the settings namespace.
export const DEFAULTS = {
  enabled: true,
  connectTimeoutSeconds: 10,
  defaultTimeoutSeconds: 120,
  maxTimeoutSeconds: 3600,
  maxOutputBytes: 65536,
  maxTransferBytes: 512 * 1024 * 1024,
  strictHostKeyChecking: 'accept-new', // accept-new | yes | no
  connectionReuse: true,
  remoteJobDir: '.dsh-ssh/jobs', // relative to remote $HOME
  dshHome: undefined,
  dataDir: undefined,
  sshBinary: undefined, // tests point this at a stub
  scpBinary: undefined,
  sshfsBinary: undefined, // workspace mounts (lib/mount.js)
  fusermountBinary: undefined,
  umountBinary: undefined,
  mountBinary: undefined,
  procMountsFile: undefined, // tests point this at a fixture
  unregisterWorkspaceOnUnmount: false, // default keep registration (sessions stay grouped)
  maxWorkspaceFileBytes: 1024 * 1024, // ssh_ws_read/write/edit cap per file
  workspaceIgnoreDirs: ['.git', 'node_modules', '.venv', '__pycache__', 'dist', 'build', 'target', '.next', '.cache', 'vendor'],
};

const HOST_KEY_POLICIES = ['accept-new', 'yes', 'no'];

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeConfig(raw = {}) {
  const cfg = { ...DEFAULTS };
  if (raw && typeof raw === 'object') {
    if (typeof raw.enabled === 'boolean') cfg.enabled = raw.enabled;
    cfg.connectTimeoutSeconds = clampInt(raw.connectTimeoutSeconds, DEFAULTS.connectTimeoutSeconds, 1, 120);
    cfg.defaultTimeoutSeconds = clampInt(raw.defaultTimeoutSeconds, DEFAULTS.defaultTimeoutSeconds, 1, 86400);
    cfg.maxTimeoutSeconds = clampInt(raw.maxTimeoutSeconds, DEFAULTS.maxTimeoutSeconds, 10, 86400);
    cfg.maxOutputBytes = clampInt(raw.maxOutputBytes, DEFAULTS.maxOutputBytes, 1024, 4 * 1024 * 1024);
    cfg.maxTransferBytes = clampInt(raw.maxTransferBytes, DEFAULTS.maxTransferBytes, 1024, 64 * 1024 * 1024 * 1024);
    cfg.maxWorkspaceFileBytes = clampInt(raw.maxWorkspaceFileBytes, DEFAULTS.maxWorkspaceFileBytes, 1024, 64 * 1024 * 1024);
    if (Array.isArray(raw.workspaceIgnoreDirs)) {
      cfg.workspaceIgnoreDirs = raw.workspaceIgnoreDirs
        .map((d) => String(d).trim()).filter((d) => /^[A-Za-z0-9._-]+$/.test(d)).slice(0, 40);
    }
    if (HOST_KEY_POLICIES.includes(raw.strictHostKeyChecking)) {
      cfg.strictHostKeyChecking = raw.strictHostKeyChecking;
    }
    if (typeof raw.connectionReuse === 'boolean') cfg.connectionReuse = raw.connectionReuse;
    if (typeof raw.unregisterWorkspaceOnUnmount === 'boolean') {
      cfg.unregisterWorkspaceOnUnmount = raw.unregisterWorkspaceOnUnmount;
    }
    if (typeof raw.remoteJobDir === 'string' && /^[A-Za-z0-9._/-]+$/.test(raw.remoteJobDir)
      && !raw.remoteJobDir.includes('..')) {
      cfg.remoteJobDir = raw.remoteJobDir.replace(/^\/+/, '');
    }
    for (const key of ['dshHome', 'dataDir', 'sshBinary', 'scpBinary', 'sshfsBinary', 'fusermountBinary', 'umountBinary', 'mountBinary', 'procMountsFile']) {
      if (typeof raw[key] === 'string' && raw[key].trim()) cfg[key] = raw[key].trim();
    }
  }
  if (cfg.defaultTimeoutSeconds > cfg.maxTimeoutSeconds) {
    cfg.defaultTimeoutSeconds = cfg.maxTimeoutSeconds;
  }
  return cfg;
}
