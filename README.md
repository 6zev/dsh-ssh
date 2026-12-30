# dsh-ssh

A DeepSeek Harness (dsh) plugin: manage SSH hosts in **Settings > SSH**, and give the agent tools to run commands, transfer files, and **offload heavy or long-running jobs to a remote machine** (builds, downloads, training, long test runs) so the dsh host stays unloaded. Jobs run detached on the remote — they survive SSH disconnects and dsh restarts. Since 0.3.0 there are also **remote workspaces with no mount**: bind one host + remote directory as a workspace and the agent reads/edits/searches/builds directly on the remote via the `ssh_ws_*` tools (core inspired by flymysql/dsh-remote, MIT — architecture learned, no code copied). Since 0.3.3 the **Select Workspace Directory** dialog gains a **Remote** tab (same directory-flow mechanism as flymysql/dsh-remote). The SSHFS mount path from 0.2.0 remains as a secondary option. Since 0.4.0 the Settings page is a small control panel: host cards with health status, a jobs panel, a remote-workspace manage list, quick exec, and import/export. Since 0.5.0 hosts can sit behind a **ProxyJump** chain, and **SSH tunnels** (local/remote/SOCKS5) are managed from Settings, tools, and `/ssh tunnels`. Since 0.6.0 the workspace picker matches the native dialog layout and can **create folders** and **clone git repositories** in both tabs.

## Install

```sh
dsh plugin --profile web add github:6zev/dsh-ssh
# or from a local checkout:
dsh plugin --profile web add ~/workspace/dsh-ssh
# restart dsh web, then open Settings > SSH
```

Requirements: an OpenSSH client on the dsh host (`ssh`/`scp` in PATH — usually preinstalled on Linux/macOS; Windows needs the OpenSSH Client feature).

## Add your first host

1. Settings > SSH > **Add host**: set a name — any free-form label, e.g. `US 6-8 (107.175.127.199)` (spaces/parentheses/unicode fine; names must be unique, and each host also gets a stable internal id used for paths, so renaming is safe) — plus host/IP, port, username.
2. Pick an auth method, in order of preference:
   - **SSH agent / default keys** — uses the existing keys of the user running dsh (`~/.ssh`); no secret is stored.
   - **Private key file path** — a key file on the dsh host, e.g. `~/.ssh/id_ed25519`.
   - **Paste private key** — the key is written to `$DSH_HOME/ssh/keys/<id>.key` (0600).
   - **Password** — stored in `$DSH_HOME/ssh/hosts.json` (0600) and passed to ssh via `SSH_ASKPASS` (never via argv). Use only when no key is available.
3. Optionally set **Remote directory** (one field: default cwd for commands/jobs *and* the SSHFS mount source, e.g. `~/project`) and **Notes for the agent** ("8 cores, docker available") so it picks the right machine.
4. Click **Test**. On first connect to a new host the plugin fetches its host key (`ssh-keyscan`) and asks you to confirm the **SHA256 fingerprint** before trusting it — compare it with your provider console or `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server. The trusted fingerprint stays visible on the host card (🔑). Once trusted and the test passes, the agent can use the host immediately. Toggle a host off (button on its card) to make every tool refuse it.

No key yet? Create one and install it on the remote:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519
ssh-copy-id -p <port> <user>@<host>
```

## Settings > SSH control panel (0.4.0)

