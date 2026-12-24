/**
 * client.js — browser half: the "SSH" Settings section.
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
      name: 'Name (e.g. vps-sg)',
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
      defaultCwd: 'Default working directory (remote)',
      tags: 'Tags, comma separated (e.g. gpu, build)',
      notes: 'Notes for the agent (e.g. 8 cores, docker available)',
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
      remoteWorkspacePath: 'Remote workspace directory (for SSHFS mount, e.g. ~/project or /srv/app)',
      mountpoint: 'Local mountpoint (optional; default $DSH_HOME/ssh/mounts/<name>)',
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
      rwTitle: 'Remote workspaces (no mount — agent works on the remote)',
      rwIntro: 'Bind a host + remote directory as a workspace. The agent reads/edits/searches/builds directly on the remote via ssh_ws_* tools; nothing is mounted or copied locally.',
      rwName: 'Workspace name (e.g. demo)',
      rwHost: 'Host',
      rwPath: 'Remote directory (e.g. ~/project or /srv/app)',
      rwCreate: 'Create remote workspace',
      rwBrowse: 'Browse remote folders',
      rwUse: 'Set active',
      rwActive: 'active',
      rwEmpty: 'No remote workspaces yet.',
      rwCreated: 'Remote workspace {name} created and set active. Open it in the workspace list, or let the agent use ssh_ws_* tools.',
      rwParent: '⬆ parent',
    };

    const vi = {
      nav: 'SSH',
      title: 'Host SSH',
      intro: 'Các máy agent có thể SSH tới để đẩy việc nặng/dài hơi sang, giảm tải host dsh. Ưu tiên auth bằng key hoặc agent; mật khẩu và key dán vào được lưu trên host dsh (0600) và không bao giờ hiện cho model.',
      add: 'Thêm host',
      edit: 'Sửa',
      remove: 'Xoá',
      save: 'Lưu',
      cancel: 'Huỷ',
      test: 'Test kết nối',
      testing: 'Đang test…',
      enabled: 'Đang bật',
      disabled: 'Đang tắt',
      name: 'Tên (vd vps-sg)',
      host: 'Host / IP',
      port: 'Port',
      username: 'Username',
      auth: 'Cách xác thực',
      authAgent: 'SSH agent / key mặc định',
      authKeyPath: 'Đường dẫn file private key (trên host dsh)',
      authKeyPaste: 'Dán private key',
      authPassword: 'Mật khẩu',
      keyPath: 'Đường dẫn key, vd ~/.ssh/id_ed25519',
      keyPaste: 'Private key (lưu 0600; để trống = giữ key cũ)',
      password: 'Mật khẩu (để trống = giữ mật khẩu cũ)',
      defaultCwd: 'Thư mục làm việc mặc định (trên máy remote)',
      tags: 'Tag, cách nhau dấu phẩy (vd gpu, build)',
      notes: 'Ghi chú cho agent (vd 8 core, có docker)',
      hasSecret: 'đã lưu secret',
      loading: 'Đang tải danh sách host…',
      loadFailed: 'Không tải được danh sách host. Plugin dsh-ssh phía host có đang chạy không?',
      empty: 'Chưa có host SSH nào. Thêm một host để agent đẩy việc sang được.',
      saved: 'Đã lưu {name}.',
      deleted: 'Đã xoá {name}.',
      testOk: '{name}: OK — {detail}',
      testFail: '{name}: THẤT BẠI — {detail}',
      confirmDelete: 'Xoá host {name}?',
      jobsTitle: 'Job đã đẩy gần đây',
      remoteWorkspacePath: 'Thư mục workspace trên remote (để mount SSHFS, vd ~/project hoặc /srv/app)',
      mountpoint: 'Mountpoint local (tuỳ chọn; mặc định $DSH_HOME/ssh/mounts/<name>)',
      autoMount: 'Tự mount workspace khi dsh khởi động',
      readOnly: 'Mount chỉ-đọc (read-only)',
      mount: 'Mount workspace',
      unmount: 'Unmount',
      remount: 'Remount',
      wsMounted: 'workspace đã mount tại {path}',
      wsStale: 'mount workspace bị STALE tại {path} — hãy remount',
      wsNotMounted: 'workspace chưa mount ({path})',
      wsRegistered: 'đã đăng ký thành workspace dsh',
      wsNotRegistered: 'chưa đăng ký thành workspace dsh',
      wsNoRegistry: 'dsh này không có workspaceRegistry — thêm đường dẫn thành workspace thủ công',
      rwTitle: 'Workspace remote (không mount — agent làm thẳng trên remote)',
      rwIntro: 'Gắn một host + thư mục remote thành workspace. Agent đọc/sửa/search/build trực tiếp trên remote qua tool ssh_ws_*; không mount, không copy file về máy local.',
      rwName: 'Tên workspace (vd demo)',
      rwHost: 'Host',
      rwPath: 'Thư mục trên remote (vd ~/project hoặc /srv/app)',
      rwCreate: 'Tạo workspace remote',
      rwBrowse: 'Duyệt thư mục remote',
      rwUse: 'Đặt làm active',
      rwActive: 'đang active',
      rwEmpty: 'Chưa có workspace remote nào.',
      rwCreated: 'Đã tạo workspace remote {name} và đặt làm active. Mở nó trong danh sách workspace, hoặc để agent dùng tool ssh_ws_*.',
      rwParent: '⬆ thư mục cha',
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

    const EMPTY_FORM = {
      name: '', host: '', port: 22, username: '', auth: 'agent',
      keyPath: '', keyPaste: '', password: '', defaultCwd: '', tags: '', notes: '', enabled: true,
      remoteWorkspacePath: '', mountpoint: '', autoMount: false, readOnly: false,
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
          h(Field, { label: t('name') }, input('name', { disabled: Boolean(initial.name) })),
          h(Field, { label: t('host') }, input('host')),
          h(Field, { label: t('port') }, input('port', { type: 'number', min: 1, max: 65535 })),
          h(Field, { label: t('username') }, input('username')),
          h(Field, { label: t('auth') },
            h('select', { style: styles.input, value: form.auth, onChange: set('auth') },
              h('option', { value: 'agent' }, t('authAgent')),
              h('option', { value: 'keyPath' }, t('authKeyPath')),
              h('option', { value: 'keyPaste' }, t('authKeyPaste')),
              h('option', { value: 'password' }, t('authPassword')))),
          h(Field, { label: t('defaultCwd') }, input('defaultCwd')),
          h(Field, { label: t('tags') }, input('tags')),
          h(Field, { label: t('notes') }, input('notes')),
          h(Field, { label: t('remoteWorkspacePath') }, input('remoteWorkspacePath')),
          h(Field, { label: t('mountpoint') }, input('mountpoint'))),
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
        h('label', { style: styles.row },
          h('input', { type: 'checkbox', checked: form.enabled === true, onChange: set('enabled') }),
          h('span', null, t('enabled'))),
        h('label', { style: styles.row },
          h('input', { type: 'checkbox', checked: form.autoMount === true, onChange: set('autoMount') }),
          h('span', null, t('autoMount'))),
        h('label', { style: styles.row },
          h('input', { type: 'checkbox', checked: form.readOnly === true, onChange: set('readOnly') }),
          h('span', null, t('readOnly'))),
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
      const [remoteWorkspaces, setRemoteWorkspaces] = React.useState([]);
      const [rwForm, setRwForm] = React.useState({ name: '', host: '', remotePath: '~/' });
      const [rwBrowse, setRwBrowse] = React.useState(undefined);
      const [rwBusy, setRwBusy] = React.useState(false);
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
          setWorkspaces(Object.fromEntries((payload.workspaces ?? []).map((w) => [w.host, w])));
          setRemoteWorkspaces(payload.remoteWorkspaces ?? []);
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
            method: 'POST', body: JSON.stringify({ name: host.name }),
          });
          setHosts(payload.hosts ?? []);
          setMessage(t('deleted', { name: host.name }));
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setBusy(false);
        }
      };
      const test = async (host) => {
        setTesting(host.name);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/hosts/test', {
            method: 'POST', body: JSON.stringify({ name: host.name }),
          });
          const result = payload.result ?? {};
          setMessage(result.ok
            ? t('testOk', { name: host.name, detail: result.detail ?? '' })
            : t('testFail', { name: host.name, detail: result.detail ?? '' }));
        } catch (error) {
          setMessage(t('testFail', { name: host.name, detail: String(error?.message ?? error) }));
        } finally {
          setTesting(undefined);
        }
      };
      const toggle = async (host) => {
        await save({ ...host, tags: (host.tags ?? []).join(', '), enabled: !host.enabled, password: '', keyPaste: '' });
      };
      const workspaceAction = async (host, action) => {
        setWsBusy(host.name);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/workspace', {
            method: 'POST', body: JSON.stringify({ name: host.name, action }),
          });
          const result = payload.result ?? {};
          setWorkspaces((prev) => ({ ...prev, [host.name]: result }));
          if (payload.hosts) setHosts(payload.hosts);
          setMessage(`${host.name}: ${result.state ?? action} · ${result.mountpoint ?? ''}`);
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setWsBusy(undefined);
        }
      };
      const rwAction = async (body) => {
        setRwBusy(true);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/remote-workspaces', {
            method: 'POST', body: JSON.stringify(body),
          });
          setRemoteWorkspaces(payload.remoteWorkspaces ?? []);
          return payload.result;
        } catch (error) {
          setMessage(String(error?.message ?? error));
          return undefined;
        } finally {
          setRwBusy(false);
        }
      };
      const rwCreate = async () => {
        const result = await rwAction({
          action: 'create', name: rwForm.name, host: rwForm.host || (hosts?.[0]?.name ?? ''),
          remotePath: rwForm.remotePath,
        });
        if (result) setMessage(t('rwCreated', { name: result.name }));
      };
      const rwBrowseAt = async (remotePath) => {
        setRwBusy(true);
        try {
          const payload = await fetchJson('/dsh-ssh/remote-browse', {
            method: 'POST',
            body: JSON.stringify({ host: rwForm.host || (hosts?.[0]?.name ?? ''), path: remotePath }),
          });
          setRwBrowse(payload.result);
          setRwForm((prev) => ({ ...prev, remotePath: payload.result.path }));
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setRwBusy(false);
        }
      };
      const wsLine = (host) => {
        const ws = workspaces[host.name];
        if (!host.remoteWorkspacePath || !ws) return null;
        const stateText = ws.state === 'mounted' ? t('wsMounted', { path: ws.mountpoint })
          : ws.state === 'stale' ? t('wsStale', { path: ws.mountpoint })
            : t('wsNotMounted', { path: ws.mountpoint });
        const regText = ws.workspace?.registryAvailable === false
          ? t('wsNoRegistry')
          : ws.workspace?.registered ? t('wsRegistered') : t('wsNotRegistered');
        return `${host.remoteWorkspacePath} · ${stateText} · ${regText}`;
      };

      return h('div', { style: styles.root },
        h('h2', { style: styles.title }, t('title')),
        h('p', { style: styles.intro }, t('intro')),
        hosts === undefined ? h('p', { style: styles.muted, role: 'status' }, t('loading')) : null,
        loadError ? h('p', { role: 'alert' }, t('loadFailed')) : null,
        message ? h('p', { style: styles.muted, role: 'status' }, message) : null,
        (hosts ?? []).map((host) => h('div', { key: host.name, style: styles.card },
          h('div', { style: styles.row },
            h('strong', { style: styles.grow },
              `${host.enabled ? '🟢' : '⚪'} ${host.name}`),
            h('span', { style: styles.muted },
              `${host.username}@${host.host}:${host.port} · ${host.auth}`
              + `${host.hasPassword || host.hasPastedKey ? ` · ${t('hasSecret')}` : ''}`)),
          (host.tags?.length || host.notes || host.defaultCwd)
            ? h('div', { style: styles.muted },
              [host.tags?.join(', '), host.notes, host.defaultCwd].filter(Boolean).join(' · '))
            : null,
          wsLine(host) ? h('div', { style: styles.muted }, wsLine(host)) : null,
          h('div', { style: styles.row },
            h('button', {
              type: 'button', style: styles.button, disabled: testing !== undefined,
              onClick: () => test(host),
            }, testing === host.name ? t('testing') : t('test')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy,
              onClick: () => setEditing({
                ...EMPTY_FORM, ...host, tags: (host.tags ?? []).join(', '),
                password: '', keyPaste: '',
              }),
            }, t('edit')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy, onClick: () => toggle(host),
            }, host.enabled ? t('enabled') : t('disabled')),
            h('button', {
              type: 'button', style: styles.button, disabled: busy, onClick: () => remove(host),
            }, t('remove'))),
          host.remoteWorkspacePath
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
        h('div', { style: styles.card },
          h('strong', null, t('rwTitle')),
          h('p', { style: styles.intro }, t('rwIntro')),
          remoteWorkspaces.length === 0
            ? h('p', { style: styles.muted }, t('rwEmpty'))
            : remoteWorkspaces.map((w) => h('div', { key: w.id, style: styles.row },
              h('span', { style: styles.grow },
                `${w.active ? '🟢 ' : ''}${w.name} — ${w.host}:${w.remotePath}`
                + `${w.active ? ` (${t('rwActive')})` : ''}`),
              h('button', {
                type: 'button', style: styles.button, disabled: rwBusy || w.active,
                onClick: () => rwAction({ action: 'use', name: w.name }),
              }, t('rwUse')),
              h('button', {
                type: 'button', style: styles.button, disabled: rwBusy,
                onClick: () => rwAction({ action: 'remove', name: w.name }),
              }, t('remove')))),
          h('div', { style: styles.grid },
            h(Field, { label: t('rwName') },
              h('input', {
                style: styles.input, value: rwForm.name,
                onChange: (e) => setRwForm((prev) => ({ ...prev, name: e.target.value })),
              })),
            h(Field, { label: t('rwHost') },
              h('select', {
                style: styles.input, value: rwForm.host || (hosts?.[0]?.name ?? ''),
                onChange: (e) => setRwForm((prev) => ({ ...prev, host: e.target.value })),
              }, (hosts ?? []).map((host) => h('option', { key: host.name, value: host.name }, host.name)))),
            h(Field, { label: t('rwPath') },
              h('input', {
                style: styles.input, value: rwForm.remotePath,
                onChange: (e) => setRwForm((prev) => ({ ...prev, remotePath: e.target.value })),
              }))),
          h('div', { style: styles.row },
            h('button', {
              type: 'button', style: styles.button, disabled: rwBusy || !(hosts?.length),
              onClick: rwCreate,
            }, t('rwCreate')),
            h('button', {
              type: 'button', style: styles.button, disabled: rwBusy || !(hosts?.length),
              onClick: () => rwBrowseAt(rwForm.remotePath || '~'),
            }, t('rwBrowse'))),
          rwBrowse
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: styles.muted }, rwBrowse.path),
              h('button', {
                type: 'button', style: styles.button, disabled: rwBusy,
                onClick: () => rwBrowseAt(rwBrowse.parent),
              }, t('rwParent')),
              (rwBrowse.dirs ?? []).slice(0, 100).map((dir) => h('button', {
                key: dir, type: 'button', style: { ...styles.button, textAlign: 'left' },
                disabled: rwBusy,
                onClick: () => rwBrowseAt(`${rwBrowse.path.replace(/\/$/, '')}/${dir}`),
              }, `📁 ${dir}`)))
            : null),
        jobs.length
          ? h('div', { style: styles.card },
            h('strong', null, t('jobsTitle')),
            jobs.slice(0, 10).map((job) => h('div', { key: job.id, style: styles.muted },
              `${job.id} [${job.status}] ${job.host} — ${job.label || String(job.command ?? '').slice(0, 60)}`)))
          : null);
    }

    function apply(ctx) {
      const locale = ctx.locale;
      if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
        const registerDictionaries = () => {
          const disposers = [
            locale.register(LOCALE_NS, 'en', en),
            locale.register(LOCALE_NS, 'vi', vi),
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
    }

    exports.name = 'dsh-ssh-ui';
    exports.apply = apply;
    exports.inject = ['slots', 'configForms', 'locale'];
    exports.__test = { LOCALE_NS, SECTION_ID, en, vi, fill, SshSettings, HostForm, EMPTY_FORM };
    return module.exports;
  },
});
