/**
 * client.js — browser half: the "SSH" Settings section (host cards,
 * jobs panel, remote-workspace manage list, import/export) plus a
 * directory-flow occupant (priority -100, dsh-remote mechanism) that
 * adds a Remote tab to "Select Workspace Directory".
 * Served as-is through package.json `dsh.client`. Host CRUD + actions
 * go through the host plugin's same-origin-guarded routes; secrets are
 * write-only from here. Styling uses host --dsw-* theme variables with
 * neutral fallbacks, so it follows light/dark automatically.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    const React = require('react');
    const h = React.createElement;

    const LOCALE_NS = 'dsh-ssh';
    const SECTION_ID = 'ssh';

    const en = {
      nav: 'SSH',
      title: 'SSH hosts',
      intro: 'Hosts the agent can reach over SSH to offload heavy or long-running work. Prefer key or agent auth; passwords and pasted keys are stored on the dsh host (0600) and never shown to the model.',
      add: 'Add host',
      edit: 'Edit',
      remove: 'Delete',
      save: 'Save',
      cancel: 'Cancel',
      test: 'Test',
      testAll: 'Test all',
      testing: 'Testing…',
      enabled: 'Enabled',
      disabled: 'Disabled',
      duplicate: 'Duplicate',
      quickExec: 'Quick exec',
      run: 'Run',
      running: 'Running…',
      searchHosts: 'Search hosts by name, address, notes…',
      name: 'Name (any label, e.g. US 6-8 (107.175.127.199))',
      host: 'Host / IP',
      port: 'Port',
      username: 'Username',
      auth: 'Auth method',
      authAgent: 'SSH agent / default keys',
      authKeyPath: 'Private key file path (on dsh host)',
      authKeyPaste: 'Paste private key',
      authPassword: 'Password',
      keyPath: 'Key path, e.g. ~/.ssh/id_ed25519',
      keyPaste: 'Private key (stored 0600; leave empty to keep existing)',
      password: 'Password (leave empty to keep existing)',
      remoteDir: 'Remote directory (default cwd + SSHFS source, e.g. ~/project or /srv/app)',
      notes: 'Notes for the agent (e.g. 8 cores, docker available)',
      sshfsAdvanced: 'SSHFS mount (advanced)',
      fingerprint: 'Host key {fingerprint}',
      fingerprintUntrusted: 'Host key not trusted yet — Test to confirm its fingerprint',
      trustKey: 'Trust host key',
      resetKey: 'Reset host key',
      confirmTrust: 'Trust this host key for {name}?\n\n{keyType} {fingerprint}\n\nOnly confirm if this fingerprint matches the server you expect (check via your provider console or ssh-keygen -lf on the server).',
      confirmChanged: 'WARNING: host key for {name} CHANGED.\n\nTrusted: {trusted}\nServer now presents: {current}\n\nOnly continue if the server was legitimately rebuilt/rekeyed. Trust the new key?',
      confirmReset: 'Forget the trusted host key for {name}? The next Test will ask you to confirm the fingerprint again.',
      keyTrusted: '{name}: host key trusted {fingerprint}',
      keyReset: '{name}: host key reset — Test to confirm the new fingerprint',
      hasSecret: 'secret stored',
      loading: 'Loading hosts…',
      loadFailed: 'Could not load hosts. Is the dsh-ssh host plugin running?',
      empty: 'No SSH hosts yet.',
      emptyHint: 'Add a host so the agent can offload builds, downloads and long jobs to it.',
      noMatch: 'No hosts match your search.',
      saved: 'Saved {name}.',
      deleted: 'Deleted {name}.',
      duplicated: 'Duplicated as {name}.',
      testOk: '{name}: OK — {detail}',
      testFail: '{name}: FAILED — {detail}',
      testAllDone: 'Tested {total} hosts: {ok} OK, {failed} failed, {skipped} skipped.',
      confirmDelete: 'Delete host {name}?',
      confirmDeleteRelated: 'Also removed: {parts}. Remote files are not touched; a still-running remote job process is not killed, only its record is removed.',
      relatedJobs: '{count} job record(s)',
      relatedTunnels: '{count} tunnel(s) (stopped first)',
      relatedWorkspaces: '{count} remote workspace binding(s)',
      deletedRelated: 'Deleted {name} and {parts}.',
      jobsTitle: 'Offloaded jobs',
      jobsEmpty: 'No jobs yet. The agent starts detached jobs with ssh_job_start; they show up here.',
      jobsRefresh: 'Refresh',
      jobsClear: 'Clear ({count})',
      jobsClearTitle: 'Remove job records whose host was deleted',
      jobsClearNone: 'No jobs from deleted hosts',
      confirmClearJobs: 'Remove {count} job record(s) from deleted hosts? Only the local records are removed — a process still running on the deleted host is not killed.',
      jobsCleared: 'Removed {count} job record(s) from deleted hosts.',
      jobLogs: 'Logs',
      jobKill: 'Kill',
      jobHideLogs: 'Hide logs',
      confirmKill: 'Kill job {id} on {host}?',
      workspacesTitle: 'Remote workspaces',
      workspacesHint: 'Created from Add workspace → Select Workspace Directory → Remote tab. Manage them here.',
      workspacesEmpty: 'None yet — use Add workspace and pick the Remote tab.',
      wsActive: 'active',
      wsSetActive: 'Set active',
      wsRename: 'Rename',
      wsRemove: 'Remove',
      wsOpenHint: 'Open it from the workspace list in the sidebar.',
      wsHostMissing: 'host deleted',
      wsHostDisabled: 'host disabled',
      confirmWsRemove: 'Remove remote workspace {name}? Remote files are not touched.',
      importTitle: 'Import & export',
      importSshConfig: 'Scan ~/.ssh/config',
      importSelected: 'Import selected',
      importNone: 'No importable Host entries found in {path}.',
      importMissing: 'No file at {path}.',
      exportHosts: 'Export hosts JSON',
      importHosts: 'Import hosts JSON',
      importPaste: 'Paste exported JSON here, then Import. Secrets are never exported; password/pasted-key hosts need their secret re-entered.',
      importDone: 'Import: {created} created, {updated} updated, {skipped} skipped.',
      alreadyExists: 'already exists — will update',
      autoMount: 'Auto-mount workspace on dsh startup',
      readOnly: 'Mount read-only',
      mount: 'Mount workspace',
      unmount: 'Unmount',
      remount: 'Remount',
      wsMounted: 'workspace mounted at {path}',
      wsStale: 'workspace mount STALE at {path} — remount',
      wsNotMounted: 'workspace not mounted ({path})',
      wsRegistered: 'registered as dsh workspace',
      wsNotRegistered: 'not registered as dsh workspace',
      wsNoRegistry: 'this dsh has no workspaceRegistry — add the path as a workspace manually',
      wsName: 'Workspace name (e.g. demo)',
      wsHost: 'Host',
      wsPath: 'Remote directory (e.g. ~/project or /srv/app)',
      parentDir: '⬆ parent',
      pickerTitle: 'Select Workspace Directory',
      tabLocal: 'Local',
      tabRemote: 'Remote',
      localIntro: 'Pick a folder on this machine.',
      localPath: 'Local directory',
      localOpen: 'Open this folder',
      pickerIntro: 'Pick an SSH host and a folder on it. The workspace binds to that host + folder; files stay on the remote.',
      pickerNoHosts: 'No enabled SSH hosts yet. Add one in Settings > SSH first, then come back here.',
      pickerCreate: 'Add remote workspace',
      pickerBrowse: 'Browse',
      pickerClose: 'Close',
      recentFolders: 'Recent',
      favoriteFolders: 'Favorites',
      favoriteAdd: '☆ Favorite this folder',
      favoriteRemove: '★ Favorited',
      pickerCancel: 'Cancel',
      pickerOpen: 'Open',
      pickerHome: 'Home',
      pickerEditPath: 'Edit path',
      pickerLoading: 'Loading…',
      pickerTruncated: 'Showing the first part of this folder only.',
      pickerShowHidden: 'Show hidden',
      pickerNoSubfolders: 'No subfolders',
      pickerCurrent: 'Selected folder: {path}',
      pickerEnterFolder: 'Select folder {name}',
      pickerRefresh: 'Refresh',
      pickerRetry: 'Retry',
      newFolder: 'New folder',
      folderName: 'Folder name',
      untitledFolder: 'Untitled folder',
      createIn: 'Create in {name}',
      create: 'Create',
      cloneRepo: 'Clone repository',
      cloneTitle: 'Clone repository',
      cloneIn: 'Clone into {name}',
      cloneUrl: 'Repository URL',
      cloneUrlHint: 'https://github.com/owner/repo.git or git@github.com:owner/repo.git — uses this machine\'s git credentials / SSH keys; tokens in the URL are stripped, never stored.',
      cloneFolder: 'Folder name',
      cloneBranch: 'Branch (optional)',
      cloneShallow: 'Shallow clone (--depth 1)',
      cloneStart: 'Clone',
      cloneCancel: 'Cancel clone',
      cloneCleanupRetry: 'Remove partial folder & retry',
      cloneRunning: 'Cloning…',
      cloneDone: 'Clone finished.',
      cloneCredWarn: 'This URL contains credentials — they will be stripped and not stored. Authentication uses the configured git credentials / SSH keys instead.',
      lastChecked: 'checked {when}',
      neverChecked: 'not tested yet',
      latency: '{ms} ms',
      counts: '{workspaces} workspaces · {running} running jobs',
      jumpHost: 'Jump host (ProxyJump, optional)',
      jumpNone: 'Direct connection (no jump)',
      jumpHint: 'Connect through this host first. Chains are allowed; every hop must be fingerprint-trusted.',
      viaChain: 'via {chain}',
      addTunnel: 'Tunnel',
      tunnelsTitle: 'SSH tunnels',
      tunnelsHint: 'Local (-L), remote (-R) and dynamic SOCKS5 (-D) forwards, managed as ssh -N processes. They honour ProxyJump and host-key trust, restart on crash, and auto-start on dsh startup when enabled.',
      tunnelsEmpty: 'No tunnels yet. Add one to reach a service on or behind a remote host.',
      tunnelAdd: 'Add tunnel',
      tunnelEdit: 'Edit tunnel',
      tunnelName: 'Tunnel name (e.g. pg-via-vps)',
      tunnelHost: 'Via host',
      tunnelType: 'Type',
      tunnelLocal: 'Local (-L): listen here → target via remote',
      tunnelRemote: 'Remote (-R): listen on remote → target from here',
      tunnelDynamic: 'Dynamic (-D): SOCKS5 proxy here',
      listenHost: 'Listen host',
      listenPort: 'Listen port (0 = auto-pick)',
      targetHost: 'Target host (as seen from the far side)',
      targetPort: 'Target port',
      autoStart: 'Auto-start on dsh startup',
      publicBind: 'I understand this listen address is reachable from the network',
      publicBindWarn: 'Non-loopback listen address: anyone who can reach it can use this tunnel.',
      tunnelStart: 'Start',
      tunnelStop: 'Stop',
      tunnelRestart: 'Restart',
      tunnelLogs: 'Logs',
      tunnelCopy: 'Copy endpoint',
      tunnelCopied: 'Copied {endpoint}',
      confirmTunnelDelete: 'Delete tunnel {name}?',
      tunnelSaved: 'Saved tunnel {name}.',
      tunnelRestarted: 'Saved tunnel {name} — restarted with the new spec.',
      tunnelDeleted: 'Deleted tunnel {name}.',
    };

    function fill(template, params) {
      let out = String(template ?? '');
      for (const [key, value] of Object.entries(params ?? {})) {
        out = out.split(`{${key}}`).join(String(value));
      }
      return out;
    }
    let translate = (key, params) => fill(en[key] ?? key, params);
    const t = (key, params) => translate(key, params);

    async function fetchJson(url, options) {
      const response = await fetch(url, {
        ...options,
        headers: { accept: 'application/json', 'content-type': 'application/json', ...(options?.headers ?? {}) },
      });
      let payload;
      try { payload = await response.json(); } catch { payload = undefined; }
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`);
      }
      return payload;
    }

    // Host theme variables (--dsw-*) with neutral fallbacks.
    const V = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      secondary: 'var(--dsw-alias-label-secondary, inherit)',
      tertiary: 'var(--dsw-alias-label-tertiary, inherit)',
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.3))',
      borderStrong: 'var(--dsw-alias-border-l3, rgba(127,127,127,0.45))',
      surface: 'var(--dsw-alias-bg-layer-1, transparent)',
      surface2: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.08))',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12))',
      accent: 'var(--dsw-alias-state-business-primary, #4c8dff)',
      success: 'var(--dsw-alias-state-success-primary, #2ea043)',
      error: 'var(--dsw-alias-state-error-primary, #d64545)',
      warn: 'var(--dsw-alias-state-warn-primary, #d9930d)',
      radius: 'var(--dsw-radius-md, 10px)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
    };
    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: 14, color: V.text, maxWidth: 860 },
      title: { fontSize: 17, fontWeight: 650, margin: 0, letterSpacing: '-0.01em' },
      sectionTitle: { fontSize: 14, fontWeight: 650, margin: '6px 0 0' },
      intro: { color: V.secondary, margin: 0, lineHeight: 1.55, fontSize: 13 },
      card: {
        border: `1px solid ${V.border}`, borderRadius: V.radius, background: V.surface,
        padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 7,
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      grow: { flex: 1, minWidth: 140 },
      muted: { color: V.tertiary, fontSize: 12, lineHeight: 1.5 },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 },
      button: {
        padding: '5px 11px', borderRadius: V.radiusSm, cursor: 'pointer', font: 'inherit',
        fontSize: 13, border: `1px solid ${V.borderStrong}`, background: 'transparent',
        color: V.text, whiteSpace: 'nowrap',
      },
      primary: {
        padding: '6px 14px', borderRadius: V.radiusSm, cursor: 'pointer', font: 'inherit',
        fontSize: 13, fontWeight: 600, border: `1px solid ${V.accent}`,
        background: V.accent, color: '#fff', whiteSpace: 'nowrap',
      },
      danger: { color: V.error },
      input: {
        padding: '7px 10px', borderRadius: V.radiusSm, font: 'inherit', fontSize: 13,
        color: V.text, border: `1px solid ${V.borderStrong}`,
        background: 'var(--dsw-alias-bg-base, transparent)', width: '100%', boxSizing: 'border-box',
      },
      label: { fontSize: 12, color: V.secondary, display: 'block', marginBottom: 3, fontWeight: 550 },
      fieldError: { fontSize: 12, color: V.error, marginTop: 3 },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 },
      badge: {
        fontSize: 11, fontWeight: 600, padding: '1px 7px', borderRadius: 999,
        border: `1px solid ${V.border}`, color: V.secondary, whiteSpace: 'nowrap',
      },
      dot: (color) => ({
        width: 9, height: 9, borderRadius: '50%', background: color, flex: 'none',
        boxShadow: `0 0 0 3px color-mix(in srgb, ${color} 18%, transparent)`,
      }),
      toast: (kind) => ({
        border: `1px solid ${kind === 'error' ? V.error : kind === 'warn' ? V.warn : V.success}`,
        borderRadius: V.radiusSm, padding: '8px 12px', fontSize: 13, lineHeight: 1.5,
        background: V.surface2, color: V.text,
      }),
      empty: {
        border: `1px dashed ${V.borderStrong}`, borderRadius: V.radius,
        padding: '22px 16px', textAlign: 'center', display: 'flex',
        flexDirection: 'column', gap: 8, alignItems: 'center',
      },
      output: {
        ...{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 },
        background: 'var(--dsw-alias-markdown-code-block, rgba(127,127,127,0.1))',
        border: `1px solid ${V.border}`, borderRadius: V.radiusSm,
        padding: '8px 10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        maxHeight: 220, overflowY: 'auto', margin: 0,
      },
      chip: {
        padding: '3px 10px', borderRadius: 999, cursor: 'pointer', font: 'inherit',
        fontSize: 12, border: `1px solid ${V.border}`, background: V.surface2, color: V.text,
        maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
    };

    // Hover/focus polish that inline styles cannot express.
    const STYLE_TEXT = [
      '.dsh-ssh-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.dsh-ssh-btn:disabled{opacity:.5;cursor:default}',
      '.dsh-ssh-card{transition:border-color .15s ease}',
      '.dsh-ssh-card:hover{border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.45))}',
      '.dsh-ssh-input:focus{outline:2px solid var(--dsw-focus-ring-color,rgba(76,141,255,.6));outline-offset:0}',
      '.dsh-ssh-dir:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.dsh-ssh-crumb:hover:not(:disabled){color:var(--dsw-alias-label-primary,inherit)}',
      '.dsh-ssh-dir:focus-visible,.dsh-ssh-crumb:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,rgba(76,141,255,.6));outline-offset:-2px}',
      '@keyframes dsh-ssh-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '@keyframes dsh-ssh-spin{to{transform:rotate(360deg)}}',
      '.dsh-ssh-spinner{display:inline-block;width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));border-top-color:var(--dsw-alias-label-secondary,#888);animation:dsh-ssh-spin .7s linear infinite}',
      // Tree indent: --dsh-ssh-depth set per row (capped in JS),
      // guides are per-level vertical lines via --i.
      '.dsh-ssh-dir{padding-left:calc(4px + var(--dsh-ssh-depth,0)*14px)!important}',
      '.dsh-ssh-guide{position:absolute;top:0;bottom:0;width:0;border-left:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));left:calc(11px + var(--i,0)*14px);pointer-events:none}',
      '.dsh-ssh-pulse{animation:dsh-ssh-pulse 1.2s ease-in-out infinite}',
      // Picker responsive: narrow screens stack title above the
      // Local/Remote segmented control (no truncated title), shrink
      // paddings, and let footer actions wrap full-width rows.
      '@media (max-width:640px){'
        + '.dsh-ssh-picker-dialog{width:calc(100vw - 24px)!important;height:min(92dvh,640px)!important}'
        + '.dsh-ssh-picker-header{padding:14px 16px 8px!important}'
        + '.dsh-ssh-picker-titlerow{flex-wrap:wrap!important}'
        + '.dsh-ssh-picker-title{flex:1 1 100%!important;white-space:normal!important;overflow:visible!important}'
        + '.dsh-ssh-picker-content{padding:12px 12px 12px 16px!important}'
        + '.dsh-ssh-picker-footer{padding:12px 16px!important}'
        + '.dsh-ssh-picker-hostbar{padding:10px 16px 0!important}'
        + '.dsh-ssh-dir{padding-left:calc(4px + var(--dsh-ssh-depth,0)*10px)!important}'
        + '.dsh-ssh-guide{left:calc(9px + var(--i,0)*10px)}'
        + '}',
      // Touch: rows and picker buttons get >=40px targets. The tree
      // chevron glyph stays 16px visually but its hit box grows to
      // 40x40 (negative margins keep the row layout unchanged), so a
      // mis-tap no longer lands on the row and retargets the folder.
      '@media (pointer:coarse){'
        + '.dsh-ssh-dir{min-height:40px!important}'
        + '.dsh-ssh-chevron{width:40px!important;height:40px!important;margin:-12px!important}'
        + '.dsh-ssh-picker-footer button,.dsh-ssh-picker-segment{min-height:40px!important}'
        + '.dsh-ssh-crumb{min-height:32px!important;padding:4px 2px!important}'
        + '}',
    ].join('\n');
    function ensureStyles() {
      try {
        if (typeof document === 'undefined') return;
        if (document.getElementById('dsh-ssh-styles')) return;
        const el = document.createElement('style');
        el.id = 'dsh-ssh-styles';
        el.textContent = STYLE_TEXT;
        document.head.appendChild(el);
      } catch { /* cosmetic only */ }
    }

    const btn = (props, label) => h('button', {
      type: 'button', className: 'dsh-ssh-btn', ...props,
      style: { ...styles.button, ...(props?.style ?? {}) },
    }, label);

    function relativeTime(iso) {
      const then = Date.parse(iso ?? '');
      if (!Number.isFinite(then)) return '';
      const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
      if (seconds < 60) return 'just now';
      if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
      if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
      return `${Math.round(seconds / 86400)}d ago`;
    }
    /** "2 job record(s), 1 tunnel(s)…" for delete confirm/toast. */
    function relatedParts(counts) {
      const parts = [];
      if (counts?.jobs) parts.push(t('relatedJobs', { count: counts.jobs }));
      if (counts?.tunnels) parts.push(t('relatedTunnels', { count: counts.tunnels }));
      if (counts?.workspaces) parts.push(t('relatedWorkspaces', { count: counts.workspaces }));
      return parts.join(', ');
    }
    function shortFingerprint(fp) {
      const text = String(fp ?? '');
      return text.length > 26 ? `${text.slice(0, 26)}…` : text;
    }
    const AUTH_LABEL = {
      agent: 'agent keys', keyPath: 'key file', keyPaste: 'pasted key', password: 'password',
    };
    function hostStatus(host) {
      if (!host.enabled) return { color: V.tertiary, label: t('disabled') };
      if (!host.hostKeyTrusted) return { color: V.warn, label: 'untrusted key' };
      if (host.lastTestOk === false) return { color: V.error, label: 'last test failed' };
      if (host.lastTestOk === true) return { color: V.success, label: 'healthy' };
      return { color: V.accent, label: 'trusted' };
    }
    function filterHosts(hosts, query) {
      const q = String(query ?? '').trim().toLowerCase();
      if (!q) return hosts;
      return hosts.filter((host) => [host.name, host.host, host.username, host.notes,
        host.remoteDir, ...(host.tags ?? [])]
        .filter(Boolean).join(' ').toLowerCase().includes(q));
    }
    function breadcrumbs(path) {
      const text = String(path ?? '');
      if (!text) return [];
      const isHome = text === '~' || text.startsWith('~/');
      const parts = text.split('/').filter(Boolean);
      const crumbs = [];
      let acc = text.startsWith('/') ? '' : (isHome ? '~' : '');
      if (text.startsWith('/')) crumbs.push({ label: '/', path: '/' });
      for (const part of parts) {
        if (part === '~') { crumbs.push({ label: '~', path: '~' }); continue; }
        acc = acc === '~' ? `~/${part}` : `${acc}/${part}`;
        crumbs.push({ label: part, path: acc });
      }
      return crumbs;
    }

    const EMPTY_FORM = {
      id: '', name: '', host: '', port: 22, username: '', auth: 'agent',
      keyPath: '', keyPaste: '', password: '', remoteDir: '', notes: '',
      autoMount: false, readOnly: false, jumpHostId: '',
    };
    const EMPTY_TUNNEL_FORM = {
      id: '', name: '', hostId: '', type: 'local', listenHost: '127.0.0.1',
      listenPort: 0, targetHost: '127.0.0.1', targetPort: '', autoStart: false,
      enabled: true, publicBindConfirmed: false,
    };
    function isLoopbackBind(host) {
      const value = String(host ?? '').toLowerCase();
      return value === 'localhost' || value === '::1' || value.startsWith('127.');
    }
    function tunnelEndpoint(tunnel) {
      const port = tunnel.actualListenPort ?? tunnel.listenPort;
      const listen = `${tunnel.listenHost}:${port === 0 ? 'auto' : port}`;
      if (tunnel.type === 'dynamic') return `SOCKS5 ${listen}`;
      return `${listen} ${tunnel.type === 'remote' ? '⇐' : '⇒'} ${tunnel.targetHost}:${tunnel.targetPort}`;
    }
    function validateTunnelForm(form) {
      const errors = {};
      if (!String(form.name ?? '').trim()) errors.name = 'Name is required';
      if (!form.hostId) errors.hostId = 'Pick a host';
      const listenPort = Number(form.listenPort);
      if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
        errors.listenPort = 'Port must be 0–65535';
      }
      if (form.type === 'remote' && listenPort === 0) {
        errors.listenPort = 'Remote tunnels need an exact port';
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/.test(String(form.listenHost ?? '').trim())) {
        errors.listenHost = 'IP or hostname, no spaces';
      }
      if (form.type !== 'dynamic') {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/.test(String(form.targetHost ?? '').trim())) {
          errors.targetHost = 'IP or hostname, no spaces';
        }
        const targetPort = Number(form.targetPort);
        if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
          errors.targetPort = 'Port must be 1–65535';
        }
      }
      if (!isLoopbackBind(form.listenHost) && form.publicBindConfirmed !== true) {
        errors.publicBindConfirmed = 'Confirm the public bind to continue';
      }
      return errors;
    }

    function Field({ label, error, children }) {
      return h('label', null, h('span', { style: styles.label }, label), children,
        error ? h('span', { style: styles.fieldError, role: 'alert' }, error) : null);
    }

    function validateForm(form, isNew) {
      const errors = {};
      if (!String(form.name ?? '').trim()) errors.name = 'Name is required';
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,253}$/.test(String(form.host ?? '').trim())) {
        errors.host = 'Hostname or IP, no spaces';
      }
      const port = Number(form.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = 'Port must be 1–65535';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(form.username ?? '').trim())) {
        errors.username = 'Username is required';
      }
      if (form.auth === 'keyPath' && !String(form.keyPath ?? '').trim()) {
        errors.keyPath = 'Key path is required';
      }
      if (isNew && form.auth === 'keyPaste' && !String(form.keyPaste ?? '').trim()) {
        errors.keyPaste = 'Paste the private key';
      }
      if (isNew && form.auth === 'password' && !form.password) {
        errors.password = 'Password is required';
      }
      const dir = String(form.remoteDir ?? '').trim();
      if (dir && !(dir === '~' || dir.startsWith('~/') || dir.startsWith('/'))) {
        errors.remoteDir = 'Must be absolute (/…) or start with ~/';
      }
      return errors;
    }

    function HostForm({ initial, hosts, onSave, onCancel, busy }) {
      const [form, setForm] = React.useState(initial);
      const [errors, setErrors] = React.useState({});
      const isNew = !initial.id;
      const set = (key) => (event) => {
        const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
        setForm((prev) => ({ ...prev, [key]: value }));
      };
      const input = (key, props = {}) => h('input', {
        className: 'dsh-ssh-input', style: styles.input,
        value: form[key] ?? '', onChange: set(key), ...props,
      });
      const submit = () => {
        const found = validateForm(form, isNew);
        setErrors(found);
        if (Object.keys(found).length === 0) onSave({ ...form, port: Number(form.port) || 22 });
      };
      return h('div', { style: styles.card, className: 'dsh-ssh-card' },
        h('strong', null, isNew ? t('add') : `${t('edit')} — ${initial.name}`),
        h('div', { style: styles.grid },
          h(Field, { label: t('name'), error: errors.name }, input('name', { autoFocus: true })),
          h(Field, { label: t('host'), error: errors.host }, input('host', { placeholder: 'vps.example.com' })),
          h(Field, { label: t('port'), error: errors.port }, input('port', { type: 'number', min: 1, max: 65535 })),
          h(Field, { label: t('username'), error: errors.username }, input('username', { placeholder: 'root' })),
          h(Field, { label: t('auth') },
            h('select', { className: 'dsh-ssh-input', style: styles.input, value: form.auth, onChange: set('auth') },
              h('option', { value: 'agent' }, t('authAgent')),
              h('option', { value: 'keyPath' }, t('authKeyPath')),
              h('option', { value: 'keyPaste' }, t('authKeyPaste')),
              h('option', { value: 'password' }, t('authPassword')))),
          h(Field, { label: t('remoteDir'), error: errors.remoteDir }, input('remoteDir', { placeholder: '~/project' })),
          h(Field, { label: t('notes') }, input('notes')),
          h(Field, { label: t('jumpHost') },
            h('select', {
              className: 'dsh-ssh-input', style: styles.input,
              value: form.jumpHostId ?? '', onChange: set('jumpHostId'),
            },
              h('option', { value: '' }, t('jumpNone')),
              (hosts ?? []).filter((other) => other.id !== initial.id)
                .map((other) => h('option', { key: other.id, value: other.id },
                  other.jumpChain
                    ? `${other.name} (via ${other.jumpChain.slice(0, -1).join(' → ')})`
                    : other.name))))),
        h('p', { style: { ...styles.muted, margin: 0 } }, t('jumpHint')),
        form.auth === 'keyPath'
          ? h(Field, { label: t('keyPath'), error: errors.keyPath }, input('keyPath')) : null,
        form.auth === 'keyPaste'
          ? h(Field, { label: t('keyPaste'), error: errors.keyPaste },
            h('textarea', {
              className: 'dsh-ssh-input',
              style: { ...styles.input, minHeight: 90, fontFamily: 'ui-monospace, monospace' },
              value: form.keyPaste, onChange: set('keyPaste'), autoComplete: 'off',
            })) : null,
        form.auth === 'password'
          ? h(Field, { label: t('password'), error: errors.password },
            input('password', { type: 'password', autoComplete: 'new-password' })) : null,
        h('details', null,
          h('summary', { style: { cursor: 'pointer', fontSize: 13, color: V.secondary } }, t('sshfsAdvanced')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6 } },
            h('label', { style: styles.row },
              h('input', { type: 'checkbox', checked: form.autoMount === true, onChange: set('autoMount') }),
              h('span', null, t('autoMount'))),
            h('label', { style: styles.row },
              h('input', { type: 'checkbox', checked: form.readOnly === true, onChange: set('readOnly') }),
              h('span', null, t('readOnly'))))),
        h('div', { style: styles.row },
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
            disabled: busy, onClick: submit,
          }, t('save')),
          btn({ disabled: busy, onClick: onCancel }, t('cancel'))));
    }

    function QuickExec({ host, notify }) {
      const [open, setOpen] = React.useState(false);
      const [command, setCommand] = React.useState('');
      const [result, setResult] = React.useState(undefined);
      const [busy, setBusy] = React.useState(false);
      const run = async () => {
        if (!command.trim()) return;
        setBusy(true); setResult(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/exec', {
            method: 'POST',
            body: JSON.stringify({ id: host.id, name: host.name, command }),
          });
          setResult(payload.result);
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      if (!open) return btn({ onClick: () => setOpen(true) }, `⌘ ${t('quickExec')}`);
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: styles.row },
          h('input', {
            className: 'dsh-ssh-input',
            style: { ...styles.input, ...styles.mono, flex: 1, minWidth: 200, width: 'auto' },
            value: command, placeholder: 'uptime && df -h ~',
            onChange: (e) => setCommand(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') run(); },
          }),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
            disabled: busy || !command.trim(), onClick: run,
          }, busy ? t('running') : t('run')),
          btn({ onClick: () => { setOpen(false); setResult(undefined); } }, t('cancel'))),
        result ? h('pre', { style: styles.output },
          `$ ${command}\n[exit ${result.exitCode ?? '—'} · ${result.durationMs} ms]\n`
          + `${result.stdout ?? ''}${result.stderr ? `\n${result.stderr}` : ''}`.trimEnd()) : null);
    }

    function HostCard({ host, ws, actions }) {
      const status = hostStatus(host);
      const counts = host.counts ?? { workspaces: 0, runningJobs: 0 };
      return h('div', { style: styles.card, className: 'dsh-ssh-card' },
        h('div', { style: styles.row },
          h('span', { style: styles.dot(status.color), title: status.label, 'aria-label': status.label }),
          h('strong', { style: { ...styles.grow, fontSize: 14, overflowWrap: 'anywhere' } }, host.name),
          h('span', { style: styles.badge }, AUTH_LABEL[host.auth] ?? host.auth),
          host.hasPassword || host.hasPastedKey
            ? h('span', { style: styles.badge }, t('hasSecret')) : null,
          !host.enabled ? h('span', { style: styles.badge }, t('disabled')) : null),
        h('div', { style: { ...styles.muted, ...styles.mono } },
          `${host.username}@${host.host}:${host.port}`
          + (host.remoteDir ? ` · ${host.remoteDir}` : '')),
        host.jumpChain
          ? h('div', { style: styles.muted },
            `⛓ ${t('viaChain', { chain: host.jumpChain.join(' → ') })}`)
          : null,
        host.notes ? h('div', { style: styles.muted }, host.notes) : null,
        h('div', { style: styles.muted },
          host.hostKeyTrusted
            ? `🔑 ${shortFingerprint(host.hostKeyFingerprint)}`
            : `🔑 ${t('fingerprintUntrusted')}`,
          ' · ',
          host.lastTestAt
            ? `${t('lastChecked', { when: relativeTime(host.lastTestAt) })}`
              + (host.lastLatencyMs != null ? ` · ${t('latency', { ms: host.lastLatencyMs })}` : '')
              + (host.lastHealth ? ` · ${host.lastHealth}` : '')
            : t('neverChecked')),
        (counts.workspaces || counts.runningJobs)
          ? h('div', { style: styles.muted },
            t('counts', { workspaces: counts.workspaces, running: counts.runningJobs }))
          : null,
        ws ? h('div', { style: styles.muted }, ws) : null,
        h('div', { style: styles.row },
          btn({
            disabled: actions.testing !== undefined, onClick: () => actions.test(host),
          }, actions.testing === (host.id ?? host.name) ? t('testing') : `⚡ ${t('test')}`),
          btn({ disabled: actions.busy, onClick: () => actions.edit(host) }, t('edit')),
          btn({ disabled: actions.busy, onClick: () => actions.duplicate(host) }, t('duplicate')),
          btn({ disabled: actions.busy, onClick: () => actions.toggle(host) },
            host.enabled ? t('enabled') : t('disabled')),
          host.hostKeyTrusted
            ? btn({ disabled: actions.busy, onClick: () => actions.resetKey(host) }, t('resetKey'))
            : btn({ disabled: actions.busy, onClick: () => actions.trustKey(host) }, t('trustKey')),
          actions.addTunnel
            ? btn({ disabled: actions.busy, onClick: () => actions.addTunnel(host) },
              `⇄ ${t('addTunnel')}`) : null,
          btn({
            disabled: actions.busy, style: styles.danger, onClick: () => actions.remove(host),
          }, t('remove'))),
        (host.remoteDir || host.remoteWorkspacePath)
          ? h('div', { style: styles.row },
            btn({ disabled: actions.wsBusy !== undefined, onClick: () => actions.workspace(host, 'mount') }, t('mount')),
            btn({ disabled: actions.wsBusy !== undefined, onClick: () => actions.workspace(host, 'unmount') }, t('unmount')),
            btn({ disabled: actions.wsBusy !== undefined, onClick: () => actions.workspace(host, 'remount') }, t('remount')))
          : null,
        host.enabled ? h(QuickExec, { host, notify: actions.notify }) : null);
    }

    function JobsPanel({ jobs, orphanedCount, onRefresh, notify }) {
      const [busy, setBusy] = React.useState(false);
      const [logs, setLogs] = React.useState({});
      // Server sends the total (panel only shows the first 50/20);
      // fall back to counting annotated rows for older payloads.
      const orphans = typeof orphanedCount === 'number'
        ? orphanedCount
        : jobs.filter((job) => job.hostDeleted).length;
      const act = async (action, job) => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/jobs', {
            method: 'POST', body: JSON.stringify({ action, id: job?.id }),
          });
          if (action === 'logs') {
            setLogs((prev) => ({ ...prev, [job.id]: payload.result?.log ?? '' }));
          } else {
            if (action === 'clear-orphaned') {
              notify('ok', t('jobsCleared', { count: payload.result?.removed ?? 0 }));
            }
            onRefresh(payload.jobs, payload.orphanedCount);
          }
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const clearOrphaned = () => {
        if (typeof window !== 'undefined' && window.confirm
          && !window.confirm(t('confirmClearJobs', { count: orphans }))) return;
        act('clear-orphaned');
      };
      const statusColor = (job) => job.status === 'running' ? V.accent
        : job.status === 'finished' && (job.exitCode ?? 0) === 0 ? V.success
          : job.status === 'killed' ? V.warn : V.error;
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: styles.row },
          h('h3', { style: { ...styles.sectionTitle, ...styles.grow } }, t('jobsTitle')),
          btn({
            disabled: busy || orphans === 0,
            style: orphans > 0 ? styles.danger : undefined,
            title: orphans > 0 ? t('jobsClearTitle') : t('jobsClearNone'),
            onClick: clearOrphaned,
          }, t('jobsClear', { count: orphans })),
          btn({ disabled: busy, onClick: () => act('refresh') }, `↻ ${t('jobsRefresh')}`)),
        jobs.length === 0
          ? h('p', { style: styles.muted }, t('jobsEmpty'))
          : h('div', { style: styles.card, className: 'dsh-ssh-card' },
            jobs.slice(0, 20).map((job) => h('div', {
              key: job.id,
              style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0' },
            },
              h('div', { style: styles.row },
                h('span', {
                  style: styles.dot(statusColor(job)),
                  className: job.status === 'running' ? 'dsh-ssh-pulse' : undefined,
                }),
                h('span', { style: { ...styles.grow, fontSize: 13, overflowWrap: 'anywhere' } },
                  job.label || String(job.command ?? '').slice(0, 80)),
                job.hostDeleted
                  ? h('span', { style: styles.badge }, t('wsHostMissing')) : null,
                h('span', { style: styles.badge }, job.status
                  + (job.exitCode != null ? ` · exit ${job.exitCode}` : ''))),
              h('div', { style: { ...styles.muted, ...styles.mono } },
                `${job.id} · ${job.host} · ${relativeTime(job.startedAt)}`
                + (job.cwd ? ` · ${job.cwd}` : '')),
              // Orphaned jobs have no host to reach: no Logs/Kill,
              // only the Clear button above removes their records.
              job.hostDeleted ? null : h('div', { style: styles.row },
                logs[job.id] !== undefined
                  ? btn({
                    onClick: () => setLogs((prev) => {
                      const next = { ...prev }; delete next[job.id]; return next;
                    }),
                  }, t('jobHideLogs'))
                  : btn({ disabled: busy, onClick: () => act('logs', job) }, t('jobLogs')),
                job.status === 'running'
                  ? btn({
                    disabled: busy, style: styles.danger,
                    onClick: () => {
                      if (typeof window === 'undefined' || !window.confirm
                        || window.confirm(t('confirmKill', { id: job.id, host: job.host }))) {
                        act('kill', job);
                      }
                    },
                  }, t('jobKill')) : null),
              logs[job.id] !== undefined
                ? h('pre', { style: styles.output }, logs[job.id] || '(empty)') : null))));
    }

    function WorkspacesPanel({ workspaces, onChange, notify }) {
      const [busy, setBusy] = React.useState(false);
      const act = async (action, ws, extra = {}) => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/remote-workspaces', {
            method: 'POST', body: JSON.stringify({ action, name: ws.name, id: ws.id, ...extra }),
          });
          onChange(payload.remoteWorkspaces ?? []);
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('h3', { style: styles.sectionTitle }, t('workspacesTitle')),
        h('p', { style: styles.muted }, t('workspacesHint')),
        workspaces.length === 0
          ? h('p', { style: styles.muted }, t('workspacesEmpty'))
          : workspaces.map((ws) => h('div', {
            key: ws.id, style: styles.card, className: 'dsh-ssh-card',
          },
            h('div', { style: styles.row },
              h('span', { style: styles.dot(ws.hostKnown === false ? V.error : ws.active ? V.success : V.accent) }),
              h('strong', { style: { ...styles.grow, fontSize: 13 } }, ws.name),
              ws.active ? h('span', { style: styles.badge }, t('wsActive')) : null,
              ws.hostKnown === false ? h('span', { style: styles.badge }, t('wsHostMissing')) : null,
              ws.hostEnabled === false && ws.hostKnown !== false
                ? h('span', { style: styles.badge }, t('wsHostDisabled')) : null),
            h('div', { style: { ...styles.muted, ...styles.mono } },
              `${ws.host}:${ws.remotePath}`),
            h('div', { style: styles.muted }, t('wsOpenHint')),
            h('div', { style: styles.row },
              !ws.active
                ? btn({ disabled: busy, onClick: () => act('use', ws) }, t('wsSetActive')) : null,
              btn({
                disabled: busy,
                onClick: () => {
                  const next = typeof window !== 'undefined' && window.prompt
                    ? window.prompt(t('wsRename'), ws.name) : null;
                  if (next && next.trim() && next.trim() !== ws.name) {
                    act('rename', ws, { newName: next.trim() });
                  }
                },
              }, t('wsRename')),
              btn({
                disabled: busy, style: styles.danger,
                onClick: () => {
                  if (typeof window === 'undefined' || !window.confirm
                    || window.confirm(t('confirmWsRemove', { name: ws.name }))) act('remove', ws);
                },
              }, t('wsRemove'))))));
    }


    function TunnelForm({ initial, hosts, onSave, onCancel, busy }) {
      const [form, setForm] = React.useState(initial);
      const [errors, setErrors] = React.useState({});
      const set = (key) => (event) => {
        const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
        setForm((prev) => ({ ...prev, [key]: value }));
      };
      const input = (key, props = {}) => h('input', {
        className: 'dsh-ssh-input', style: styles.input,
        value: form[key] ?? '', onChange: set(key), ...props,
      });
      const submit = () => {
        const found = validateTunnelForm(form);
        setErrors(found);
        if (Object.keys(found).length === 0) {
          onSave({
            ...form,
            listenPort: Number(form.listenPort) || 0,
            targetPort: form.type === 'dynamic' ? 0 : Number(form.targetPort),
          });
        }
      };
      const publicBind = !isLoopbackBind(form.listenHost);
      return h('div', { style: styles.card, className: 'dsh-ssh-card' },
        h('strong', null, initial.id ? `${t('tunnelEdit')} — ${initial.name}` : t('tunnelAdd')),
        h('div', { style: styles.grid },
          h(Field, { label: t('tunnelName'), error: errors.name }, input('name', { autoFocus: true })),
          h(Field, { label: t('tunnelHost'), error: errors.hostId },
            h('select', {
              className: 'dsh-ssh-input', style: styles.input,
              value: form.hostId ?? '', onChange: set('hostId'),
            },
              h('option', { value: '' }, '—'),
              (hosts ?? []).map((host) => h('option', { key: host.id, value: host.id },
                host.jumpChain ? `${host.name} (via ${host.jumpChain.slice(0, -1).join(' → ')})` : host.name)))),
          h(Field, { label: t('tunnelType') },
            h('select', {
              className: 'dsh-ssh-input', style: styles.input,
              value: form.type, onChange: set('type'),
            },
              h('option', { value: 'local' }, t('tunnelLocal')),
              h('option', { value: 'remote' }, t('tunnelRemote')),
              h('option', { value: 'dynamic' }, t('tunnelDynamic')))),
          h(Field, { label: t('listenHost'), error: errors.listenHost }, input('listenHost')),
          h(Field, { label: t('listenPort'), error: errors.listenPort },
            input('listenPort', { type: 'number', min: 0, max: 65535 })),
          form.type !== 'dynamic'
            ? h(Field, { label: t('targetHost'), error: errors.targetHost }, input('targetHost')) : null,
          form.type !== 'dynamic'
            ? h(Field, { label: t('targetPort'), error: errors.targetPort },
              input('targetPort', { type: 'number', min: 1, max: 65535 })) : null),
        publicBind
          ? h('div', { style: styles.toast('warn'), role: 'alert' }, t('publicBindWarn')) : null,
        publicBind
          ? h('label', { style: styles.row },
            h('input', {
              type: 'checkbox', checked: form.publicBindConfirmed === true,
              onChange: set('publicBindConfirmed'),
            }),
            h('span', { style: { fontSize: 13 } }, t('publicBind')),
            errors.publicBindConfirmed
              ? h('span', { style: styles.fieldError }, errors.publicBindConfirmed) : null)
          : null,
        h('label', { style: styles.row },
          h('input', { type: 'checkbox', checked: form.autoStart === true, onChange: set('autoStart') }),
          h('span', { style: { fontSize: 13 } }, t('autoStart'))),
        h('div', { style: styles.row },
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
            disabled: busy, onClick: submit,
          }, t('save')),
          btn({ disabled: busy, onClick: onCancel }, t('cancel'))));
    }

    function TunnelsPanel({ tunnels, hosts, draft, onDraft, onChange, notify }) {
      const [busy, setBusy] = React.useState(false);
      const [logs, setLogs] = React.useState({});
      // Live status: poll while mounted so a tunnel that dies (or
      // finishes starting/restarting) never keeps showing stale state.
      React.useEffect(() => {
        let cancelled = false;
        const refresh = async () => {
          try {
            const payload = await fetchJson('/dsh-ssh/tunnels');
            if (!cancelled && payload.tunnels) onChange(payload.tunnels);
          } catch { /* transient: next tick retries */ }
        };
        const timer = setInterval(refresh, 3000);
        return () => { cancelled = true; clearInterval(timer); };
      }, []);
      const act = async (action, tunnel, extra = {}) => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/tunnels', {
            method: 'POST',
            body: JSON.stringify({ action, id: tunnel?.id, name: tunnel?.name, ...extra }),
          });
          if (action === 'logs') {
            setLogs((prev) => ({ ...prev, [tunnel.id]: payload.result?.log ?? '' }));
          } else {
            if (payload.tunnels) onChange(payload.tunnels);
            if (action === 'create' || action === 'update') {
              onDraft(undefined);
              notify('ok', t(payload.result?.restarted ? 'tunnelRestarted' : 'tunnelSaved',
                { name: payload.result?.name ?? '' })
                + ((payload.result?.warnings ?? []).length
                  ? ` ${payload.result.warnings.join(' ')}` : ''));
            }
            if (action === 'delete') notify('ok', t('tunnelDeleted', { name: tunnel.name }));
          }
          return payload;
        } catch (error) {
          notify('error', String(error?.message ?? error));
          return undefined;
        } finally { setBusy(false); }
      };
      const stateColor = (tunnel) => tunnel.running ? V.success
        : tunnel.state === 'failed' ? V.error
          : (tunnel.state === 'restarting' || tunnel.state === 'starting') ? V.warn : V.tertiary;
      const copyEndpoint = async (tunnel) => {
        const endpoint = tunnelEndpoint(tunnel);
        try {
          await navigator.clipboard.writeText(endpoint);
          notify('ok', t('tunnelCopied', { endpoint }));
        } catch { notify('warn', endpoint); }
      };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: styles.row },
          h('h3', { style: { ...styles.sectionTitle, ...styles.grow } }, `⇄ ${t('tunnelsTitle')}`),
          !draft
            ? btn({
              disabled: busy || !(hosts ?? []).length,
              onClick: () => onDraft({
                ...EMPTY_TUNNEL_FORM, hostId: hosts?.[0]?.id ?? '',
              }),
            }, `+ ${t('tunnelAdd')}`) : null),
        h('p', { style: styles.muted }, t('tunnelsHint')),
        draft
          ? h(TunnelForm, {
            initial: draft, hosts, busy,
            onSave: (form) => act(form.id ? 'update' : 'create', form, { tunnel: form }),
            onCancel: () => onDraft(undefined),
          }) : null,
        tunnels.length === 0 && !draft
          ? h('p', { style: styles.muted }, t('tunnelsEmpty'))
          : tunnels.map((tunnel) => h('div', {
            key: tunnel.id, style: styles.card, className: 'dsh-ssh-card',
          },
            h('div', { style: styles.row },
              h('span', {
                style: styles.dot(stateColor(tunnel)),
                className: (tunnel.state === 'restarting' || tunnel.state === 'starting') ? 'dsh-ssh-pulse' : undefined,
                title: tunnel.state, 'aria-label': tunnel.state,
              }),
              h('strong', { style: { ...styles.grow, fontSize: 13 } }, tunnel.name),
              h('span', { style: styles.badge }, tunnel.type),
              h('span', { style: styles.badge }, tunnel.state),
              tunnel.autoStart ? h('span', { style: styles.badge }, 'auto-start') : null,
              !tunnel.enabled ? h('span', { style: styles.badge }, t('disabled')) : null),
            h('div', { style: { ...styles.muted, ...styles.mono } },
              `${tunnelEndpoint(tunnel)} · via ${tunnel.hostName ?? ''}`
              + (tunnel.pid ? ` · pid ${tunnel.pid}` : '')
              + (tunnel.restarts ? ` · restarts ${tunnel.restarts}` : '')),
            tunnel.lastError
              ? h('div', { style: { ...styles.muted, color: V.error } }, tunnel.lastError) : null,
            h('div', { style: styles.row },
              tunnel.running
                ? btn({ disabled: busy, onClick: () => act('stop', tunnel) }, t('tunnelStop'))
                : btn({
                  disabled: busy || !tunnel.enabled || tunnel.state === 'starting',
                  onClick: () => act('start', tunnel),
                }, `▶ ${t('tunnelStart')}`),
              tunnel.running
                ? btn({ disabled: busy, onClick: () => act('restart', tunnel) }, t('tunnelRestart')) : null,
              btn({
                disabled: busy,
                onClick: () => onDraft({ ...EMPTY_TUNNEL_FORM, ...tunnel }),
              }, t('edit')),
              btn({ disabled: busy, onClick: () => copyEndpoint(tunnel) }, t('tunnelCopy')),
              logs[tunnel.id] !== undefined
                ? btn({
                  onClick: () => setLogs((prev) => {
                    const next = { ...prev }; delete next[tunnel.id]; return next;
                  }),
                }, t('jobHideLogs'))
                : btn({ disabled: busy, onClick: () => act('logs', tunnel) }, t('tunnelLogs')),
              btn({
                disabled: busy, style: styles.danger,
                onClick: () => {
                  if (typeof window === 'undefined' || !window.confirm
                    || window.confirm(t('confirmTunnelDelete', { name: tunnel.name }))) {
                    act('delete', tunnel);
                  }
                },
              }, t('remove'))),
            logs[tunnel.id] !== undefined
              ? h('pre', { style: styles.output }, logs[tunnel.id] || '(empty)') : null)));
    }

    function ImportPanel({ onHosts, notify }) {
      const [scan, setScan] = React.useState(undefined);
      const [selected, setSelected] = React.useState({});
      const [paste, setPaste] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const report = (result) => {
        notify(result.skipped?.length ? 'warn' : 'ok', t('importDone', {
          created: result.created?.length ?? 0,
          updated: result.updated?.length ?? 0,
          skipped: result.skipped?.length ?? 0,
        }) + (result.warnings?.length ? ` ${result.warnings.join(' ')}` : '')
        + (result.skipped?.length
          ? ` Skipped: ${result.skipped.map((s) => `${s.name} (${s.error})`).join('; ')}` : ''));
        if (result.hosts) onHosts(result.hosts);
      };
      const doScan = async () => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/import/ssh-config');
          setScan(payload);
          setSelected(Object.fromEntries((payload.entries ?? [])
            .map((e) => [e.name, !e.alreadyExists])));
        } catch (error) { notify('error', String(error?.message ?? error)); }
        finally { setBusy(false); }
      };
      const doImportConfig = async () => {
        setBusy(true);
        try {
          const names = Object.entries(selected).filter(([, v]) => v).map(([k]) => k);
          const payload = await fetchJson('/dsh-ssh/import/ssh-config', {
            method: 'POST', body: JSON.stringify({ names }),
          });
          report(payload.result);
          setScan(undefined);
        } catch (error) { notify('error', String(error?.message ?? error)); }
        finally { setBusy(false); }
      };
      const doExport = async () => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/transfer');
          setPaste(JSON.stringify(payload.export, null, 2));
          notify('ok', 'Export ready below — copy it somewhere safe. Secrets are not included.');
        } catch (error) { notify('error', String(error?.message ?? error)); }
        finally { setBusy(false); }
      };
      const doImportJson = async () => {
        setBusy(true);
        try {
          const parsed = JSON.parse(paste);
          const payload = await fetchJson('/dsh-ssh/hosts/transfer', {
            method: 'POST', body: JSON.stringify(parsed),
          });
          report(payload.result);
        } catch (error) { notify('error', String(error?.message ?? error)); }
        finally { setBusy(false); }
      };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('h3', { style: styles.sectionTitle }, t('importTitle')),
        h('div', { style: styles.row },
          btn({ disabled: busy, onClick: doScan }, t('importSshConfig')),
          btn({ disabled: busy, onClick: doExport }, t('exportHosts'))),
        scan && !scan.exists
          ? h('p', { style: styles.muted }, t('importMissing', { path: scan.path })) : null,
        scan && scan.exists && scan.entries.length === 0
          ? h('p', { style: styles.muted }, t('importNone', { path: scan.path })) : null,
        scan?.entries?.length
          ? h('div', { style: styles.card, className: 'dsh-ssh-card' },
            h('div', { style: { ...styles.muted, ...styles.mono } }, scan.path),
            scan.entries.map((entry) => h('label', {
              key: entry.name, style: { ...styles.row, cursor: 'pointer' },
            },
              h('input', {
                type: 'checkbox', checked: selected[entry.name] === true,
                onChange: (e) => setSelected((prev) => ({ ...prev, [entry.name]: e.target.checked })),
              }),
              h('span', { style: { ...styles.grow, fontSize: 13 } }, entry.name),
              h('span', { style: { ...styles.muted, ...styles.mono } },
                `${entry.username ? `${entry.username}@` : ''}${entry.host}:${entry.port}`
                + (entry.identityFile ? ` · ${entry.identityFile}` : '')
                + (entry.proxyJump ? ` · ProxyJump ${entry.proxyJump}` : '')),
              entry.alreadyExists ? h('span', { style: styles.badge }, t('alreadyExists')) : null)),
            h('div', { style: styles.row },
              h('button', {
                type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
                disabled: busy || !Object.values(selected).some(Boolean),
                onClick: doImportConfig,
              }, t('importSelected'))))
          : null,
        h(Field, { label: t('importPaste') },
          h('textarea', {
            className: 'dsh-ssh-input',
            style: { ...styles.input, minHeight: 80, fontFamily: 'ui-monospace, monospace', fontSize: 12 },
            value: paste, onChange: (e) => setPaste(e.target.value),
            placeholder: '{"hosts":[…]}',
          })),
        h('div', { style: styles.row },
          btn({ disabled: busy || !paste.trim(), onClick: doImportJson }, t('importHosts'))));
    }

    function SshSettings() {
      const [hosts, setHosts] = React.useState(undefined);
      const [jobs, setJobs] = React.useState([]);
      const [orphanedJobCount, setOrphanedJobCount] = React.useState(0);
      const [remoteWorkspaces, setRemoteWorkspaces] = React.useState([]);
      const [tunnels, setTunnels] = React.useState([]);
      const [tunnelDraft, setTunnelDraft] = React.useState(undefined);
      const [mounts, setMounts] = React.useState({});
      const [wsBusy, setWsBusy] = React.useState(undefined);
      const [loadError, setLoadError] = React.useState(false);
      const [editing, setEditing] = React.useState(undefined);
      const [busy, setBusy] = React.useState(false);
      const [testing, setTesting] = React.useState(undefined);
      const [toast, setToast] = React.useState(undefined);
      const [query, setQuery] = React.useState('');

      const notify = React.useCallback((kind, text) => setToast({ kind, text, at: Date.now() }), []);
      React.useEffect(() => {
        if (!toast) return undefined;
        const timer = setTimeout(() => setToast(undefined), 9000);
        return () => clearTimeout(timer);
      }, [toast]);
      React.useEffect(() => { ensureStyles(); }, []);

      const load = React.useCallback(async () => {
        try {
          const payload = await fetchJson('/dsh-ssh/status');
          setHosts(payload.hosts ?? []);
          setJobs(payload.jobs ?? []);
          setOrphanedJobCount(payload.orphanedJobCount ?? 0);
          setRemoteWorkspaces(payload.remoteWorkspaces ?? []);
          setTunnels(payload.tunnels ?? []);
          setMounts(Object.fromEntries((payload.workspaces ?? []).map((w) => [w.hostId ?? w.host, w])));
          setLoadError(false);
        } catch {
          setLoadError(true);
          setHosts([]);
        }
      }, []);
      React.useEffect(() => { load(); }, [load]);

      const save = async (form) => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts', {
            method: 'POST', body: JSON.stringify(form),
          });
          setHosts(payload.hosts ?? []);
          setEditing(undefined);
          notify('ok', t('saved', { name: form.name }));
          load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const remove = async (host) => {
        const parts = relatedParts(host.counts);
        const question = t('confirmDelete', { name: host.name })
          + (parts ? `\n\n${t('confirmDeleteRelated', { parts })}` : '');
        if (typeof window !== 'undefined' && window.confirm
          && !window.confirm(question)) return;
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/delete', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name }),
          });
          setHosts(payload.hosts ?? []);
          // Picker favorites live in localStorage keyed by host name.
          try {
            const key = 'dsh-ssh-favorite-folders';
            const favorites = JSON.parse(window.localStorage.getItem(key) ?? '[]');
            if (Array.isArray(favorites)) {
              window.localStorage.setItem(key, JSON.stringify(
                favorites.filter((f) => f.host !== host.name)));
            }
          } catch { /* favorites are cosmetic */ }
          const removedParts = relatedParts(payload.removed);
          notify(payload.warnings?.length ? 'warn' : 'ok',
            (removedParts
              ? t('deletedRelated', { name: host.name, parts: removedParts })
              : t('deleted', { name: host.name }))
            + (payload.warnings?.length ? ` ${payload.warnings.join('; ')}` : ''));
          load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const duplicate = async (host) => {
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/duplicate', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name }),
          });
          setHosts(payload.hosts ?? []);
          notify('ok', t('duplicated', { name: payload.host?.name ?? host.name }));
          load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const hostKeyAction = async (host, action) => {
        const payload = await fetchJson('/dsh-ssh/hosts/hostkey', {
          method: 'POST', body: JSON.stringify({ id: host.id, name: host.name, action }),
        });
        if (payload.hosts) setHosts(payload.hosts);
        return payload.result ?? {};
      };
      const confirm = (text) => typeof window === 'undefined' || !window.confirm
        || window.confirm(text);
      const test = async (host) => {
        setTesting(host.id ?? host.name);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/test', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name }),
          });
          const result = payload.result ?? {};
          if (result.needsTrust) {
            const hop = result.trustHost ?? host;
            if (!confirm(t('confirmTrust', {
              name: hop.name, keyType: result.keyType ?? '', fingerprint: result.fingerprint ?? '',
            }))) {
              notify('warn', t('fingerprintUntrusted'));
              return;
            }
            const trusted = await hostKeyAction(hop, 'trust');
            notify('ok', t('keyTrusted', { name: hop.name, fingerprint: trusted.fingerprint ?? '' }));
            await load();
            return test({ ...host, hostKeyTrusted: true });
          }
          if (result.needsReset) {
            const hop = result.trustHost ?? host;
            if (!confirm(t('confirmChanged', {
              name: hop.name, trusted: result.trustedFingerprint ?? '',
              current: result.fingerprint ?? '',
            }))) {
              notify('error', result.detail ?? '');
              return;
            }
            await hostKeyAction(hop, 'reset');
            const trusted = await hostKeyAction(hop, 'trust');
            notify('ok', t('keyTrusted', { name: hop.name, fingerprint: trusted.fingerprint ?? '' }));
            await load();
            return test({ ...host, hostKeyTrusted: true });
          }
          notify(result.ok ? 'ok' : 'error', result.ok
            ? t('testOk', { name: host.name, detail: `${result.detail ?? ''} · ${result.latencyMs ?? result.durationMs ?? 0} ms` })
            : t('testFail', { name: host.name, detail: result.detail ?? '' }));
          await load();
        } catch (error) {
          notify('error', t('testFail', { name: host.name, detail: String(error?.message ?? error) }));
        } finally { setTesting(undefined); }
      };
      const testAll = async () => {
        setTesting('__all__');
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/test-all', { method: 'POST', body: '{}' });
          const results = payload.results ?? [];
          const ok = results.filter((r) => r.ok).length;
          const skipped = results.filter((r) => r.skipped).length;
          const needsTrust = results.filter((r) => r.needsTrust || r.needsReset);
          notify(ok === results.length - skipped ? 'ok' : 'warn', t('testAllDone', {
            total: results.length, ok, failed: results.length - ok - skipped, skipped,
          }) + (needsTrust.length
            ? ` Needs fingerprint confirmation: ${needsTrust.map((r) => r.host).join(', ')} — Test each one.` : ''));
          if (payload.hosts) setHosts(payload.hosts);
          load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setTesting(undefined); }
      };
      const trustKey = async (host) => {
        setBusy(true);
        try {
          const status = await hostKeyAction(host, 'check');
          if (status.state === 'changed') {
            if (!confirm(t('confirmChanged', {
              name: host.name, trusted: status.trustedFingerprint ?? '',
              current: status.currentFingerprint ?? '',
            }))) return;
            await hostKeyAction(host, 'reset');
          } else if (!confirm(t('confirmTrust', {
            name: host.name, keyType: status.currentKeyType ?? '',
            fingerprint: status.currentFingerprint ?? '',
          }))) return;
          const trusted = await hostKeyAction(host, 'trust');
          notify('ok', t('keyTrusted', { name: host.name, fingerprint: trusted.fingerprint ?? '' }));
          await load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const resetKey = async (host) => {
        if (!confirm(t('confirmReset', { name: host.name }))) return;
        setBusy(true);
        try {
          await hostKeyAction(host, 'reset');
          notify('ok', t('keyReset', { name: host.name }));
          await load();
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const toggle = async (host) => {
        await save({ id: host.id, name: host.name, enabled: !host.enabled });
      };
      const workspaceAction = async (host, action) => {
        setWsBusy(host.id ?? host.name);
        try {
          const payload = await fetchJson('/dsh-ssh/workspace', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name, action }),
          });
          const result = payload.result ?? {};
          setMounts((prev) => ({ ...prev, [host.id ?? host.name]: result }));
          if (payload.hosts) setHosts(payload.hosts);
          notify('ok', `${host.name}: ${result.state ?? action} · ${result.mountpoint ?? ''}`);
        } catch (error) {
          notify('error', String(error?.message ?? error));
        } finally { setWsBusy(undefined); }
      };
      const wsLine = (host) => {
        const ws = mounts[host.id ?? host.name];
        if (!(host.remoteDir || host.remoteWorkspacePath) || !ws) return null;
        const stateText = ws.state === 'mounted' ? t('wsMounted', { path: ws.mountpoint })
          : ws.state === 'stale' ? t('wsStale', { path: ws.mountpoint })
            : t('wsNotMounted', { path: ws.mountpoint });
        const regText = ws.workspace?.registryAvailable === false
          ? t('wsNoRegistry')
          : ws.workspace?.registered ? t('wsRegistered') : t('wsNotRegistered');
        return `SSHFS ${host.remoteDir || host.remoteWorkspacePath} · ${stateText} · ${regText}`;
      };

      const visible = filterHosts(hosts ?? [], query);
      const actions = {
        busy, testing, wsBusy, notify, test, remove, duplicate, toggle,
        trustKey, resetKey, workspace: workspaceAction,
        edit: (host) => setEditing({
          ...EMPTY_FORM, ...host,
          remoteDir: host.remoteDir ?? host.remoteWorkspacePath ?? host.defaultCwd ?? '',
          password: '', keyPaste: '', jumpHostId: host.jumpHostId ?? '',
        }),
        addTunnel: (host) => setTunnelDraft({
          ...EMPTY_TUNNEL_FORM, hostId: host.id ?? '',
          name: `${host.name} tunnel`.slice(0, 80),
        }),
      };

      return h('div', { style: styles.root },
        h('div', { style: styles.row },
          h('h2', { style: { ...styles.title, ...styles.grow } }, t('title')),
          (hosts ?? []).length > 1
            ? btn({ disabled: testing !== undefined, onClick: testAll },
              testing === '__all__' ? t('testing') : `⚡ ${t('testAll')}`) : null,
          !editing
            ? h('button', {
              type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
              onClick: () => setEditing({ ...EMPTY_FORM }),
            }, `+ ${t('add')}`) : null),
        h('p', { style: styles.intro }, t('intro')),
        toast ? h('div', { style: styles.toast(toast.kind), role: 'status' }, toast.text) : null,
        hosts === undefined ? h('p', { style: styles.muted, role: 'status' }, t('loading')) : null,
        loadError ? h('div', { style: styles.toast('error'), role: 'alert' }, t('loadFailed')) : null,
        (hosts ?? []).length > 3
          ? h('input', {
            className: 'dsh-ssh-input', style: styles.input, value: query,
            placeholder: `🔍 ${t('searchHosts')}`,
            onChange: (e) => setQuery(e.target.value),
          }) : null,
        editing
          ? h(HostForm, {
            initial: editing, hosts: hosts ?? [], busy,
            onSave: save, onCancel: () => setEditing(undefined),
          }) : null,
        hosts !== undefined && hosts.length === 0 && !editing
          ? h('div', { style: styles.empty },
            h('div', { style: { fontSize: 28 } }, '🖥️'),
            h('strong', null, t('empty')),
            h('p', { style: { ...styles.muted, margin: 0 } }, t('emptyHint')),
            h('button', {
              type: 'button', className: 'dsh-ssh-btn', style: styles.primary,
              onClick: () => setEditing({ ...EMPTY_FORM }),
            }, `+ ${t('add')}`))
          : null,
        hosts !== undefined && hosts.length > 0 && visible.length === 0
          ? h('p', { style: styles.muted }, t('noMatch')) : null,
        visible.map((host) => h(HostCard, {
          key: host.id ?? host.name, host, ws: wsLine(host), actions,
        })),
        hosts !== undefined && (hosts.length > 0 || jobs.length > 0)
          ? h(JobsPanel, {
            jobs,
            orphanedCount: orphanedJobCount,
            onRefresh: (next, orphaned) => {
              if (next) setJobs(next);
              if (typeof orphaned === 'number') setOrphanedJobCount(orphaned);
              load();
            },
            notify,
          }) : null,
        hosts !== undefined
          ? h(TunnelsPanel, {
            tunnels, hosts: hosts ?? [], draft: tunnelDraft,
            onDraft: setTunnelDraft,
            onChange: (next) => { setTunnels(next); load(); },
            notify,
          }) : null,
        hosts !== undefined
          ? h(WorkspacesPanel, {
            workspaces: remoteWorkspaces,
            onChange: (next) => { setRemoteWorkspaces(next); load(); },
            notify,
          }) : null,
        h(ImportPanel, {
          onHosts: (next) => { setHosts(next); load(); },
          notify,
        }));
    }

    // Directory-flow occupant (the dsh-remote mechanism): ui-workspace
    // declares single-kind holes — sidebar.workspaces.directoryFlow,
    // conversation.hero.workspace.directoryFlow, workspace.picker.directoryFlow
    // — and the host's own directory picker occupies them at priority 0.
    // Registering at priority -100 (like flymysql/dsh-remote) replaces the
    // "Select Workspace Directory" dialog with ours, which keeps a Local
    // tab (browse this machine, onPicked(localPath)) and adds a Remote tab
    // (host + remote folder -> create record -> onPicked(placeholderPath)).
    // Owner props: { open, busy, onPicked, onCancel, onError }.
    // dsh 0.4 adds a fourth hole, workspace.dialogs.directoryFlow
    // (EditProjectDialog "Add folder", owner props verified identical
    // in 0.4.0-rc.2 host source): onPicked(path) APPENDS the folder to
    // the edited project, existing folders untouched. Remote picks
    // there create binding + placeholder with register:false so the
    // placeholder becomes an extra project folder instead of also
    // registering a duplicate standalone workspace. Listed last and
    // guarded per slot: hosts without it (rc.4) keep the other three.
    const DIRECTORY_FLOW_SLOTS = [
      'sidebar.workspaces.directoryFlow',
      'conversation.hero.workspace.directoryFlow',
      'workspace.picker.directoryFlow',
      'workspace.dialogs.directoryFlow',
    ];
    const EDIT_PROJECT_SLOT = 'workspace.dialogs.directoryFlow';
    const DIRECTORY_FLOW_ID = 'dsh-ssh';

    function defaultWorkspaceName(remotePath, hostName) {
      const clean = String(remotePath ?? '').replace(/\/+$/, '');
      const base = clean.split('/').filter((part) => part && part !== '~').pop();
      const slug = String(base || hostName || 'remote')
        .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
      return slug || 'remote';
    }

    const FAVORITES_KEY = 'dsh-ssh-favorite-folders';
    function loadFavorites() {
      try {
        const parsed = JSON.parse(window.localStorage.getItem(FAVORITES_KEY) ?? '[]');
        return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
      } catch { return []; }
    }
    function saveFavorites(list) {
      try { window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(list.slice(0, 12))); }
      catch { /* private mode */ }
    }

    // ---- directory picker (0.6.3 VS Code-style tree) -------------------
    // Native-parity card (680x500, header title + breadcrumb/path-edit
    // bar, footer New folder / Clone / Show hidden left, Cancel / Open
    // right) with an Explorer tree: chevron expand/collapse, indent
    // guides, lazy-loaded children cached on collapse. Clicking a
    // folder selects it and toggles expansion; the selected folder is
    // the target for Open / Add remote workspace / New folder / Clone.
    // Enter opens the selected folder. Plain-JS client cannot import
    // host primitives, so metrics and --dsw-* variables are replicated.
    const P = {
      dialog: {
        width: 'min(680px, calc(100vw - 32px))', height: 'min(500px, calc(100dvh - 32px))',
        display: 'flex', flexDirection: 'column', padding: 0, gap: 0,
        background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #1f1f23))',
        color: V.text, border: `0.5px solid ${V.border}`,
        borderRadius: 'var(--dsw-radius-xl, 16px)',
        boxShadow: 'var(--dsw-elevation-prominent, 0 18px 50px rgba(0,0,0,0.35))',
        overflow: 'hidden', boxSizing: 'border-box',
      },
      header: {
        display: 'flex', flexDirection: 'column', gap: 8, flex: 'none',
        padding: '16px 14px 8px 24px',
        borderBottom: `0.5px solid var(--dsw-alias-border-l3, ${V.border})`,
      },
      titleRow: { display: 'flex', alignItems: 'center', gap: 12, minHeight: 28 },
      title: {
        flex: 1, minWidth: 0, margin: 0, fontSize: 16, lineHeight: '24px',
        fontWeight: 510, color: V.text,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      segmented: {
        display: 'flex', flex: 'none', padding: 2, gap: 2,
        border: `0.5px solid ${V.border}`, borderRadius: V.radiusSm,
        background: V.surface2,
      },
      segment: (active) => ({
        border: 'none', cursor: 'pointer', font: 'inherit', fontSize: 13,
        lineHeight: '20px', fontWeight: active ? 600 : 500,
        padding: '2px 14px', borderRadius: 'calc(var(--dsw-radius-sm, 8px) - 2px)',
        background: active ? 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.18))' : 'transparent',
        color: active ? V.text : V.secondary,
      }),
      crumbBar: {
        display: 'flex', alignItems: 'center', gap: 4, boxSizing: 'border-box',
        minHeight: 24, marginLeft: -9, padding: '0 8px',
        border: '1px solid transparent', borderRadius: V.radiusSm,
      },
      crumbBarEditing: { borderColor: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.4))' },
      crumbTrail: {
        display: 'flex', alignItems: 'center', gap: 4, flex: '0 1 auto',
        minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none',
      },
      crumb: {
        border: 'none', background: 'transparent', padding: 0, maxWidth: 160,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        font: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 500,
        color: V.tertiary, cursor: 'pointer',
      },
      crumbEditZone: {
        display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
        flex: '1 0 34px', minWidth: 34, height: 22, padding: 0, border: 'none',
        background: 'transparent', cursor: 'text', color: V.tertiary,
      },
      pathInput: {
        boxSizing: 'border-box', flex: '1 1 0', minWidth: 0, height: 22,
        padding: 0, border: 'none', outline: 'none', background: 'transparent',
        font: 'inherit', fontSize: 13, lineHeight: '20px', color: V.text,
      },
      content: {
        display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: 0,
        position: 'relative', padding: '16px 16px 16px 24px',
      },
      list: {
        display: 'flex', flexDirection: 'column', gap: 2, flex: '1 1 0',
        minHeight: 0, width: '100%', overflowY: 'auto', paddingRight: 8,
        boxSizing: 'border-box',
      },
      currentHint: {
        // Full selected path, wrapping instead of ellipsis: the
        // footer target must never be ambiguous on a narrow phone.
        flex: '1 1 100%', minWidth: 0, whiteSpace: 'normal',
        overflowWrap: 'anywhere', wordBreak: 'break-all',
        fontSize: 12, lineHeight: '18px', color: V.secondary,
      },
      row: (selected) => ({
        width: '100%', display: 'flex', alignItems: 'center', gap: 4,
        height: 28, flex: 'none', padding: 4, border: 'none',
        borderRadius: V.radiusSm, textAlign: 'left', cursor: 'pointer',
        font: 'inherit', boxSizing: 'border-box',
        background: selected
          ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.16)))'
          : 'transparent',
        position: 'relative', outline: 'none',
      }),
      chevron: (expanded) => ({
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 16, height: 16, flex: 'none', cursor: 'pointer',
        transform: expanded ? 'rotate(90deg)' : 'none',
        transition: 'transform .12s ease',
      }),
      rowName: {
        flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', fontSize: 13, lineHeight: '20px', fontWeight: 500, color: V.text,
      },
      status: { padding: 4, paddingRight: 120, fontSize: 12, lineHeight: '18px', color: V.secondary },
      error: {
        padding: 4, paddingRight: 120, fontSize: 12, lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary, #d64545)',
      },
      loadingFloat: {
        position: 'absolute', right: 16, bottom: 8, padding: '2px 8px',
        fontSize: 12, lineHeight: '18px', color: V.secondary,
        background: 'var(--dsw-alias-bg-layer-2, transparent)',
      },
      footer: {
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
        flex: 'none', padding: '16px 24px',
        borderTop: `0.5px solid var(--dsw-alias-border-l3, ${V.border})`,
      },
      footerAction: { minWidth: 72, justifyContent: 'center' },
      outlineBtn: {
        display: 'inline-flex', alignItems: 'center', gap: 6,
        padding: '5px 12px', borderRadius: V.radiusSm, cursor: 'pointer',
        font: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 500,
        border: `0.5px solid ${V.borderStrong}`, background: 'transparent',
        color: V.text, whiteSpace: 'nowrap',
      },
      primaryBtn: {
        display: 'inline-flex', alignItems: 'center', gap: 6,
        padding: '5px 14px', borderRadius: V.radiusSm, cursor: 'pointer',
        font: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 600,
        border: '0.5px solid transparent',
        background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary, #4c8dff))',
        color: 'var(--dsw-alias-button-primary-label, #fff)', whiteSpace: 'nowrap',
      },
      hiddenToggle: (active) => ({
        display: 'inline-flex', alignItems: 'center', gap: 4, border: 'none',
        background: 'transparent', padding: 0, font: 'inherit', fontSize: 13,
        lineHeight: '20px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap',
        color: active ? V.text : V.secondary,
      }),
      subDialog: {
        width: 'min(380px, calc(100vw - 32px))', padding: 0, gap: 0,
        background: 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #1f1f23))',
        color: V.text, border: `0.5px solid ${V.border}`,
        borderRadius: 'var(--dsw-radius-xl, 16px)',
        boxShadow: 'var(--dsw-elevation-prominent, 0 18px 50px rgba(0,0,0,0.35))',
        boxSizing: 'border-box',
      },
      subBody: { display: 'flex', flexDirection: 'column', gap: 12, padding: '22px 24px 20px' },
      subTitle: { margin: 0, fontSize: 16, lineHeight: '24px', fontWeight: 510, color: V.text },
      subIn: { margin: 0, fontSize: 14, lineHeight: '22px', color: V.text },
      subInput: {
        boxSizing: 'border-box', width: '100%', height: 44, padding: '7px 14px',
        border: `0.5px solid var(--dsw-alias-border-l4, ${V.borderStrong})`,
        borderRadius: 'var(--dsw-radius-lg, 12px)', outline: 'none',
        background: 'transparent', font: 'inherit', fontSize: 14,
        lineHeight: '22px', color: V.text,
      },
      subActions: {
        display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
        gap: 8, marginTop: 8,
      },
      hostBar: {
        display: 'flex', gap: 8, flex: 'none', padding: '10px 24px 0',
        flexWrap: 'wrap',
      },
    };

    // Inline SVG glyphs approximating the host icon set (folder closed /
    // open, chevron, pencil, plus, check) — currentColor strokes.
    const glyph = (paths, size, color) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
      strokeLinejoin: 'round', 'aria-hidden': 'true',
      style: { flex: 'none', color: color ?? 'inherit' },
    }, paths.map((d, i) => h('path', { key: i, d })));
    const FolderIcon = ({ open, selected }) => glyph(open
      ? ['M3 8.5A1.5 1.5 0 0 1 4.5 7h4l2 2.5h9A1.5 1.5 0 0 1 21 11l-1.6 7A2 2 0 0 1 17.5 19.5h-11A2 2 0 0 1 4.6 18L3 8.5Z']
      : ['M3 7.5A1.5 1.5 0 0 1 4.5 6h4L10.5 8.5h9A1.5 1.5 0 0 1 21 10v7.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-10Z'],
    16, selected ? 'var(--dsw-alias-button-info-fill, #4c8dff)' : V.secondary);
    const ChevronIcon = () => glyph(['m9 5 7 7-7 7'], 12, V.tertiary);
    const PencilIcon = () => glyph(['M14.5 4.5 19.5 9.5 9 20H4v-5L14.5 4.5Z', 'm12.5 6.5 5 5'], 14);
    const PlusIcon = () => glyph(['M12 5v14', 'M5 12h14'], 14);
    const CheckIcon = () => glyph(['m4.5 12.5 5 5 10-11'], 14);
    const CloneIcon = () => glyph(
      ['M6 3v6a3 3 0 0 0 3 3h6', 'M6 21v-6a3 3 0 0 1 3-3h6'],
      14);

    function deriveCloneNameClient(url) {
      const text = String(url ?? '').trim().replace(/\/+$/, '');
      const last = text.split(/[/:]/).filter(Boolean).pop() ?? '';
      return last.replace(/\.git$/i, '');
    }
    function cloneUrlHasCredentials(url) {
      const text = String(url ?? '').trim();
      // Mirror server detection: password in userinfo (any scheme),
      // any http(s) userinfo, sensitive query/fragment params. Plain
      // ssh user (ssh://git@host, git@host:path) is not a credential.
      if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+:[^/@\s]*@/i.test(text)) return true;
      if (/^https?:\/\/[^/@\s]+@/i.test(text)) return true;
      return /[?&#](access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|apikey|auth|private[_-]?token|x-access-token|client[_-]?secret)=/i.test(text);
    }
    // Clone polling discipline: one in-flight status request at a
    // time (slow jump/WAN must not stack polls) and finishClone
    // fires exactly once per job (no duplicate workspace/onPicked).
    function createClonePollGuard() {
      let inFlight = false;
      const finished = new Set();
      return {
        tryAcquire() { if (inFlight) return false; inFlight = true; return true; },
        release() { inFlight = false; },
        latchFinish(id) {
          if (finished.has(id)) return false;
          finished.add(id);
          return true;
        },
      };
    }
    function folderNameError(name) {
      const value = String(name ?? '');
      if (value.trim() === '') return 'Folder name is required';
      if (value !== value.trim()) return 'No leading/trailing spaces';
      if (value === '.' || value === '..' || /[/\\]/.test(value)) {
        return 'Single folder name, no slashes';
      }
      return '';
    }

    // Tree navigation helpers (pure, unit-tested).
    function parentPath(path) {
      const text = String(path ?? '').replace(/\/+$/, '');
      if (!text || text === '/' || text === '~') return text || '/';
      const cut = text.lastIndexOf('/');
      if (cut <= 0) return text.startsWith('/') ? '/' : '~';
      return text.slice(0, cut);
    }
    function isPathUnder(path, ancestor) {
      const p = String(path ?? '').replace(/\/+$/, '') || '/';
      const a = String(ancestor ?? '').replace(/\/+$/, '') || '/';
      if (p === a) return true;
      if (a === '/') return p.startsWith('/');
      return p.startsWith(`${a}/`);
    }
    // [root, ..., target] when target is under root, else null.
    function ancestorPaths(root, target) {
      if (!isPathUnder(target, root)) return null;
      const chain = [String(target).replace(/\/+$/, '') || '/'];
      let cur = chain[0];
      const rootNorm = String(root).replace(/\/+$/, '') || '/';
      while (cur !== rootNorm) {
        cur = parentPath(cur);
        chain.unshift(cur);
        if (chain.length > 64) return null;
      }
      return chain;
    }
    const treeNode = (entry) => ({
      name: entry.name, path: entry.path, hidden: entry.hidden === true,
      children: null, truncated: false,
    });
    function createTreeState(rootEntry, childEntries, truncated) {
      const root = treeNode(rootEntry);
      const state = {
        rootPath: root.path, selectedPath: root.path,
        nodes: { [root.path]: root },
        expanded: { [root.path]: true }, loading: {}, errors: {},
      };
      return treeSetChildren(state, root.path, childEntries ?? [], truncated);
    }
    function cloneTree(state) {
      return {
        ...state, nodes: { ...state.nodes }, expanded: { ...state.expanded },
        loading: { ...state.loading }, errors: { ...state.errors },
      };
    }
    function treeSetChildren(state, path, entries, truncated) {
      const next = cloneTree(state);
      const node = next.nodes[path] ?? treeNode({ name: path, path });
      const entryPaths = new Set(entries.map((e) => e.path));
      // A refresh snapshot taken before a folder was created (or
      // before it became the selection) must not drop that node:
      // keep locally-created / selected direct children the listing
      // does not mention yet.
      const preserved = (Array.isArray(node.children) ? node.children : [])
        .filter((child) => !entryPaths.has(child)
          && parentPath(child) === path
          && (next.nodes[child]?.local === true || state.selectedPath === child));
      next.nodes[path] = {
        ...node, truncated: truncated === true,
        children: [...entries.map((e) => e.path), ...preserved],
      };
      for (const entry of entries) {
        const existing = next.nodes[entry.path];
        next.nodes[entry.path] = existing
          ? { ...existing, name: entry.name, hidden: entry.hidden === true, local: false }
          : treeNode(entry);
      }
      delete next.loading[path];
      delete next.errors[path];
      return next;
    }
    function treeEnsureNode(state, parent, entry) {
      const next = cloneTree(state);
      if (!next.nodes[entry.path]) {
        next.nodes[entry.path] = { ...treeNode(entry), local: entry.local === true };
      } else if (entry.local === true) {
        next.nodes[entry.path] = { ...next.nodes[entry.path], local: true };
      }
      const parentNode = next.nodes[parent];
      if (parentNode && Array.isArray(parentNode.children)
        && !parentNode.children.includes(entry.path)) {
        next.nodes[parent] = {
          ...parentNode, children: [...parentNode.children, entry.path],
        };
      }
      return next;
    }
    function treeSetExpanded(state, path, expanded) {
      const next = cloneTree(state);
      if (expanded) next.expanded[path] = true; else delete next.expanded[path];
      return next;
    }
    function treeSelect(state, path) {
      return { ...cloneTree(state), selectedPath: path };
    }
    function treeSetLoading(state, path, loading, error) {
      const next = cloneTree(state);
      if (loading) next.loading[path] = true; else delete next.loading[path];
      if (error) next.errors[path] = error; else delete next.errors[path];
      return next;
    }
    // Visible rows in render order. Hidden nodes are filtered from the
    // cached children (no refetch), except the selected node and its
    // ancestors, which always stay visible.
    function flattenVisibleTree(state, showHidden) {
      const rows = [];
      const walk = (path, depth) => {
        const node = state.nodes[path];
        if (!node) return;
        const expanded = state.expanded[path] === true;
        rows.push({
          node, depth, expanded,
          loading: state.loading[path] === true,
          error: state.errors[path] ?? null,
          leaf: Array.isArray(node.children) && node.children.length === 0,
          selected: state.selectedPath === path,
        });
        if (!expanded || !Array.isArray(node.children)) return;
        for (const childPath of node.children) {
          const child = state.nodes[childPath];
          if (!child) continue;
          if (!showHidden && child.hidden
            && !isPathUnder(state.selectedPath, childPath)) continue;
          walk(childPath, depth + 1);
        }
      };
      walk(state.rootPath, 0);
      return rows;
    }
    // Deep selections (path-edit reveal, new folder) must be visible:
    // scroll the selected row into the tree viewport.
    function scrollSelectedIntoView(doc, path) {
      try {
        if (!doc || typeof doc.querySelectorAll !== 'function' || !path) return false;
        const el = [...doc.querySelectorAll('.dsh-ssh-picker-tree [data-path]')]
          .find((n) => n.dataset?.path === path);
        if (!el || typeof el.scrollIntoView !== 'function') return false;
        el.scrollIntoView({ block: 'nearest' });
        return true;
      } catch { return false; }
    }

    // Explorer tree: click row = select + toggle expand; chevron
    // toggles only. Children lazy-load on first expand, cached after.
    function DirTree({ tree, disabled, showHidden, onRowClick, onChevronClick, onRetry }) {
      const rows = flattenVisibleTree(tree, showHidden);
      const renderRow = (row) => {
        const { node, depth, expanded, selected, leaf } = row;
        const indent = Math.min(depth, 12);
        return h('div', {
          key: node.path, role: 'treeitem',
          'aria-expanded': leaf ? undefined : expanded,
          'aria-selected': selected, 'aria-level': depth + 1,
          'data-path': node.path, tabIndex: selected ? 0 : -1,
          className: 'dsh-ssh-dir',
          'aria-label': t('pickerEnterFolder', { name: node.name }),
          style: { ...P.row(selected), '--dsh-ssh-depth': indent },
          title: node.path,
          onClick: () => { if (!disabled) onRowClick(node); },
        },
          Array.from({ length: indent }, (_, i) => h('span', {
            key: i, className: 'dsh-ssh-guide', 'aria-hidden': 'true',
            style: { '--i': i },
          })),
          leaf
            ? h('span', { style: { width: 16, flex: 'none' } })
            : h('span', {
              'data-chevron': node.path, 'aria-hidden': 'true',
              className: 'dsh-ssh-chevron',
              style: P.chevron(expanded),
              onClick: (event) => {
                event.stopPropagation();
                if (!disabled) onChevronClick(node);
              },
            }, h(ChevronIcon, null)),
          h(FolderIcon, { open: expanded, selected }),
          h('span', { style: P.rowName }, node.name));
      };
      const auxRow = (row, key, content) => h('div', {
        key, className: 'dsh-ssh-dir',
        style: {
          ...P.row(false), cursor: 'default',
          '--dsh-ssh-depth': Math.min(row.depth + 1, 12),
        },
      }, content);
      return h('div', {
        style: P.list, role: 'tree', className: 'dsh-ssh-picker-tree',
        'aria-label': t('pickerTitle'),
      }, rows.flatMap((row) => {
        const out = [renderRow(row)];
        if (!row.expanded) return out;
        if (row.loading) {
          out.push(auxRow(row, `${row.node.path}-loading`,
            h(React.Fragment, null,
              h('span', { className: 'dsh-ssh-spinner', 'aria-hidden': 'true' }),
              h('span', { style: { ...styles.muted, fontSize: 12 } },
                t('pickerLoading')))));
        } else if (row.error) {
          out.push(auxRow(row, `${row.node.path}-error`,
            h(React.Fragment, null,
              h('span', { style: { ...P.error, padding: 0 }, role: 'alert' }, row.error),
              h('button', {
                type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
                disabled, onClick: () => onRetry(row.node),
              }, t('pickerRetry')))));
        } else if (row.leaf) {
          out.push(auxRow(row, `${row.node.path}-empty`,
            h('span', { style: { ...styles.muted, fontSize: 12 } },
              t('pickerNoSubfolders'))));
        }
        return out;
      }));
    }

    function DirectoryFlowPicker({ open, busy, onPicked, onCancel, flowContext }) {
      const [tab, setTab] = React.useState('local');
      const [hosts, setHosts] = React.useState(undefined);
      const [recent, setRecent] = React.useState([]);
      const [favorites, setFavorites] = React.useState(loadFavorites);
      const [form, setForm] = React.useState({ name: '', host: '', remotePath: '~/' });
      const [working, setWorking] = React.useState(false);
      const [message, setMessage] = React.useState(undefined);
      const [showHidden, setShowHidden] = React.useState(false);
      // Explorer-tree state per tab (nodes/expanded/selected/cache).
      // error = root browse failure for that tab (Retry affordance);
      // kept per tab so a background tab's failure never blanks or
      // mislabels the other tab.
      const [localView, setLocalView] = React.useState({ tree: null, error: null });
      const [remoteView, setRemoteView] = React.useState({ tree: null, error: null });
      const [pathDraft, setPathDraft] = React.useState(null);
      const [folderDraft, setFolderDraft] = React.useState(null);
      const [creatingFolder, setCreatingFolder] = React.useState(false);
      const [createError, setCreateError] = React.useState(null);
      const [cloneDraft, setCloneDraft] = React.useState(null);
      const [cloneJob, setCloneJob] = React.useState(null);
      const [cloneError, setCloneError] = React.useState(null);
      // Browse discipline (0.6.3 audit): sequence + generation are
      // PER TAB (a Remote navigate must not cancel a pending Local
      // browse), every children fetch carries a host/path/generation
      // token and stale results are discarded instead of overwriting
      // or poisoning the current host's cache.
      const ctxRef = React.useState(() => ({
        current: {
          tab: 'local', remoteHost: '',
          seq: { local: 0, remote: 0 },
          generation: { local: 0, remote: 0 },
          pending: { local: false, remote: false },
          pendingNav: 0, fetchSeq: 0, latestFetch: {},
          remoteStartedFor: null,
        },
      }))[0];
      const ctx = ctxRef.current;
      ctx.tab = tab;
      ctx.remoteHost = form.host;
      const cloneGuardRef = React.useState(() => ({ current: createClonePollGuard() }))[0];

      const view = tab === 'local' ? localView : remoteView;
      const targetPath = view.tree?.selectedPath
        ?? (tab === 'remote' ? form.remotePath : '');
      // The footer/actions target is real only when the selected node
      // exists in the current tab's tree. Root-browse error / host
      // switch in flight => no selection, actions disabled, and the
      // footer never shows a previous host's path.
      const hasSelection = Boolean(view.tree?.nodes?.[targetPath]);
      const targetName = view.tree?.nodes[targetPath]?.name
        ?? (targetPath ? (breadcrumbs(targetPath).at(-1)?.label ?? targetPath) : '');

      const fetchLevel = React.useCallback(async (which, path, hostKey) => {
        if (which === 'local') {
          const payload = await fetchJson('/dsh-ssh/local/browse', {
            method: 'POST', body: JSON.stringify({ path: path || '~' }),
          });
          return payload.result;
        }
        const payload = await fetchJson('/dsh-ssh/picker/browse', {
          method: 'POST', body: JSON.stringify({ host: hostKey, path: path || '~' }),
        });
        return payload.result;
      }, []);

      const entriesOf = (level) => level?.entries
        ?? (level?.dirs ?? []).map((name) => ({
          name, hidden: name.startsWith('.'),
          path: `${String(level.path).replace(/\/$/, '')}/${name}`,
        }));
      const rootEntryOf = (level) => ({
        name: breadcrumbs(level.path).at(-1)?.label ?? level.path,
        path: level.path, hidden: false,
      });
      const updateTree = (which, fn) => {
        const setter = which === 'local' ? setLocalView : setRemoteView;
        setter((prev) => (prev.tree ? { ...prev, tree: fn(prev.tree) } : prev));
      };
      const syncRemoteForm = (path, hostKey) => {
        setForm((prev) => ({
          ...prev, host: hostKey ?? prev.host, remotePath: path,
          name: prev.nameTouched ? prev.name
            : defaultWorkspaceName(path, hostKey ?? prev.host),
        }));
      };

      // Root the tree at a directory (tab open, host change, favorite,
      // or a path jump outside the current root). Per-tab sequence:
      // navigating one tab never cancels the other's pending browse,
      // and the result lands even if the user switched tabs meanwhile.
      const navigate = React.useCallback(async (which, path, hostKey) => {
        const seq = ++ctx.seq[which];
        ctx.generation[which]++; // invalidate in-flight children fetches
        ctx.pending[which] = true;
        ctx.pendingNav++;
        setWorking(true);
        if (ctx.tab === which) setMessage(undefined);
        const setter = which === 'local' ? setLocalView : setRemoteView;
        try {
          const level = await fetchLevel(which, path, hostKey);
          if (seq !== ctx.seq[which]) return false;
          if (which === 'remote' && hostKey && ctx.remoteHost !== hostKey) return false;
          setter({
            tree: createTreeState(rootEntryOf(level), entriesOf(level),
              level.truncated),
            error: null,
          });
          if (ctx.tab === which) setPathDraft(null);
          if (which === 'remote') syncRemoteForm(level.path, hostKey);
          return true;
        } catch (error) {
          if (seq !== ctx.seq[which]) return false;
          if (which === 'remote' && hostKey && ctx.remoteHost !== hostKey) return false;
          const text = String(error?.message ?? error);
          // Keep an existing tree (failed re-root); a cleared tree
          // (host switch / first load) stays null => actions disabled.
          setter((prev) => ({ ...prev, error: text }));
          if (ctx.tab === which) setMessage(text);
          return false;
        } finally {
          if (seq === ctx.seq[which]) ctx.pending[which] = false;
          ctx.pendingNav = Math.max(0, ctx.pendingNav - 1);
          if (ctx.pendingNav === 0) setWorking(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [fetchLevel]);

      // Start (or restart) the Remote tab on a host at an explicit
      // path: selection/root/cache reset first, so a previous host's
      // path can never be browsed, shown, or submitted on this host.
      const startRemote = (hostKey, path) => {
        ctx.remoteStartedFor = hostKey;
        ctx.remoteHost = hostKey;
        setRemoteView({ tree: null, error: null });
        setMessage(undefined);
        setForm((prev) => ({
          ...prev, host: hostKey, remotePath: path, name: '', nameTouched: false,
        }));
        navigate('remote', path, hostKey);
      };
      const hostDefaultPath = (hostKey) => {
        const host = (hosts ?? []).find((x) => (x.id ?? x.name) === hostKey);
        return host?.remoteDir || host?.defaultCwd || '~/';
      };

      // Lazy-load a node's children once; collapse keeps the cache, so
      // re-expand is instant and does not refetch (force = refresh).
      // Token check on landing: generation (host switch / re-root),
      // host, and latest-fetch-per-path (a slow Refresh superseded by
      // the create-flow fetch, or vice versa) — stale results are
      // discarded, never written into the current tree/cache.
      const fetchChildren = async (which, path, hostKey, force) => {
        const current = (which === 'local' ? localView : remoteView).tree;
        const node = current?.nodes[path];
        if (!force && node && Array.isArray(node.children)) return true;
        const key = `${which}|${hostKey ?? ''}|${path}`;
        const id = ++ctx.fetchSeq;
        ctx.latestFetch[key] = id;
        const generation = ctx.generation[which];
        const isCurrent = () => ctx.generation[which] === generation
          && ctx.latestFetch[key] === id
          && (which !== 'remote' || ctx.remoteHost === hostKey);
        updateTree(which, (tree) => (tree.nodes[path]
          ? treeSetLoading(tree, path, true) : tree));
        try {
          const level = await fetchLevel(which, path, hostKey);
          if (!isCurrent()) return false;
          updateTree(which, (tree) => (tree.nodes[path]
            ? treeSetChildren(tree, path, entriesOf(level), level.truncated)
            : tree));
          return true;
        } catch (error) {
          if (!isCurrent()) return false;
          updateTree(which, (tree) => (tree.nodes[path]
            ? treeSetLoading(tree, path, false, String(error?.message ?? error))
            : tree));
          return false;
        }
      };
      const toggleNode = (node) => {
        const tree = view.tree;
        if (!tree) return;
        const expanded = tree.expanded[node.path] === true;
        if (expanded) {
          // Collapsing an ancestor must not hide the selection while
          // Open/New/Clone still target it: selection moves to the
          // collapsed (visible) folder.
          const hiddenSelection = tree.selectedPath !== node.path
            && isPathUnder(tree.selectedPath, node.path);
          updateTree(tab, (t2) => {
            const collapsed = treeSetExpanded(t2, node.path, false);
            return hiddenSelection ? treeSelect(collapsed, node.path) : collapsed;
          });
          if (hiddenSelection && tab === 'remote') syncRemoteForm(node.path, form.host);
          return;
        }
        updateTree(tab, (t2) => treeSetExpanded(t2, node.path, true));
        fetchChildren(tab, node.path, form.host);
      };
      const selectNode = (node) => {
        updateTree(tab, (tree) => treeSelect(tree, node.path));
        if (tab === 'remote') syncRemoteForm(node.path, form.host);
      };
      // VS Code: click folder = select + toggle; chevron = toggle only.
      const rowClick = (node) => {
        selectNode(node);
        const leaf = Array.isArray(node.children) && node.children.length === 0;
        if (!leaf) toggleNode(node);
      };
      const jumpToPath = async (rawPath) => {
        const tree = view.tree;
        const which = tab;
        const hostKey = form.host;
        const generation = ctx.generation[which];
        const stale = () => ctx.generation[which] !== generation
          || (which === 'remote' && ctx.remoteHost !== hostKey);
        setWorking(true); setMessage(undefined);
        try {
          const level = await fetchLevel(which, rawPath, hostKey);
          if (stale()) return; // host/root changed while browsing
          const target = level.path;
          setPathDraft(null);
          if (!tree || !isPathUnder(target, tree.rootPath)) {
            await navigate(which, target, hostKey); // re-root outside
            return;
          }
          // Expand ancestors (lazy-loading each), select the target,
          // cache its children without expanding it (reveal semantics).
          const chain = ancestorPaths(tree.rootPath, target) ?? [target];
          for (const ancestor of chain.slice(0, -1)) {
            if (stale()) return;
            updateTree(which, (t2) => treeSetExpanded(t2, ancestor, true));
            await fetchChildren(which, ancestor, hostKey);
          }
          if (stale()) return;
          // Reveal must be visible even when a parent's cached
          // children predate the folder (created externally): insert
          // any missing chain link into its parent's child list.
          updateTree(which, (t2) => {
            let next = t2;
            for (let i = 1; i < chain.length; i++) {
              const name = breadcrumbs(chain[i]).at(-1)?.label ?? chain[i];
              next = treeEnsureNode(next, chain[i - 1], {
                name, path: chain[i], hidden: name.startsWith('.'),
              });
              next = treeSetExpanded(next, chain[i - 1], true);
            }
            return treeSelect(
              treeSetChildren(next, target, entriesOf(level), level.truncated),
              target);
          });
          if (which === 'remote') syncRemoteForm(target, hostKey);
        } catch (error) {
          if (!stale()) setMessage(String(error?.message ?? error));
        } finally { if (!stale() && ctx.pendingNav === 0) setWorking(false); }
      };
      const refreshSelected = async () => {
        if (!view.tree || !targetPath) return;
        updateTree(tab, (tree) => treeSetExpanded(tree, targetPath, true));
        await fetchChildren(tab, targetPath, form.host, true);
      };

      const loadHosts = React.useCallback(async () => {
        try {
          const payload = await fetchJson('/dsh-ssh/picker');
          const list = payload.hosts ?? [];
          setHosts(list);
          setRecent(payload.recentFolders ?? []);
          setForm((prev) => ({
            ...prev,
            host: prev.host || (list[0]?.id ?? list[0]?.name ?? ''),
            remotePath: prev.remotePath === '~/' && (list[0]?.remoteDir || list[0]?.defaultCwd)
              ? (list[0].remoteDir || list[0].defaultCwd) : prev.remotePath,
          }));
        } catch (error) {
          setHosts([]);
          setMessage(String(error?.message ?? error));
        }
      }, []);

      React.useEffect(() => {
        if (!open) return;
        ensureStyles();
        setMessage(undefined);
        setShowHidden(false);
        setPathDraft(null);
        setFolderDraft(null);
        setCloneDraft(null);
        setCloneJob(null);
        if (hosts === undefined) loadHosts();
        if (!localView.tree && !ctx.pending.local) navigate('local', '~');
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open]);
      React.useEffect(() => {
        if (!open || tab !== 'remote' || remoteView.tree || !form.host) return;
        if (ctx.pending.remote || ctx.remoteStartedFor === form.host) return;
        ctx.remoteStartedFor = form.host;
        navigate('remote', hostDefaultPath(form.host), form.host);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open, tab, form.host, hosts]);
      // Keep the selected row in view (deep reveal / new folder).
      React.useEffect(() => {
        if (!open || !hasSelection) return;
        if (typeof document !== 'undefined') {
          scrollSelectedIntoView(document, targetPath);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open, tab, targetPath, hasSelection]);
      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          if (folderDraft !== null || cloneDraft !== null) return; // subdialog owns Esc
          if (pathDraft !== null) { setPathDraft(null); return; }
          onCancel();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [open, onCancel, pathDraft, folderDraft, cloneDraft]);
      // Clone progress polling while the clone dialog is up.
      React.useEffect(() => {
        if (!cloneJob || cloneJob.status !== 'running') return undefined;
        const timer = setInterval(async () => {
          if (!cloneGuardRef.current.tryAcquire()) return; // poll in flight
          try {
            const payload = await fetchJson('/dsh-ssh/clone', {
              method: 'POST', body: JSON.stringify({ action: 'status', id: cloneJob.id }),
            });
            setCloneJob(payload.result);
            if (payload.result.status === 'done') finishClone(payload.result);
            if (payload.result.status === 'failed') {
              setCloneError(payload.result.error ?? 'Clone failed');
            }
          } catch (error) { setCloneError(String(error?.message ?? error)); }
          finally { cloneGuardRef.current.release(); }
        }, 1000);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [cloneJob?.id, cloneJob?.status]);

      if (!open) return null;

      const hostName = (key) => (hosts ?? []).find((x) => (x.id ?? x.name) === key)?.name ?? key;
      const isFavorite = favorites.some((f) => f.host === form.host && f.remotePath === targetPath);
      const toggleFavorite = () => {
        const next = isFavorite
          ? favorites.filter((f) => !(f.host === form.host && f.remotePath === targetPath))
          : [{ host: form.host, remotePath: targetPath }, ...favorites].slice(0, 12);
        setFavorites(next);
        saveFavorites(next);
      };

      const confirmTarget = async () => {
        if (!hasSelection) return;
        if (tab === 'local') { onPicked(targetPath); return; }
        setWorking(true); setMessage(undefined);
        try {
          const name = form.name.trim() || defaultWorkspaceName(targetPath, form.host);
          const payload = await fetchJson('/dsh-ssh/picker/create', {
            method: 'POST',
            body: JSON.stringify({
              name, host: form.host, remotePath: targetPath,
              register: flowContext !== 'edit-project',
            }),
          });
          if (!payload.placeholderPath) throw new Error('created, but no placeholder path returned');
          onPicked(payload.placeholderPath);
        } catch (error) { setMessage(String(error?.message ?? error)); }
        finally { setWorking(false); }
      };

      const confirmCreateFolder = async () => {
        const name = folderDraft ?? '';
        if (folderNameError(name) || creatingFolder) return;
        setCreatingFolder(true); setCreateError(null);
        try {
          const created = tab === 'local'
            ? (await fetchJson('/dsh-ssh/local/mkdir', {
              method: 'POST', body: JSON.stringify({ parentPath: targetPath, name }),
            })).result
            : (await fetchJson('/dsh-ssh/picker/mkdir', {
              method: 'POST',
              body: JSON.stringify({ host: form.host, parentPath: targetPath, name }),
            })).result;
          setFolderDraft(null);
          if (name.startsWith('.')) setShowHidden(true);
          // Expand the parent (refreshing its children) + select new.
          updateTree(tab, (tree) => treeSetExpanded(tree, targetPath, true));
          await fetchChildren(tab, targetPath, form.host, true);
          updateTree(tab, (tree) => treeSelect(
            treeEnsureNode(tree, targetPath,
              { name, path: created.path, hidden: name.startsWith('.'), local: true }),
            created.path));
          if (tab === 'remote') syncRemoteForm(created.path, form.host);
        } catch (error) { setCreateError(String(error?.message ?? error)); }
        finally { setCreatingFolder(false); }
      };

      const startClone = async () => {
        if (!cloneDraft?.url?.trim() || cloneJob?.status === 'running') return;
        setCloneError(null);
        try {
          const payload = await fetchJson('/dsh-ssh/clone', {
            method: 'POST',
            body: JSON.stringify({
              action: 'start', kind: tab, host: form.host,
              parentPath: targetPath, url: cloneDraft.url.trim(),
              name: cloneDraft.name.trim() || undefined,
              branch: cloneDraft.branch.trim() || undefined,
              shallow: cloneDraft.shallow === true,
            }),
          });
          setCloneJob(payload.result);
          if (payload.result.status === 'done') finishClone(payload.result);
        } catch (error) { setCloneError(String(error?.message ?? error)); }
      };
      const finishClone = async (job) => {
        if (!cloneGuardRef.current.latchFinish(job.id)) return; // once per job
        try {
          if (job.kind === 'local') { onPicked(job.targetPath); return; }
          const payload = await fetchJson('/dsh-ssh/picker/create', {
            method: 'POST',
            body: JSON.stringify({
              name: defaultWorkspaceName(job.targetPath, form.host),
              host: form.host, remotePath: job.targetPath,
              register: flowContext !== 'edit-project',
            }),
          });
          if (!payload.placeholderPath) throw new Error('cloned, but workspace creation returned no path');
          onPicked(payload.placeholderPath);
        } catch (error) { setCloneError(String(error?.message ?? error)); }
      };
      const cancelClone = async () => {
        if (!cloneJob) { setCloneDraft(null); return; }
        try {
          const payload = await fetchJson('/dsh-ssh/clone', {
            method: 'POST', body: JSON.stringify({ action: 'cancel', id: cloneJob.id }),
          });
          setCloneJob(payload.result);
        } catch (error) { setCloneError(String(error?.message ?? error)); }
      };
      const cleanupAndRetryClone = async () => {
        if (!cloneJob) return;
        setCloneError(null);
        try {
          await fetchJson('/dsh-ssh/clone', {
            method: 'POST', body: JSON.stringify({ action: 'cleanup', id: cloneJob.id }),
          });
          setCloneJob(null);
          await startClone();
        } catch (error) { setCloneError(String(error?.message ?? error)); }
      };

      const crumbs = hasSelection ? breadcrumbs(targetPath) : [];
      const onListKeyDown = (event) => {
        const tag = String(event.target?.tagName ?? '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
        if (!view.tree) return;
        const rows = flattenVisibleTree(view.tree, showHidden);
        const index = rows.findIndex((r) => r.node.path === targetPath);
        const focusRow = (path) => {
          const el = [...event.currentTarget.querySelectorAll('[data-path]')]
            .find((n) => n.dataset?.path === path);
          if (el) el.focus();
        };
        const moveTo = (row) => {
          if (!row) return;
          selectNode(row.node);
          focusRow(row.node.path);
        };
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (event.altKey && event.key === 'ArrowUp') {
            moveTo(rows.find((r) => r.node.path === parentPath(targetPath)));
            return;
          }
          moveTo(rows[index + (event.key === 'ArrowDown' ? 1 : -1)]);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          const row = rows[index];
          if (!row || row.leaf) return;
          if (!row.expanded) toggleNode(row.node);
          else moveTo(rows[index + 1]?.depth > row.depth ? rows[index + 1] : null);
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'Backspace') {
          event.preventDefault();
          const row = rows[index];
          if (row?.expanded && event.key === 'ArrowLeft') toggleNode(row.node);
          else moveTo(rows.find((r) => r.node.path === parentPath(targetPath)));
          return;
        }
        if (event.key === 'Enter') {
          // Enter opens the selected folder as the workspace.
          event.preventDefault();
          confirmTarget();
        }
      };
      const folderChips = (label, items) => items.length
        ? h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 6, flex: 'none',
            padding: '8px 24px 0', flexWrap: 'wrap',
          },
        },
          h('span', { style: styles.label }, label),
          items.map((item, i) => h('button', {
            key: `${item.host}-${item.remotePath}-${i}`, type: 'button',
            className: 'dsh-ssh-btn', style: styles.chip, disabled: working,
            title: `${hostName(item.hostId ?? item.host)}:${item.remotePath}`,
            onClick: () => startRemote(item.hostId ?? item.host, item.remotePath),
          }, `${hostName(item.hostId ?? item.host)}:${item.remotePath}`)))
        : null;

      const retryCurrentTab = () => {
        if (tab === 'local') {
          if (!ctx.pending.local) navigate('local', '~');
        } else if (form.host && !ctx.pending.remote) {
          startRemote(form.host, hostDefaultPath(form.host));
        }
      };
      const switchTab = (value) => {
        ctx.tab = value;
        setTab(value);
        setPathDraft(null);
        setMessage(undefined);
        // Returning to an empty/error tab retries its root browse
        // instead of leaving a permanently blank, disabled picker.
        if (value === 'local' && !localView.tree && !ctx.pending.local) {
          navigate('local', '~');
        }
        if (value === 'remote' && !remoteView.tree && form.host
          && !ctx.pending.remote && remoteView.error) {
          startRemote(form.host, hostDefaultPath(form.host));
        }
      };

      const subDialogOpen = folderDraft !== null || cloneDraft !== null;
      const footerDisabled = working || busy || subDialogOpen;

      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,0.45)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 12,
        },
        onClick: (event) => { if (event.target === event.currentTarget && !subDialogOpen) onCancel(); },
      },
      h('div', {
        role: 'dialog', 'aria-label': t('pickerTitle'), 'aria-modal': 'true',
        className: 'dsh-ssh-picker-dialog', style: P.dialog,
      },
        h('div', { style: P.header, className: 'dsh-ssh-picker-header' },
          h('div', { style: P.titleRow, className: 'dsh-ssh-picker-titlerow' },
            h('h2', { style: P.title, className: 'dsh-ssh-picker-title' }, t('pickerTitle')),
            h('div', { style: P.segmented, role: 'tablist' },
              ['local', 'remote'].map((value) => h('button', {
                key: value, type: 'button', role: 'tab',
                'aria-selected': tab === value, style: P.segment(tab === value),
                className: 'dsh-ssh-picker-segment',
                onClick: () => switchTab(value),
              }, t(value === 'local' ? 'tabLocal' : 'tabRemote'))))),
          h('div', {
            style: { ...P.crumbBar, ...(pathDraft !== null ? P.crumbBarEditing : {}) },
          },
            pathDraft === null
              ? h(React.Fragment, null,
                h('span', { style: P.crumbTrail, role: 'navigation' },
                  crumbs.map((crumb, i) => h('span', {
                    key: `${crumb.path}-${i}`,
                    style: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' },
                  },
                    i > 0 ? h(ChevronIcon, null) : null,
                    h('button', {
                      type: 'button', className: 'dsh-ssh-crumb',
                      'aria-current': i === crumbs.length - 1 ? 'page' : undefined,
                      style: i === crumbs.length - 1
                        ? { ...P.crumb, color: V.text, fontWeight: 600 } : P.crumb,
                      disabled: footerDisabled,
                      onClick: () => jumpToPath(crumb.path),
                    }, crumb.label === '~' ? t('pickerHome') : crumb.label)))),
                h('button', {
                  type: 'button', style: P.crumbEditZone,
                  'aria-label': t('pickerEditPath'), title: t('pickerEditPath'),
                  disabled: footerDisabled || !hasSelection,
                  onClick: () => setPathDraft(`${String(targetPath ?? '').replace(/\/?$/, '/')}`),
                }, h(PencilIcon, null)))
              : h('input', {
                style: P.pathInput, value: pathDraft, autoFocus: true,
                'aria-label': t('pickerEditPath'),
                onChange: (e) => setPathDraft(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' && pathDraft.trim()) {
                    e.preventDefault();
                    const target = pathDraft;
                    jumpToPath(target);
                  }
                  if (e.key === 'Escape') { e.stopPropagation(); setPathDraft(null); }
                },
              }))),
        tab === 'remote' && hosts?.length ? h('div', { style: P.hostBar, className: 'dsh-ssh-picker-hostbar' },
          h('span', { style: { ...styles.label, alignSelf: 'center' } }, t('wsHost')),
          h('select', {
            className: 'dsh-ssh-input', 'aria-label': t('wsHost'),
            style: { ...styles.input, flex: '2 1 220px', width: 'auto' }, value: form.host,
            onChange: (e) => startRemote(e.target.value, hostDefaultPath(e.target.value)),
          }, hosts.map((host) => h('option', {
            key: host.id ?? host.name, value: host.id ?? host.name,
          }, `${host.hostKeyTrusted ? '●' : '○'} ${host.name} (${host.username}@${host.host})`
            + (host.lastLatencyMs != null ? ` · ${host.lastLatencyMs} ms` : '')))),
          h('input', {
            className: 'dsh-ssh-input', 'aria-label': t('wsName'),
            style: { ...styles.input, flex: '1 1 140px', width: 'auto' }, value: form.name,
            placeholder: defaultWorkspaceName(targetPath, form.host),
            onChange: (e) => setForm((prev) => ({ ...prev, name: e.target.value, nameTouched: true })),
          }),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
            disabled: footerDisabled || !hasSelection, onClick: toggleFavorite,
          }, isFavorite ? t('favoriteRemove') : t('favoriteAdd'))) : null,
        tab === 'remote' ? folderChips(t('favoriteFolders'), favorites) : null,
        tab === 'remote' ? folderChips(t('recentFolders'), recent) : null,
        h('div', { style: P.content, className: 'dsh-ssh-picker-content', onKeyDown: onListKeyDown },
          tab === 'remote' && hosts !== undefined && hosts.length === 0
            ? h('div', { style: styles.empty },
              h('p', { style: { ...styles.muted, margin: 0 } }, t('pickerNoHosts')))
            : view.tree ? h(DirTree, {
              tree: view.tree, disabled: footerDisabled, showHidden,
              onRowClick: rowClick, onChevronClick: toggleNode,
              onRetry: (node) => fetchChildren(tab, node.path, form.host, true),
            }) : h('div', { style: P.list },
              view.error
                ? h('div', {
                  style: {
                    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                  },
                },
                  h('span', { style: { ...P.error, padding: 0 }, role: 'alert' }, view.error),
                  h('button', {
                    type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
                    disabled: working, onClick: retryCurrentTab,
                  }, t('pickerRetry')))
                : h('div', { style: P.status, role: 'status' }, t('pickerLoading'))),
          view.tree?.nodes[targetPath]?.truncated
            ? h('div', { style: P.status, role: 'status' }, t('pickerTruncated')) : null,
          message && message !== view.error
            ? h('div', { style: P.error, role: 'alert' }, message) : null,
          working ? h('div', { style: P.loadingFloat, role: 'status' }, t('pickerLoading')) : null),
        h('div', { style: P.footer, className: 'dsh-ssh-picker-footer' },
          hasSelection ? h('div', {
            style: P.currentHint, title: targetPath, role: 'status',
          }, t('pickerCurrent', { path: targetPath })) : null,
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
            disabled: footerDisabled || !hasSelection,
            onClick: () => { setFolderDraft(''); setCreateError(null); },
          }, h(PlusIcon, null), t('newFolder')),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
            disabled: footerDisabled || !hasSelection || (tab === 'remote' && !hosts?.length),
            onClick: () => {
              setCloneDraft({ url: '', name: '', branch: '', shallow: false });
              setCloneJob(null); setCloneError(null);
            },
          }, h(CloneIcon, null), t('cloneRepo')),
          h('button', {
            type: 'button', style: P.hiddenToggle(false),
            disabled: footerDisabled || !hasSelection, onClick: refreshSelected,
          }, t('pickerRefresh')),
          h('button', {
            type: 'button', style: P.hiddenToggle(showHidden),
            'aria-pressed': showHidden, disabled: footerDisabled,
            onClick: () => setShowHidden((prev) => !prev),
          }, t('pickerShowHidden'), showHidden ? h(CheckIcon, null) : null),
          h('span', { style: { flex: '1 1 0' } }),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn',
            style: { ...P.outlineBtn, ...P.footerAction },
            disabled: busy, onClick: () => onCancel(),
          }, t('pickerCancel')),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn',
            style: { ...P.primaryBtn, ...P.footerAction },
            disabled: footerDisabled || !hasSelection || (tab === 'remote' && !hosts?.length),
            onClick: confirmTarget,
          }, tab === 'local' ? t('pickerOpen') : t('pickerCreate')))),
      folderDraft !== null ? h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 1001, background: 'rgba(0,0,0,0.35)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        },
        onClick: (event) => {
          if (event.target === event.currentTarget && !creatingFolder) setFolderDraft(null);
        },
      }, h('div', {
        role: 'dialog', 'aria-label': t('newFolder'), 'aria-modal': 'true', style: P.subDialog,
      }, h('div', { style: P.subBody },
        h('h3', { style: P.subTitle }, t('newFolder')),
        h('p', { style: P.subIn }, t('createIn', { name: targetName })),
        h('input', {
          style: P.subInput, value: folderDraft, autoFocus: true,
          'aria-label': t('folderName'), placeholder: t('untitledFolder'),
          disabled: creatingFolder,
          onChange: (e) => setFolderDraft(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter') { e.preventDefault(); confirmCreateFolder(); }
            if (e.key === 'Escape') { e.stopPropagation(); if (!creatingFolder) setFolderDraft(null); }
          },
        }),
        folderDraft && folderNameError(folderDraft)
          ? h('div', { style: P.error, role: 'alert' }, folderNameError(folderDraft)) : null,
        createError ? h('div', { style: P.error, role: 'alert' }, createError) : null,
        h('div', { style: P.subActions },
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
            disabled: creatingFolder, onClick: () => setFolderDraft(null),
          }, t('pickerCancel')),
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.primaryBtn,
            disabled: creatingFolder || !!folderNameError(folderDraft),
            onClick: confirmCreateFolder,
          }, t('create')))))) : null,
      cloneDraft !== null ? h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 1001, background: 'rgba(0,0,0,0.35)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        },
      }, h('div', {
        role: 'dialog', 'aria-label': t('cloneTitle'), 'aria-modal': 'true',
        style: { ...P.subDialog, width: 'min(460px, calc(100vw - 32px))' },
      }, h('div', { style: P.subBody },
        h('h3', { style: P.subTitle }, t('cloneTitle')),
        h('p', { style: P.subIn }, t('cloneIn', { name: targetName })),
        h(Field, { label: t('cloneUrl') },
          h('input', {
            style: P.subInput, value: cloneDraft.url, autoFocus: true,
            placeholder: 'https://github.com/owner/repo.git',
            disabled: cloneJob?.status === 'running',
            onChange: (e) => setCloneDraft((prev) => ({
              ...prev, url: e.target.value,
              name: prev.nameTouched ? prev.name : deriveCloneNameClient(e.target.value),
            })),
          })),
        h('p', { style: { ...styles.muted, margin: 0 } }, t('cloneUrlHint')),
        cloneUrlHasCredentials(cloneDraft.url)
          ? h('div', { style: styles.toast('warn'), role: 'alert' }, t('cloneCredWarn')) : null,
        h('div', { style: styles.grid },
          h(Field, { label: t('cloneFolder') },
            h('input', {
              className: 'dsh-ssh-input', style: styles.input, value: cloneDraft.name,
              disabled: cloneJob?.status === 'running',
              onChange: (e) => setCloneDraft((prev) => ({
                ...prev, name: e.target.value, nameTouched: true,
              })),
            })),
          h(Field, { label: t('cloneBranch') },
            h('input', {
              className: 'dsh-ssh-input', style: styles.input, value: cloneDraft.branch,
              disabled: cloneJob?.status === 'running',
              onChange: (e) => setCloneDraft((prev) => ({ ...prev, branch: e.target.value })),
            }))),
        h('label', { style: { ...styles.row, fontSize: 13 } },
          h('input', {
            type: 'checkbox', checked: cloneDraft.shallow === true,
            disabled: cloneJob?.status === 'running',
            onChange: (e) => setCloneDraft((prev) => ({ ...prev, shallow: e.target.checked })),
          }), t('cloneShallow')),
        cloneJob ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', {
            style: styles.muted, role: 'status',
            className: cloneJob.status === 'running' ? 'dsh-ssh-pulse' : undefined,
          }, cloneJob.status === 'running' ? t('cloneRunning')
            : cloneJob.status === 'done' ? t('cloneDone') : `Clone ${cloneJob.status}`),
          cloneJob.log ? h('pre', { style: styles.output }, cloneJob.log) : null) : null,
        cloneError ? h('div', { style: P.error, role: 'alert' }, cloneError) : null,
        h('div', { style: P.subActions },
          cloneJob?.status === 'running'
            ? h('button', {
              type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
              onClick: cancelClone,
            }, t('cloneCancel'))
            : h('button', {
              type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
              onClick: () => { setCloneDraft(null); setCloneJob(null); },
            }, t('pickerCancel')),
          (cloneJob?.status === 'cancelled' || cloneJob?.status === 'failed')
            ? h('button', {
              type: 'button', className: 'dsh-ssh-btn', style: P.outlineBtn,
              onClick: cleanupAndRetryClone,
            }, t('cloneCleanupRetry')) : null,
          h('button', {
            type: 'button', className: 'dsh-ssh-btn', style: P.primaryBtn,
            disabled: !cloneDraft.url.trim() || cloneJob?.status === 'running'
              || !!folderNameError(cloneDraft.name || deriveCloneNameClient(cloneDraft.url)),
            onClick: startClone,
          }, t('cloneStart')))))) : null);
    }

    function apply(ctx) {
      const locale = ctx.locale;
      if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        const registerDictionaries = () => {
          const disposers = [
            locale.register(LOCALE_NS, 'en', en),
          ].filter((dispose) => typeof dispose === 'function');
          return () => { for (const dispose of disposers) dispose(); };
        };
        if (typeof ctx.effect === 'function') ctx.effect(registerDictionaries, 'dsh-ssh: dictionaries');
        else registerDictionaries();
        const bound = locale.bind(LOCALE_NS);
        if (typeof bound === 'function') {
          translate = (key, params) => fill(bound(key, params) ?? en[key] ?? key, params);
        }
      }
      const registerSection = () => ctx.slots.inject('settings.section', () => ctx.slots.register(
        {
          name: 'settings.section',
          id: SECTION_ID,
          order: 13,
          label: () => t('nav'),
          locale: LOCALE_NS,
        },
        () => h(SshSettings, null),
      ));
      if (typeof ctx.effect === 'function') ctx.effect(registerSection, 'dsh-ssh: settings section');
      else registerSection();
      // Directory-flow occupant: replaces Select Workspace Directory with
      // Local/Remote tabs (dsh-remote mechanism, priority -100). Guarded:
      // hosts without these slots never fire inject; Settings stays intact.
      try {
        if (ctx.slots && typeof ctx.slots.inject === 'function'
          && typeof ctx.slots.register === 'function') {
          for (const slot of DIRECTORY_FLOW_SLOTS) {
            // Per-slot guard: a host missing one slot (e.g. rc.4 has no
            // workspace.dialogs.directoryFlow) must not lose the rest.
            try {
              const registerFlow = () => ctx.slots.inject(slot, () => {
                console.info(`[dsh-ssh] directoryFlow registered: ${slot}`);
                return ctx.slots.register(
                  { name: slot, id: DIRECTORY_FLOW_ID, priority: -100, locale: LOCALE_NS },
                  (props) => h(DirectoryFlowPicker, {
                    ...props,
                    flowContext: slot === EDIT_PROJECT_SLOT ? 'edit-project' : 'add-workspace',
                  }),
                );
              });
              if (typeof ctx.effect === 'function') ctx.effect(registerFlow, `dsh-ssh: directoryFlow ${slot}`);
              else registerFlow();
            } catch { /* slot absent on this host; other slots remain */ }
          }
        }
      } catch { /* slot unavailable on this host; /ssh ws create remains */ }
    }

    exports.name = 'dsh-ssh-ui';
    exports.apply = apply;
    exports.inject = ['slots', 'configForms', 'locale'];
    exports.__test = {
      LOCALE_NS, SECTION_ID, DIRECTORY_FLOW_SLOTS, DIRECTORY_FLOW_ID, EDIT_PROJECT_SLOT,
      en, fill, relatedParts, SshSettings, HostForm, EMPTY_FORM, HostCard, JobsPanel,
      WorkspacesPanel, ImportPanel, QuickExec, TunnelsPanel, TunnelForm,
      EMPTY_TUNNEL_FORM, validateTunnelForm, tunnelEndpoint, isLoopbackBind,
      DirectoryFlowPicker, defaultWorkspaceName, DirTree,
      parentPath, isPathUnder, ancestorPaths, createTreeState,
      treeSetChildren, treeSetExpanded, treeSelect, treeEnsureNode,
      flattenVisibleTree, scrollSelectedIntoView,
      deriveCloneNameClient, cloneUrlHasCredentials, folderNameError,
      createClonePollGuard,
      filterHosts, breadcrumbs, validateForm, hostStatus, relativeTime,
      shortFingerprint,
    };
    return module.exports;
  },
});