- **Host cards** show a status dot (healthy / untrusted key / last test failed / disabled), auth badge, trusted fingerprint (short), last-checked time with latency and a health summary (`uname`, free disk on `$HOME`), plus workspace/running-job counts. **Test** runs a one-round-trip health probe and persists the snapshot; **Test all** sweeps every enabled host (untrusted hosts are reported, never silently trusted). With more than three hosts a search box filters by name/address/notes/tags.
- **Quick exec** on each card runs one command (30 s default) and shows the output tail — same host-key trust gate as the agent tools.
- **Offloaded jobs panel**: every detached job across hosts with status, start time and command; **Refresh** probes live status, **Logs** tails the remote log, **Kill** stops the process group. Jobs whose host was deleted are badged **host deleted**; **Clear (n)** removes those leftover records (records only — a process still running on the deleted host is not killed). Since 0.6.4 deleting a host cascades automatically: its job records, tunnels (running tunnel processes are stopped first), remote-workspace bindings + placeholder dirs, SSHFS mount (unmounted first; a busy mount aborts the delete), pasted key and pinned host key are removed with it — the confirm dialog lists the counts, remote files are never touched, and picker favorites for the host are pruned. A host that is another host's ProxyJump hop still cannot be deleted until the dependent's Jump host is changed.
- **Remote workspaces list** (manage only — creation stays in Add workspace → Remote tab): bound host + directory, active marker, missing/disabled-host warnings, **Set active**, **Rename**, **Remove** (remote files untouched).
- **Duplicate** copies a host under a fresh name/id (secrets copied locally, never exported).
- **Import & export**: **Scan ~/.ssh/config** lists `Host` entries (wildcards skipped; only `HostName`/`Port`/`User`/`IdentityFile` are read — paths, never key material) and imports the selected ones as key-path/agent hosts, merging by name; `ProxyJump` is mapped onto the matching imported/configured host, or a placeholder host is created for an unknown hop (review its auth and trust its fingerprint). **Export hosts JSON** produces a portable definition list with **secrets excluded**; **Import hosts JSON** merges by name, keeps existing secrets, and downgrades password/pasted-key auth to agent with a warning until you re-enter the secret.
- The **Select Workspace Directory** dialog gained breadcrumbs, recent remote folders (from existing workspaces), favorite folders (★, stored in browser local storage), host trust/latency in the picker, and Esc/Enter keyboard handling. Styling follows the host `--dsw-*` theme variables (light/dark automatic).

## ProxyJump — hosts behind a jump host (0.5.0)

Edit a host and pick **Jump host (ProxyJump)**: another configured host to connect through first. Chains are allowed (a jump host may itself jump, up to 5 hops; cycles and disabled hops are rejected with a named error). The host card shows the chain (`⛓ via bastion → inner`), and **every** transport honours it — exec, jobs, quick exec, health test, scp upload/download, remote-workspace browse/tools, SSHFS mount, and tunnels.

Implementation: `-J` cannot carry per-hop user/port/key/password, so chains run through a generated OpenSSH config (`$DSH_HOME/ssh/ssh-config-<hash>.conf`, 0600, no secrets, pruned after a week) with one `Host` block per hop — its own auth and host-key policy — linked by `ProxyJump` and addressed by alias. Direct hosts keep the plain argv path. Password hops work: the askpass helper picks each hop's password by the prompt destination.

