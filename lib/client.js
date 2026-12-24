/**
 * client.js — browser half: the "SSH" Settings section plus a
 * sidebar header action (slot sidebar.workspaces.header.action,
 * dsh 0.3.0-rc.4 (absent in 0.2.2-rc.5)) to add a remote workspace directly from the
 * native Add-workspace area.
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
      addRemote: 'Add remote workspace (SSH)',
      pickerTitle: 'Remote workspace (SSH)',
      pickerIntro: 'Pick an SSH host and a folder on it. The workspace binds to that host + folder; files stay on the remote.',
      pickerNoHosts: 'No enabled SSH hosts yet. Add one in Settings > SSH first, then come back here.',
      pickerCreate: 'Add workspace',
      pickerCreatedNotOpened: 'Remote workspace {name} was created, but dsh did not open it (another add may be in progress). Find it in the workspace list.',
      pickerBrowse: 'Browse',
      pickerClose: 'Close',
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
      addRemote: 'Thêm workspace remote (SSH)',
      pickerTitle: 'Workspace remote (SSH)',
      pickerIntro: 'Chọn host SSH và thư mục trên máy đó. Workspace gắn cứng với host + thư mục này; file vẫn nằm trên remote.',
      pickerNoHosts: 'Chưa có host SSH nào đang bật. Thêm host trong Settings > SSH trước, rồi quay lại đây.',
      pickerCreate: 'Thêm workspace',
      pickerCreatedNotOpened: 'Đã tạo workspace remote {name} nhưng dsh chưa mở nó (có thể đang có thao tác thêm khác). Tìm nó trong danh sách workspace.',
      pickerBrowse: 'Duyệt',
      pickerClose: 'Đóng',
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

    // Sidebar header action (slot sidebar.workspaces.header.action,
    // host >= 0.3.0-rc.4): one icon button right after dsh's own
    // "Add workspace" button. Owner props: { busy, addWorkspace }.
    // We own the dialog; creation goes through the picker routes, then
    // addWorkspace(placeholderPath) makes the host create/find the
    // Workspace and open a Session in it. On hosts without the slot,
    // slots.inject simply never fires and Settings remains the path.
    const HEADER_ACTION_SLOT = 'sidebar.workspaces.header.action';
    const HEADER_ACTION_ID = 'add-remote-workspace-ssh';

    function defaultWorkspaceName(remotePath, hostName) {
      const clean = String(remotePath ?? '').replace(/\/+$/, '');
      const base = clean.split('/').filter((part) => part && part !== '~').pop();
      const slug = String(base || hostName || 'remote')
        .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
      return slug || 'remote';
    }

    function RemoteWorkspaceHeaderAction({ busy, addWorkspace }) {
      const [open, setOpen] = React.useState(false);
      const [hosts, setHosts] = React.useState(undefined);
      const [form, setForm] = React.useState({ name: '', host: '', remotePath: '~/' });
      const [browse, setBrowse] = React.useState(undefined);
      const [working, setWorking] = React.useState(false);
      const [message, setMessage] = React.useState(undefined);

      const loadHosts = React.useCallback(async () => {
        try {
          const payload = await fetchJson('/dsh-ssh/picker');
          const list = payload.hosts ?? [];
          setHosts(list);
          setForm((prev) => ({
            ...prev,
            host: prev.host || (list[0]?.name ?? ''),
            remotePath: prev.remotePath || list[0]?.defaultCwd || '~/',
          }));
        } catch (error) {
          setHosts([]);
          setMessage(String(error?.message ?? error));
        }
      }, []);

      const openDialog = () => {
        setOpen(true);
        setMessage(undefined);
        if (hosts === undefined) loadHosts();
      };
      const browseAt = async (remotePath) => {
        setWorking(true);
        setMessage(undefined);
        try {
          const payload = await fetchJson('/dsh-ssh/picker/browse', {
            method: 'POST', body: JSON.stringify({ host: form.host, path: remotePath }),
          });
          setBrowse(payload.result);
          setForm((prev) => ({
            ...prev,
            remotePath: payload.result.path,
            name: prev.name || defaultWorkspaceName(payload.result.path, prev.host),
          }));
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setWorking(false);
        }
      };
      const create = async () => {
        setWorking(true);
        setMessage(undefined);
        try {
          const name = form.name.trim() || defaultWorkspaceName(form.remotePath, form.host);
          const payload = await fetchJson('/dsh-ssh/picker/create', {
            method: 'POST',
            body: JSON.stringify({ name, host: form.host, remotePath: form.remotePath }),
          });
          const placeholderPath = payload.placeholderPath;
          let opened = false;
          if (placeholderPath && typeof addWorkspace === 'function') {
            opened = await addWorkspace(placeholderPath);
          }
          if (opened) {
            setOpen(false);
          } else {
            setMessage(t('pickerCreatedNotOpened', { name }));
          }
        } catch (error) {
          setMessage(String(error?.message ?? error));
        } finally {
          setWorking(false);
        }
      };

      const dialog = open ? h('div', {
        role: 'dialog', 'aria-label': t('pickerTitle'),
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,0.45)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 16,
        },
        onClick: (event) => { if (event.target === event.currentTarget) setOpen(false); },
      }, h('div', {
        style: {
          ...styles.card, background: 'var(--dsw-surface, #1f1f23)', color: 'inherit',
          width: 'min(560px, 100%)', maxHeight: '85vh', overflowY: 'auto',
        },
      },
        h('strong', null, t('pickerTitle')),
        h('p', { style: styles.intro }, t('pickerIntro')),
        message ? h('p', { style: styles.muted, role: 'status' }, message) : null,
        hosts === undefined ? h('p', { style: styles.muted, role: 'status' }, t('loading')) : null,
        hosts !== undefined && hosts.length === 0
          ? h('p', { style: styles.muted }, t('pickerNoHosts')) : null,
        hosts?.length ? h('div', { style: styles.grid },
          h(Field, { label: t('rwHost') },
            h('select', {
              style: styles.input, value: form.host,
              onChange: (e) => {
                setBrowse(undefined);
                setForm((prev) => ({ ...prev, host: e.target.value }));
              },
            }, hosts.map((host) => h('option', { key: host.name, value: host.name },
              `${host.name} (${host.username}@${host.host})`)))),
          h(Field, { label: t('rwName') },
            h('input', {
              style: styles.input, value: form.name,
              placeholder: defaultWorkspaceName(form.remotePath, form.host),
              onChange: (e) => setForm((prev) => ({ ...prev, name: e.target.value })),
            })),
          h(Field, { label: t('rwPath') },
            h('input', {
              style: styles.input, value: form.remotePath,
              onChange: (e) => setForm((prev) => ({ ...prev, remotePath: e.target.value })),
            }))) : null,
        browse ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { style: styles.muted }, browse.path),
          h('button', {
            type: 'button', style: styles.button, disabled: working,
            onClick: () => browseAt(browse.parent),
          }, t('rwParent')),
          (browse.dirs ?? []).slice(0, 100).map((dir) => h('button', {
            key: dir, type: 'button', style: { ...styles.button, textAlign: 'left' },
            disabled: working,
            onClick: () => browseAt(`${browse.path.replace(/\/$/, '')}/${dir}`),
          }, `📁 ${dir}`))) : null,
        h('div', { style: styles.row },
          hosts?.length ? h('button', {
            type: 'button', style: styles.button, disabled: working || busy,
            onClick: create,
          }, t('pickerCreate')) : null,
          hosts?.length ? h('button', {
            type: 'button', style: styles.button, disabled: working,
            onClick: () => browseAt(form.remotePath || '~'),
          }, t('pickerBrowse')) : null,
          h('button', {
            type: 'button', style: styles.button, disabled: working,
            onClick: () => setOpen(false),
          }, t('pickerClose'))))) : null;

      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          'aria-label': t('addRemote'),
          title: t('addRemote'),
          disabled: Boolean(busy),
          onClick: openDialog,
          style: {
            width: 32, height: 32, padding: 0, cursor: 'pointer',
            border: 'none', background: 'transparent', color: 'inherit',
            fontSize: 16, lineHeight: 1,
          },
        }, '🖥'),
        dialog);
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
      // Direct Add-workspace entry. Guarded: hosts without this slot
      // (older dsh) never fire the inject callback, and any registry
      // surprise must not break the Settings section above.
      try {
        if (ctx.slots && typeof ctx.slots.inject === 'function'
          && typeof ctx.slots.register === 'function') {
          const registerHeaderAction = () => ctx.slots.inject(
            HEADER_ACTION_SLOT,
            () => ctx.slots.register(
              { name: HEADER_ACTION_SLOT, id: HEADER_ACTION_ID, order: 100, locale: LOCALE_NS },
              (props) => h(RemoteWorkspaceHeaderAction, props),
            ),
          );
          if (typeof ctx.effect === 'function') ctx.effect(registerHeaderAction, 'dsh-ssh: add remote workspace');
          else registerHeaderAction();
        }
      } catch { /* slot unavailable on this host; Settings flow remains */ }
    }

    exports.name = 'dsh-ssh-ui';
    exports.apply = apply;
    exports.inject = ['slots', 'configForms', 'locale'];
    exports.__test = {
      LOCALE_NS, SECTION_ID, HEADER_ACTION_SLOT, HEADER_ACTION_ID,
      en, vi, fill, SshSettings, HostForm, EMPTY_FORM,
      RemoteWorkspaceHeaderAction, defaultWorkspaceName,
    };
    return module.exports;
  },
});
