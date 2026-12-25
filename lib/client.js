/**
 * client.js — browser half: the "SSH" Settings section (hosts + SSHFS)
 * plus a directory-flow occupant (priority -100, dsh-remote mechanism)
 * that adds a Remote tab to "Select Workspace Directory".
 * Served as-is through package.json `dsh.client` (same mechanism as
 * dsh-custom-api). Host CRUD + test go through the host plugin's
 * same-origin-guarded routes; secrets are write-only from here.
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
      test: 'Test connection',
      testing: 'Testing…',
      enabled: 'Enabled',
      disabled: 'Disabled',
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
      fingerprintUntrusted: 'Host key not trusted yet — Test connection to confirm its fingerprint',
      trustKey: 'Trust host key',
      resetKey: 'Reset host key',
      confirmTrust: 'Trust this host key for {name}?\n\n{keyType} {fingerprint}\n\nOnly confirm if this fingerprint matches the server you expect (check via your provider console or ssh-keygen -lf on the server).',
      confirmChanged: 'WARNING: host key for {name} CHANGED.\n\nTrusted: {trusted}\nServer now presents: {current}\n\nOnly continue if the server was legitimately rebuilt/rekeyed. Trust the new key?',
      confirmReset: 'Forget the trusted host key for {name}? The next Test connection will ask you to confirm the fingerprint again.',
      keyTrusted: '{name}: host key trusted {fingerprint}',
      keyReset: '{name}: host key reset — Test connection to confirm the new fingerprint',
      hasSecret: 'secret stored',
      loading: 'Loading hosts…',
      loadFailed: 'Could not load hosts. Is the dsh-ssh host plugin running?',
      empty: 'No SSH hosts yet. Add one to let the agent offload work.',
      saved: 'Saved {name}.',
      deleted: 'Deleted {name}.',
      testOk: '{name}: OK — {detail}',
      testFail: '{name}: FAILED — {detail}',
      confirmDelete: 'Delete host {name}?',
      jobsTitle: 'Recent offloaded jobs',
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

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: 14, color: 'inherit' },
      title: { fontSize: 16, fontWeight: 600, margin: 0 },
      intro: { opacity: 0.75, margin: 0, lineHeight: 1.5 },
      card: {
        border: '1px solid rgba(127,127,127,0.3)', borderRadius: 10,
        padding: 12, display: 'flex', flexDirection: 'column', gap: 6,
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      grow: { flex: 1, minWidth: 160 },
      muted: { opacity: 0.75, fontSize: 12 },
      button: {
        padding: '6px 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit',
        border: '1px solid rgba(127,127,127,0.45)', background: 'transparent', color: 'inherit',
      },
      input: {
        padding: '7px 10px', borderRadius: 8, font: 'inherit', color: 'inherit',
        border: '1px solid rgba(127,127,127,0.45)', background: 'transparent', width: '100%',
        boxSizing: 'border-box',
      },
      label: { fontSize: 12, opacity: 0.8, display: 'block', marginBottom: 3 },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 },
    };

    // Pruned form (0.3.4): tags / local mountpoint / separate default
    // cwd vs workspace dir / enabled checkbox are gone. Enabled is the
    // list-row toggle; mountpoint derives from the host id; one
    // Remote directory serves as default cwd + SSHFS source.
    const EMPTY_FORM = {
      id: '', name: '', host: '', port: 22, username: '', auth: 'agent',
      keyPath: '', keyPaste: '', password: '', remoteDir: '', notes: '',
      autoMount: false, readOnly: false,
    };

    function Field({ label, children }) {
      return h('label', null, h('span', { style: styles.label }, label), children);
    }

    function HostForm({ initial, onSave, onCancel, busy }) {
      const [form, setForm] = React.useState(initial);
      const set = (key) => (event) => {
        const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
        setForm((prev) => ({ ...prev, [key]: value }));
      };
      const input = (key, props = {}) => h('input', {
        style: styles.input, value: form[key] ?? '', onChange: set(key), ...props,
      });
      return h('div', { style: styles.card },
        h('div', { style: styles.grid },
          h(Field, { label: t('name') }, input('name')),
          h(Field, { label: t('host') }, input('host')),
          h(Field, { label: t('port') }, input('port', { type: 'number', min: 1, max: 65535 })),
          h(Field, { label: t('username') }, input('username')),
          h(Field, { label: t('auth') },
            h('select', { style: styles.input, value: form.auth, onChange: set('auth') },
              h('option', { value: 'agent' }, t('authAgent')),
              h('option', { value: 'keyPath' }, t('authKeyPath')),
              h('option', { value: 'keyPaste' }, t('authKeyPaste')),
              h('option', { value: 'password' }, t('authPassword')))),
          h(Field, { label: t('remoteDir') }, input('remoteDir')),
          h(Field, { label: t('notes') }, input('notes'))),
        form.auth === 'keyPath'
          ? h(Field, { label: t('keyPath') }, input('keyPath')) : null,
        form.auth === 'keyPaste'
          ? h(Field, { label: t('keyPaste') },
            h('textarea', {
              style: { ...styles.input, minHeight: 90, fontFamily: 'monospace' },
              value: form.keyPaste, onChange: set('keyPaste'), autoComplete: 'off',
            })) : null,
        form.auth === 'password'
          ? h(Field, { label: t('password') },
            input('password', { type: 'password', autoComplete: 'new-password' })) : null,
        h('details', null,
          h('summary', { style: { cursor: 'pointer', fontSize: 13, opacity: 0.85 } }, t('sshfsAdvanced')),
          h('label', { style: styles.row },
            h('input', { type: 'checkbox', checked: form.autoMount === true, onChange: set('autoMount') }),
            h('span', null, t('autoMount'))),
          h('label', { style: styles.row },
            h('input', { type: 'checkbox', checked: form.readOnly === true, onChange: set('readOnly') }),
            h('span', null, t('readOnly')))),
        h('div', { style: styles.row },
          h('button', {
            type: 'button', style: styles.button, disabled: busy,
            onClick: () => onSave({ ...form, port: Number(form.port) || 22 }),
          }, t('save')),
          h('button', { type: 'button', style: styles.button, disabled: busy, onClick: onCancel }, t('cancel'))));
    }

    function SshSettings() {
      const [hosts, setHosts] = React.useState(undefined);
      const [jobs, setJobs] = React.useState([]);
      const [workspaces, setWorkspaces] = React.useState({});
      const [wsBusy, setWsBusy] = React.useState(undefined);
      const [loadError, setLoadError] = React.useState(false);
      const [editing, setEditing] = React.useState(undefined); // form initial or null
      const [busy, setBusy] = React.useState(false);
      const [testing, setTesting] = React.useState(undefined);
      const [message, setMessage] = React.useState(undefined);

      const load = React.useCallback(async () => {
        try {
          const payload = await fetchJson('/dsh-ssh/status');
          setHosts(payload.hosts ?? []);
          setJobs(payload.jobs ?? []);
          setWorkspaces(Object.fromEntries((payload.workspaces ?? []).map((w) => [w.hostId ?? w.host, w])));
          setLoadError(false);
        } catch {
          setLoadError(true);
          setHosts([]);
        }
      }, []);
      React.useEffect(() => { load(); }, [load]);

      const save = async (form) => {
        setBusy(true);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts', {
            method: 'POST', body: JSON.stringify(form),
          });
          setHosts(payload.hosts ?? []);
          setEditing(undefined);
          setMessage(t('saved', { name: form.name }));
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };
      const remove = async (host) => {
        if (typeof window !== 'undefined' && window.confirm
          && !window.confirm(t('confirmDelete', { name: host.name }))) return;
        setBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/delete', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name }),
          });
          setHosts(payload.hosts ?? []);
          setMessage(t('deleted', { name: host.name }));
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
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
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/test', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name }),
          });
          const result = payload.result ?? {};
          if (result.needsTrust) {
            // First connect: show fingerprint, trust only on confirm.
            if (!confirm(t('confirmTrust', {
              name: host.name, keyType: result.keyType ?? '', fingerprint: result.fingerprint ?? '',
            }))) {
              setMessage(t('fingerprintUntrusted'));
              return;
            }
            const trusted = await hostKeyAction(host, 'trust');
            setMessage(t('keyTrusted', { name: host.name, fingerprint: trusted.fingerprint ?? '' }));
            await load();
            return test({ ...host, hostKeyTrusted: true });
          }
          if (result.needsReset) {
            if (!confirm(t('confirmChanged', {
              name: host.name, trusted: result.trustedFingerprint ?? '',
              current: result.fingerprint ?? '',
            }))) {
              setMessage(result.detail ?? '');
              return;
            }
            await hostKeyAction(host, 'reset');
            const trusted = await hostKeyAction(host, 'trust');
            setMessage(t('keyTrusted', { name: host.name, fingerprint: trusted.fingerprint ?? '' }));
            await load();
            return test({ ...host, hostKeyTrusted: true });
          }
          setMessage(result.ok
            ? t('testOk', { name: host.name, detail: result.detail ?? '' })
            : t('testFail', { name: host.name, detail: result.detail ?? '' }));
          await load();
        } catch (error) {
          setMessage(t('testFail', { name: host.name, detail: String(error?.message ?? error) }));
        } finally {
          setTesting(undefined);
        }
      };
      const trustKey = async (host) => {
        setBusy(true); setMessage(undefined);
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
          setMessage(t('keyTrusted', { name: host.name, fingerprint: trusted.fingerprint ?? '' }));
          await load();
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const resetKey = async (host) => {
        if (!confirm(t('confirmReset', { name: host.name }))) return;
        setBusy(true); setMessage(undefined);
        try {
          await hostKeyAction(host, 'reset');
          setMessage(t('keyReset', { name: host.name }));
          await load();
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally { setBusy(false); }
      };
      const toggle = async (host) => {
        await save({ id: host.id, name: host.name, enabled: !host.enabled });
      };
      const workspaceAction = async (host, action) => {
        setWsBusy(host.id ?? host.name);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/workspace', {
            method: 'POST', body: JSON.stringify({ id: host.id, name: host.name, action }),
          });
          const result = payload.result ?? {};
          setWorkspaces((prev) => ({ ...prev, [host.id ?? host.name]: result }));
          if (payload.hosts) setHosts(payload.hosts);
          setMessage(`${host.name}: ${result.state ?? action} · ${result.mountpoint ?? ''}`);
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setWsBusy(undefined);
        }
      };
      const wsLine = (host) => {
        const ws = workspaces[host.id ?? host.name];
        if (!(host.remoteDir || host.remoteWorkspacePath) || !ws) return null;
        const stateText = ws.state === 'mounted' ? t('wsMounted', { path: ws.mountpoint })
          : ws.state === 'stale' ? t('wsStale', { path: ws.mountpoint })
            : t('wsNotMounted', { path: ws.mountpoint });
        const regText = ws.workspace?.registryAvailable === false
          ? t('wsNoRegistry')
          : ws.workspace?.registered ? t('wsRegistered') : t('wsNotRegistered');
        return `${host.remoteDir || host.remoteWorkspacePath} · ${stateText} · ${regText}`;
      };

      return h('div', { style: styles.root },
        h('h2', { style: styles.title }, t('title')),
        h('p', { style: styles.intro }, t('intro')),
        hosts === undefined ? h('p', { style: styles.muted, role: 'status' }, t('loading')) : null,
        loadError ? h('p', { role: 'alert' }, t('loadFailed')) : null,
        message ? h('p', { style: styles.muted, role: 'status' }, message) : null,
        (hosts ?? []).map((host) => h('div', { key: host.id ?? host.name, style: styles.card },
          h('div', { style: styles.row },
            h('strong', { style: styles.grow },
              `${host.enabled ? '🟢' : '⚪'} ${host.name}`),
            h('span', { style: styles.muted },
              `${host.username}@${host.host}:${host.port} · ${host.auth}`
              + `${host.hasPassword || host.hasPastedKey ? ` · ${t('hasSecret')}` : ''}`)),
          (host.notes || host.remoteDir)
            ? h('div', { style: styles.muted },
              [host.notes, host.remoteDir].filter(Boolean).join(' · '))
            : null,
          h('div', { style: styles.muted },
            host.hostKeyTrusted
              ? `🔑 ${t('fingerprint', { fingerprint: host.hostKeyFingerprint ?? '' })}`
              : `🔑 ${t('fingerprintUntrusted')}`),
          wsLine(host) ? h('div', { style: styles.muted }, wsLine(host)) : null,
          h('div', { style: styles.row },
            h('button', {
              type: 'button', style: styles.button, disabled: testing !== undefined,
              onClick: () => test(host),
            }, testing === (host.id ?? host.name) ? t('testing') : t('test')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy,
              onClick: () => setEditing({
                ...EMPTY_FORM, ...host,
                remoteDir: host.remoteDir ?? host.remoteWorkspacePath ?? host.defaultCwd ?? '',
                password: '', keyPaste: '',
              }),
            }, t('edit')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy, onClick: () => toggle(host),
            }, host.enabled ? t('enabled') : t('disabled')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy, onClick: () => remove(host),
            }, t('remove')),
            host.hostKeyTrusted
              ? h('button', {
                type: 'button', style: styles.button, disabled: busy, onClick: () => resetKey(host),
              }, t('resetKey'))
              : h('button', {
                type: 'button', style: styles.button, disabled: busy, onClick: () => trustKey(host),
              }, t('trustKey'))),
          (host.remoteDir || host.remoteWorkspacePath)
            ? h('div', { style: styles.row },
              h('button', {
                type: 'button', style: styles.button, disabled: wsBusy !== undefined,
                onClick: () => workspaceAction(host, 'mount'),
              }, t('mount')),
              h('button', {
                type: 'button', style: styles.button, disabled: wsBusy !== undefined,
                onClick: () => workspaceAction(host, 'unmount'),
              }, t('unmount')),
              h('button', {
                type: 'button', style: styles.button, disabled: wsBusy !== undefined,
                onClick: () => workspaceAction(host, 'remount'),
              }, t('remount')))
            : null)),
        hosts !== undefined && hosts.length === 0 && !editing
          ? h('p', { style: styles.muted }, t('empty')) : null,
        editing
          ? h(HostForm, {
            initial: editing, busy, onSave: save, onCancel: () => setEditing(undefined),
          })
          : h('div', { style: styles.row },
            h('button', {
              type: 'button', style: styles.button, onClick: () => setEditing({ ...EMPTY_FORM }),
            }, t('add'))),
        jobs.length
          ? h('div', { style: styles.card },
            h('strong', null, t('jobsTitle')),
            jobs.slice(0, 10).map((job) => h('div', { key: job.id, style: styles.muted },
              `${job.id} [${job.status}] ${job.host} — ${job.label || String(job.command ?? '').slice(0, 60)}`)))
          : null);
    }

    // Directory-flow occupant (the dsh-remote mechanism): ui-workspace
    // declares three single-kind holes — sidebar.workspaces.directoryFlow,
    // conversation.hero.workspace.directoryFlow, workspace.picker.directoryFlow
    // — and the host's own directory picker occupies them at priority 0.
    // Registering at priority -100 (like flymysql/dsh-remote) replaces the
    // "Select Workspace Directory" dialog with ours, which keeps a Local
    // tab (browse this machine, onPicked(localPath)) and adds a Remote tab
    // (host + remote folder -> create record -> onPicked(placeholderPath)).
    // Owner props: { open, busy, onPicked, onCancel, onError }.
    const DIRECTORY_FLOW_SLOTS = [
      'sidebar.workspaces.directoryFlow',
      'conversation.hero.workspace.directoryFlow',
      'workspace.picker.directoryFlow',
    ];
    const DIRECTORY_FLOW_ID = 'dsh-ssh';

    function defaultWorkspaceName(remotePath, hostName) {
      const clean = String(remotePath ?? '').replace(/\/+$/, '');
      const base = clean.split('/').filter((part) => part && part !== '~').pop();
      const slug = String(base || hostName || 'remote')
        .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
      return slug || 'remote';
    }

    function BrowseList({ browse, working, onBrowse }) {
      if (!browse) return null;
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 260, overflowY: 'auto' } },
        h('div', { style: styles.muted }, browse.path),
        browse.parent && browse.parent !== browse.path
          ? h('button', {
            type: 'button', style: styles.button, disabled: working,
            onClick: () => onBrowse(browse.parent),
          }, t('parentDir')) : null,
        (browse.dirs ?? []).slice(0, 200).map((dir) => h('button', {
          key: dir, type: 'button', style: { ...styles.button, textAlign: 'left' },
          disabled: working,
          onClick: () => onBrowse(`${browse.path.replace(/\/$/, '')}/${dir}`),
        }, `📁 ${dir}`)));
    }

    function DirectoryFlowPicker({ open, busy, onPicked, onCancel }) {
      const [tab, setTab] = React.useState('local');
      const [hosts, setHosts] = React.useState(undefined);
      const [form, setForm] = React.useState({ name: '', host: '', remotePath: '~/' });
      const [browse, setBrowse] = React.useState(undefined);
      const [localPath, setLocalPath] = React.useState('');
      const [localBrowse, setLocalBrowse] = React.useState(undefined);
      const [working, setWorking] = React.useState(false);
      const [message, setMessage] = React.useState(undefined);

      const loadHosts = React.useCallback(async () => {
        try {
          const payload = await fetchJson('/dsh-ssh/picker');
          const list = payload.hosts ?? [];
          setHosts(list);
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
      const browseLocalAt = React.useCallback(async (path) => {
        setWorking(true);
        try {
          const payload = await fetchJson('/dsh-ssh/local/browse', {
            method: 'POST', body: JSON.stringify({ path: path || '~' }),
          });
          setLocalBrowse(payload.result);
          setLocalPath(payload.result.path);
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally { setWorking(false); }
      }, []);
      React.useEffect(() => {
        if (!open) return;
        setMessage(undefined);
        if (hosts === undefined) loadHosts();
        if (!localBrowse) browseLocalAt('~');
      }, [open, hosts, localBrowse, loadHosts, browseLocalAt]);

      if (!open) return null;
      const browseRemoteAt = async (remotePath) => {
        setWorking(true); setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/picker/browse', {
            method: 'POST', body: JSON.stringify({ host: form.host, path: remotePath }),
          });
          setBrowse(payload.result);
          setForm((prev) => ({
            ...prev, remotePath: payload.result.path,
            name: prev.name || defaultWorkspaceName(payload.result.path, prev.host),
          }));
        } catch (error) { setMessage(String(error?.message ?? error)); }
        finally { setWorking(false); }
      };
      const createRemote = async () => {
        setWorking(true); setMessage(undefined);
        try {
          const name = form.name.trim() || defaultWorkspaceName(form.remotePath, form.host);
          const payload = await fetchJson('/dsh-ssh/picker/create', {
            method: 'POST',
            body: JSON.stringify({ name, host: form.host, remotePath: form.remotePath }),
          });
          if (!payload.placeholderPath) throw new Error('created, but no placeholder path returned');
          onPicked(payload.placeholderPath);
        } catch (error) { setMessage(String(error?.message ?? error)); }
        finally { setWorking(false); }
      };
      const tabButton = (value, label) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': tab === value,
        style: { ...styles.button, fontWeight: tab === value ? 700 : 400, opacity: tab === value ? 1 : 0.7 },
        onClick: () => setTab(value),
      }, label);

      return h('div', {
        role: 'dialog', 'aria-label': t('pickerTitle'),
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,0.45)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 16,
        },
        onClick: (event) => { if (event.target === event.currentTarget) onCancel(); },
      }, h('div', {
        style: {
          ...styles.card, background: 'var(--dsw-surface, #1f1f23)', color: 'inherit',
          width: 'min(560px, 100%)', maxHeight: '85vh', overflowY: 'auto',
        },
      },
        h('strong', null, t('pickerTitle')),
        h('div', { style: styles.row, role: 'tablist' },
          tabButton('local', t('tabLocal')), tabButton('remote', t('tabRemote'))),
        message ? h('p', { style: styles.muted, role: 'status' }, message) : null,
        tab === 'local' ? h(React.Fragment, null,
          h('p', { style: styles.intro }, t('localIntro')),
          h(Field, { label: t('localPath') },
            h('input', {
              style: styles.input, value: localPath,
              onChange: (e) => setLocalPath(e.target.value),
            })),
          h(BrowseList, { browse: localBrowse, working, onBrowse: browseLocalAt }),
          h('div', { style: styles.row },
            h('button', {
              type: 'button', style: styles.button, disabled: working || busy || !localPath.trim(),
              onClick: () => onPicked(localPath.trim()),
            }, t('localOpen')),
            h('button', {
              type: 'button', style: styles.button, disabled: working,
              onClick: () => browseLocalAt(localPath || '~'),
            }, t('pickerBrowse'))))
          : h(React.Fragment, null,
            h('p', { style: styles.intro }, t('pickerIntro')),
            hosts === undefined ? h('p', { style: styles.muted, role: 'status' }, t('loading')) : null,
            hosts !== undefined && hosts.length === 0
              ? h('p', { style: styles.muted }, t('pickerNoHosts')) : null,
            hosts?.length ? h('div', { style: styles.grid },
              h(Field, { label: t('wsHost') },
                h('select', {
                  style: styles.input, value: form.host,
                  onChange: (e) => { setBrowse(undefined); setForm((prev) => ({ ...prev, host: e.target.value })); },
                }, hosts.map((host) => h('option', { key: host.id ?? host.name, value: host.id ?? host.name },
                  `${host.name} (${host.username}@${host.host})`)))),
              h(Field, { label: t('wsName') },
                h('input', {
                  style: styles.input, value: form.name,
                  placeholder: defaultWorkspaceName(form.remotePath, form.host),
                  onChange: (e) => setForm((prev) => ({ ...prev, name: e.target.value })),
                })),
              h(Field, { label: t('wsPath') },
                h('input', {
                  style: styles.input, value: form.remotePath,
                  onChange: (e) => setForm((prev) => ({ ...prev, remotePath: e.target.value })),
                }))) : null,
            h(BrowseList, { browse, working, onBrowse: browseRemoteAt }),
            hosts?.length ? h('div', { style: styles.row },
              h('button', {
                type: 'button', style: styles.button, disabled: working || busy,
                onClick: createRemote,
              }, t('pickerCreate')),
              h('button', {
                type: 'button', style: styles.button, disabled: working,
                onClick: () => browseRemoteAt(form.remotePath || '~'),
              }, t('pickerBrowse'))) : null),
        h('div', { style: styles.row },
          h('button', {
            type: 'button', style: styles.button, disabled: working,
            onClick: () => onCancel(),
          }, t('pickerClose')))));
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
            const registerFlow = () => ctx.slots.inject(slot, () => {
              console.info(`[dsh-ssh] directoryFlow registered: ${slot}`);
              return ctx.slots.register(
                { name: slot, id: DIRECTORY_FLOW_ID, priority: -100, locale: LOCALE_NS },
                (props) => h(DirectoryFlowPicker, props),
              );
            });
            if (typeof ctx.effect === 'function') ctx.effect(registerFlow, `dsh-ssh: directoryFlow ${slot}`);
            else registerFlow();
          }
        }
      } catch { /* slot unavailable on this host; /ssh ws create remains */ }
    }

    exports.name = 'dsh-ssh-ui';
    exports.apply = apply;
    exports.inject = ['slots', 'configForms', 'locale'];
    exports.__test = {
      LOCALE_NS, SECTION_ID, DIRECTORY_FLOW_SLOTS, DIRECTORY_FLOW_ID,
      en, fill, SshSettings, HostForm, EMPTY_FORM,
      DirectoryFlowPicker, defaultWorkspaceName,
    };
    return module.exports;
  },
});