Trust walks the chain: **Test** confirms fingerprints hop by hop in traversal order (the inner host's key is fetched *through* the chain, since it is usually unreachable directly), and agent tools refuse until every hop is trusted. A changed key on any hop fails closed.

## SSH tunnels (0.5.0)

**Settings > SSH > Tunnels** (or the **⇄ Tunnel** button on a host card) manages forwards as `ssh -N` processes:

| Type | Meaning |
|---|---|
| Local (`-L`) | Listen on this machine → forward to `targetHost:targetPort` as seen from the remote |
| Remote (`-R`) | Listen on the remote → forward to the target as seen from here |
| Dynamic (`-D`) | SOCKS5 proxy on this machine, exit via the remote |

- Listen port `0` auto-picks a free port (local/dynamic; the chosen port is shown on the card). **Copy endpoint** puts the address on the clipboard.
- Tunnels honour ProxyJump chains and the fingerprint trust gate; start is refused for untrusted hosts. `ExitOnForwardFailure` makes bind errors fail fast with the log tail shown.
- State persists in `$DSH_HOME/ssh/tunnels.json` (+ per-tunnel logs): running tunnels are re-adopted after a plugin reload (pid + cmdline marker verified before signalling), crashes restart with capped backoff (10 tries), and **Auto-start on dsh startup** brings flagged tunnels up with dsh.
- **Start is truthful (0.5.1)**: start waits until the forward is actually established (local listen probe / ssh verbose marker, `tunnelStartTimeoutSeconds`, default 20) — slow jump/WAN auth or a late remote-forward refusal reports failure, never false "running". Auth/host-key/forward failures never auto-retry (no repeated login rounds); only transient crashes restart. Concurrent starts share one process, stop kills every process carrying the tunnel marker, editing a running tunnel restarts it with the new spec, and the Tunnels panel refreshes live status while open. ProxyJump askpass distinguishes hops by their config alias, so two hops with the same `user@host` on different ports each get their own password; key paths containing spaces are quoted in the generated config.
- **Lossless tool output (0.5.2)**: every tool result is sanitized to lossless JSON at the boundary — optional fields that are absent (untested host fingerprint, direct host jumpChain, never-started tunnel pid) are omitted instead of leaking `undefined`, which the host rejected as "value is not lossless JSON".
- Agent tools: `ssh_tunnels`, `ssh_tunnel_start`, `ssh_tunnel_stop`, `ssh_tunnel_create`. Commands: `/ssh tunnels`, `/ssh tunnel start|stop|restart <name>`.
- **Security**: the default listen host is `127.0.0.1`. A non-loopback listen address (e.g. `0.0.0.0`) exposes the forwarded service — or a SOCKS proxy — to your network, so the form and the create tool require explicit confirmation (`allowPublicBind` for the agent, which it must only pass when you asked). Remote non-loopback binds additionally need `GatewayPorts clientspecified` on the server.

## Remote workspaces — no mount, the agent works on the remote (0.3.0)

Each remote workspace is bound to **one host + one remote directory**. Files live only on the remote: nothing is mounted, nothing is copied locally, and no sshfs is needed. The agent works through the `ssh_ws_*` tools with workspace-relative paths; every path is confined to that root (`..`, absolute paths, and symlinks pointing outside are rejected — including a remote-side check after symlink resolution).

dsh only knows workspaces as local directories, so each remote workspace gets an empty placeholder directory at `$DSH_HOME/ssh/workspaces/<id>/` with a meta file (host + remotePath), registered as a dsh workspace when the running dsh has `ctx.workspaceRegistry`. Opening a session inside that workspace binds the tools to it automatically via the session cwd; without opening it, the tools default to the **active** workspace, or take an explicit `workspace: "<name>"` per call.

### Create your first remote workspace

1. Click **Add workspace** in dsh → the **Select Workspace Directory** dialog opens with **Local** / **Remote** tabs.
2. **Remote** tab: pick a configured host, then browse its folders in a VS Code Explorer-style tree (chevron expand/collapse with indent guides, children lazy-load on first expand and stay cached, breadcrumb shows the selected folder, pencil to type a path — ancestors expand and the folder is selected — **Show hidden** and **Refresh** in the footer). Clicking a folder selects it and toggles expansion; the chevron toggles only. **Add remote workspace** acts on the selected folder (name derives from it unless you type one); the plugin verifies it exists on the remote, creates the record, and dsh opens a session in it. The **Local** tab is the same tree rooted at your home directory, with **Open** on the selected folder. Keyboard: ↑/↓ move selection, → expand / go to first child, ← collapse / go to parent, Enter opens the selected folder, Esc closes.
3. **New folder** (both tabs, footer): creates one folder inside the selected folder — locally or on the SSH host — then expands the parent and selects the new folder.
4. **Clone repository** (both tabs, footer, clones into the selected folder): paste an `https://…`, `git@host:owner/repo`, `ssh://…` or `file://…` URL, adjust the derived folder name, optional branch and shallow toggle → **Clone**. Local clones run `git` on the dsh host; remote clones run as a detached job **on the SSH host** (ProxyJump + host-key trust apply). Progress and log tail show in the dialog with **Cancel clone**; on success the cloned folder opens as the workspace (remote: a remote workspace is created for it). Authentication uses the machine's existing git credentials / SSH keys — tokens or passwords embedded in the URL are stripped with a warning and never stored or logged. A cancelled/failed clone offers **Remove partial folder & retry** (only a partial clone directory is ever removed; pre-existing content is refused).
5. If no host is enabled yet, the Remote tab points you to **Settings > SSH** to add one first (Settings is only for hosts + SSHFS now — there is no workspace form there).

Picker robustness (0.6.3): switching hosts resets the Remote tree to that host's default directory (a previous host's path is never browsed, shown, or submitted on the new host; a failed root browse disables Add/New folder/Clone and offers **Retry**), slow browse/refresh results from a previous host or a superseded request are discarded instead of overwriting the current tree, a just-created folder survives a stale Refresh, and switching tabs while the Local tree is still loading no longer leaves Local empty (returning to an empty/error tab retries). On touch screens the tree chevron hit area is 40×40, collapsing an ancestor moves the selection to that visible folder, the footer always shows the full selected path, and path-edit reveal inserts externally-created folders into the tree and scrolls the selection into view.

Manual command: `/ssh ws list|create <name> <host> <remotePath>|use <name>|remove <name>`.

Mechanism (0.3.3, matching flymysql/dsh-remote): ui-workspace declares single-kind directory-flow slots (`sidebar.workspaces.directoryFlow`, `conversation.hero.workspace.directoryFlow`, `workspace.picker.directoryFlow`) normally occupied by the host's own directory picker at priority 0. This plugin registers its Local/Remote dialog there at **priority -100**, so it replaces that dialog on all surfaces; picking a local folder or a remote workspace returns the path to the host via `onPicked()`. Since 0.6.5 it also registers the fourth slot dsh 0.4 added, `workspace.dialogs.directoryFlow` (Edit project → **Add folder**): the same Local/Remote dialog appears there, a Remote pick creates the binding + placeholder and the host appends that placeholder as an **extra folder of the edited project** (existing folders untouched, no duplicate standalone workspace registered; promote it to main in the dialog if it should lead). On hosts without that slot (≤0.3) registration of the other three is unaffected. If the Remote tab is missing, check the browser console for `[dsh-ssh] directoryFlow registered` lines and your dsh version; `/ssh ws create` always works. Note: if dsh-remote is also installed, both plugins claim the same slots — only one dialog wins.

### Remote workspace or SSHFS mount?

| | Remote workspace (0.3.0) | SSHFS mount (0.2.0) |
|---|---|---|
| Extra install | None (OpenSSH client only) | sshfs/FUSE on the dsh host |
| Where files live | Only on the remote | Look like local files through FUSE |
| How the agent edits | `ssh_ws_*` tools | Normal file tools at the mountpoint |
| Builds/tests | `ssh_ws_job_start` directly on the remote | `ssh_job_start` with remote cwd (avoid FUSE) |
| Best when | Remote work is the main flow, many hosts/projects | Local tools/IDE need to see the files |

Compared to dsh-remote: this plugin implements the core only (binding + agent tools) — **no** IDE/editor/file tree/terminal/Git UI. If you need that interface, install dsh-remote; the two plugins can run side by side.

Limits: read/write/edit per file up to `maxWorkspaceFileBytes` (default 1 MB; use `ssh_upload`/`ssh_download` for larger files), binary files are refused for reading, search/list results are capped and skip ignore directories (`.git`, `node_modules`, ...). The remote is assumed to be POSIX sh (Linux/macOS).

## SSHFS-mount a remote directory as a workspace (0.2.0)

A dsh workspace is a persistent record over a **local directory** (sessions group by cwd) — there is no remote filesystem backend. So the plugin SSHFS-mounts the remote directory onto a local mountpoint, then registers that mountpoint as a workspace named `SSH: <host>` when the running dsh has `ctx.workspaceRegistry` (newer dsh). On older dsh without the registry the mount still works; the status line gives you the mountpoint path to add as a workspace/project manually in the dsh UI, or to use directly.

### Install sshfs on the dsh host

| Platform | Install |
|---|---|
| Debian/Ubuntu | `sudo apt install sshfs` |
| Arch | `sudo pacman -S sshfs` |
| Fedora | `sudo dnf install fuse-sshfs` |
| macOS | Install macFUSE (macfuse.github.io) + `brew install gromgit/fuse/sshfs-mac`, allow the system extension, restart dsh |
| Windows | WinFsp + SSHFS-Win — drive-letter/UNC mounts make workspace registration best-effort only; prefer running dsh on Linux/macOS for the mount feature |

If sshfs is missing, Mount reports a clear error with per-platform install guidance instead of crashing the plugin.

### Mount your first workspace

1. Settings > SSH > edit the host: fill in **Remote directory** (e.g. `~/project` or `/srv/app`; must be absolute or `~/...`).
2. Optional, under **SSHFS mount (advanced)**: **Auto-mount workspace on dsh startup**, **Mount read-only**. The local mountpoint is derived automatically (`$DSH_HOME/ssh/mounts/<id>`, created 0700; a pre-0.3.4 `mounts/<name>` directory keeps being used).
3. Click **Mount workspace**. The host card shows the state: mounted / not mounted / stale + mountpoint + whether it is registered as a workspace. **Unmount**/**Remount** are right on the card.
4. Open the `SSH: <name>` workspace (if registered) or point a session at the mountpoint — the agent edits files with the normal file tools at the mountpoint.

Manual command: `/ssh workspace <name> [mount|unmount|remount|status]`. Agent tools: `ssh_workspace_mount`, `ssh_workspace_unmount`, `ssh_workspace_status`.

### Edit through the mount, build through jobs

- **Edit/read files**: through the mountpoint with the normal file tools — convenient, visible on the remote immediately.
- **Builds/tests/heavy commands**: use `ssh_job_start` with `cwd` set to the **remote** path, NOT through FUSE. Large recursive scans (grep/find over a whole repo, `node_modules`) through the mount are very slow due to FUSE latency — run those on the remote with `ssh_exec`/`ssh_job_start`.
- The mount uses `reconnect`, 15s×3 keepalive, and a short cache (5s) so remote-side edits show up quickly; remote symlinks are not followed onto the local machine.

### Unmount, stale, busy

- Unmount **keeps the workspace registration** by default, so old sessions stay grouped under that workspace while it is not mounted. To remove the registration: the `ssh_workspace_unmount` tool with `unregister=true`, or config `unregisterWorkspaceOnUnmount: true`. Unregistering deletes no directories, files, or sessions.
- A **stale** mount (network drop / remote reboot: still in the mount table but not answering) shows STALE — click **Remount** (unmount, then mount again; a hard-stale mount is lazy-detached). Do not try to read files through a stale mount; it will hang.
- Unmount reports **busy** when files/sessions still use the mountpoint — close them and unmount again. The plugin never kills your processes; lazy unmount (`force=true` via the tool) happens only when you explicitly ask.
- Mountpoint safety: system directories (`/`, `/etc`, `/usr`, ...), the home root, `$DSH_HOME`, symlinks, and non-empty directories not created by the plugin are refused — it will not mount over your files. A disabled host is never mounted or auto-mounted.
- Auto-mount on startup runs in the background for enabled hosts with `autoMount` on; failures are only logged and never block dsh startup.

## How the agent uses it

| Tool | Purpose |
|---|---|
| `ssh_hosts` | List hosts (never includes credentials) |
| `ssh_exec` | Short command, wait for the result; timeout + output cap |
| `ssh_job_start` | **Offload heavy/long work**: runs detached, returns a job id immediately |
| `ssh_job_status` / `ssh_job_logs` | Poll state / read the log (tail) |
| `ssh_job_list` / `ssh_job_kill` | List jobs / kill the whole process group |
| `ssh_upload` / `ssh_download` | scp files/directories, size-capped |
| `ssh_workspace_mount` / `ssh_workspace_unmount` / `ssh_workspace_status` | Mount/unmount/status for the SSHFS workspace + registration |
| `ssh_workspaces` | List remote workspaces + the default one |
| `ssh_ws_read` / `ssh_ws_write` / `ssh_ws_edit` | Read/write/patch files in a remote workspace (relative paths, confined to the root) |
| `ssh_ws_list` / `ssh_ws_search` | List the file tree / search names+content on the remote (ignore-aware) |
| `ssh_ws_exec` / `ssh_ws_job_start` | Short command / heavy detached job with cwd inside the remote workspace |
| `ssh_tunnels` / `ssh_tunnel_start` / `ssh_tunnel_stop` / `ssh_tunnel_create` | List/start/stop/define local, remote, and SOCKS5 tunnels |

**Host references (0.5.3)**: wherever a host is named — tools, tunnels, workspace create, jump-host references, `/ssh` commands, quick exec — any alias works: exact display name (preferred), stable id, address, `user@host[:port]`, the name without its parenthetical suffix (`US 6-8` for `US 6-8 (107.175.127.199)`), the parenthetical content alone, case/whitespace variants, or a unique prefix/substring. `ssh_hosts` lists each host's `aliases`. A reference matching several hosts at the same strength is an ambiguity error listing the candidates (retry with the exact name/id); an unknown one lists the configured hosts. A wrong user or port never resolves to a configured host.

Example offload flow: the agent `ssh_upload`s sources → `ssh_job_start` runs the build → does other work → `ssh_job_logs` checks progress → `ssh_download`s the artifact. On the remote, a job lives in `~/<remoteJobDir>/<jobId>/` (`cmd.sh`, `log`, `pid`, `exit`); dsh-side state is kept in `$DSH_HOME/ssh/jobs.json`, so polling/killing still works after a dsh restart.

User command: `/ssh status|hosts|jobs|tunnels|tunnel start|stop|restart <name>|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create <name> <host> <remotePath>|use <name>|remove <name>]`.

## Security & storage

- Data lives in `$DSH_HOME/ssh/` (directory 0700): `hosts.json`, `jobs.json`, and `tunnels.json` at 0600, `keys/` at 0700, a plugin-private `known_hosts`, ControlMaster sockets in `cm/`, generated ProxyJump configs `ssh-config-<hash>.conf` (0600, no secrets), and tunnel logs in `tunnel-logs/`.
- Secrets are **never** returned to the model/UI/logs: the UI only sees a "secret stored" flag, and leaving the secret field empty when editing a host keeps the existing secret.
- Every command runs `ssh`/`scp` via argument arrays (no local shell string building); host/username are strictly validated against option injection. A remote command is a shell command by the tool's very nature — what the agent can run on the remote is exactly what that SSH user can run, so use a least-privilege user for important hosts.
- Host keys (0.3.4): default `hostKeyPolicy: "prompt"` — the plugin keeps its own `known_hosts` (0600, never your `~/.ssh/known_hosts`), and a new host's key must be confirmed by fingerprint in Settings > SSH (**Test** or **Trust host key**) before ssh/scp/sshfs run with `StrictHostKeyChecking=yes`. Agent tools refuse untrusted hosts with a clear message; they never silently accept a first key. If a key later **changes**, connections fail closed naming the trusted and newly presented fingerprints — use **Reset host key** on the host card, then re-confirm, only if the server was legitimately rebuilt. `hostKeyPolicy: "accept-new"` restores the pre-0.3.4 auto-pin-on-first-use; `"off"` disables checking (not recommended). The legacy `strictHostKeyChecking` config still maps onto these policies.
- Killing a job verifies the `/proc/<pid>/cmdline` marker contains that job's own `run.sh` — a recycled pid is never killed by mistake.
- The Settings routes are not behind dsh's token gate, so they carry a same-origin guard; responses are always redacted.

## Config (namespace `dsh-ssh`)

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Disable all SSH tools |
| `connectTimeoutSeconds` | 10 | Connection timeout |
| `tunnelStartTimeoutSeconds` | 20 | Wait for a tunnel forward to be truly established before reporting start success/failure |
| `defaultTimeoutSeconds` | 120 | Default timeout for `ssh_exec` |
| `maxTimeoutSeconds` | 3600 | Timeout ceiling |
| `maxOutputBytes` | 65536 | Output cap per stream (middle-truncated, marked) |
| `connectionReuse` | `true` | Reuse connections via ControlMaster |
| `hostKeyPolicy` | `prompt` | `prompt` = confirm fingerprint in Settings first; `accept-new` = auto-pin first key; `off` = no checking |

Add via `cordis.patch.yml` when needed: `hostKeyPolicy` (`prompt` default | `accept-new` | `off`), `maxWorkspaceFileBytes` (1 MB), `workspaceIgnoreDirs`, `maxTransferBytes` (512 MB), `remoteJobDir` (`.dsh-ssh/jobs`), `sshConfigPath` (override the `~/.ssh/config` import source), `sshBinary`/`scpBinary`/`sshfsBinary`/`fusermountBinary`, `unregisterWorkspaceOnUnmount` (default `false` = keep the workspace registration on unmount).

## Known limitations

- Not yet verified on a real dsh + real SSH server + real sshfs/FUSE (tests stub ssh/scp/sshfs/fusermount, but the job lifecycle runs for real through `setsid/nohup` in a sandbox; workspace registration is tested against a mock registry). On first use: test the connection, try a short job, then mount a small directory.
- Automatic workspace registration needs a dsh with `ctx.workspaceRegistry`; on older versions, add the mountpoint as a workspace manually as described in the mount section.
- The Remote tab needs the ui-workspace directory-flow slots; on a host without them the stock dialog stays and `/ssh ws create` is the path. The Local tab is a plain in-app browser (no native OS folder chooser).
- Password auth needs OpenSSH ≥ 8.4 (`SSH_ASKPASS_REQUIRE`); key/agent auth is unaffected. Password jump hops are supported via the same askpass mechanism.
- Tunnel processes are detached: they keep running if dsh exits, and are re-adopted (or restarted, if desired/auto-start) on next load. Stopping a tunnel verifies the pid's cmdline marker first — a recycled pid is never killed. On non-Linux hosts without `/proc`, adoption falls back to pid liveness only.
- Remote jobs assume POSIX sh + `base64`, `setsid`, `nohup` (Linux/macOS). Windows remotes do not support jobs yet.
- No per-host command allowlist yet; control access with a least-privilege SSH user and by disabling hosts when not in use.

## Tests

```sh
npm test   # node --test, stubbed ssh/scp/sshfs/fusermount, no network needed
```

## Attribution

The remote-workspace core (host+directory binding, placeholder registration, agent tools confined to the workspace root) was inspired by [flymysql/dsh-remote](https://github.com/flymysql/dsh-remote) (MIT). Architecture was learned from its source; no code was copied.

## License

MIT
