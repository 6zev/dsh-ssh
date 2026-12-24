# dsh-ssh

A DeepSeek Harness (dsh) plugin: manage SSH hosts in **Settings > SSH**, and give the agent tools to run commands, transfer files, and **offload heavy or long-running jobs to a remote machine** (builds, downloads, training, long test runs) so the dsh host stays unloaded. Jobs run detached on the remote — they survive SSH disconnects and dsh restarts. Since 0.3.0 there are also **remote workspaces with no mount**: bind one host + remote directory as a workspace and the agent reads/edits/searches/builds directly on the remote via the `ssh_ws_*` tools (core inspired by flymysql/dsh-remote, MIT — architecture learned, no code copied). Since 0.3.1 a remote workspace can be added directly from a button next to **Add workspace** in the sidebar (when the host exposes the header-action slot). The SSHFS mount path from 0.2.0 remains as a secondary option.

## Install

```sh
dsh plugin --profile web add github:6zev/dsh-ssh
# or from a local checkout:
dsh plugin --profile web add ~/workspace/dsh-ssh
# restart dsh web, then open Settings > SSH
```

Requirements: an OpenSSH client on the dsh host (`ssh`/`scp` in PATH — usually preinstalled on Linux/macOS; Windows needs the OpenSSH Client feature).

## Add your first host

1. Settings > SSH > **Add host**: set a name (e.g. `vps-sg`), host/IP, port, username.
2. Pick an auth method, in order of preference:
   - **SSH agent / default keys** — uses the existing keys of the user running dsh (`~/.ssh`); no secret is stored.
   - **Private key file path** — a key file on the dsh host, e.g. `~/.ssh/id_ed25519`.
   - **Paste private key** — the key is written to `$DSH_HOME/ssh/keys/<name>.key` (0600).
   - **Password** — stored in `$DSH_HOME/ssh/hosts.json` (0600) and passed to ssh via `SSH_ASKPASS` (never via argv). Use only when no key is available.
3. Add tags/notes so the agent picks the right machine (e.g. `gpu, build` / "8 cores, docker available"), and a default working directory if you want one.
4. Click **Test connection** — once it passes, the agent can use the host immediately. Toggle a host off to make every tool refuse it.

No key yet? Create one and install it on the remote:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519
ssh-copy-id -p <port> <user>@<host>
```

## Remote workspaces — no mount, the agent works on the remote (0.3.0)

Each remote workspace is bound to **one host + one remote directory**. Files live only on the remote: nothing is mounted, nothing is copied locally, and no sshfs is needed. The agent works through the `ssh_ws_*` tools with workspace-relative paths; every path is confined to that root (`..`, absolute paths, and symlinks pointing outside are rejected — including a remote-side check after symlink resolution).

dsh only knows workspaces as local directories, so each remote workspace gets an empty placeholder directory at `$DSH_HOME/ssh/workspaces/<id>/` with a meta file (host + remotePath), registered as a dsh workspace when the running dsh has `ctx.workspaceRegistry`. Opening a session inside that workspace binds the tools to it automatically via the session cwd; without opening it, the tools default to the **active** workspace, or take an explicit `workspace: "<name>"` per call.

### Create your first remote workspace

1. Settings > SSH > **Remote workspaces** section: set a name, pick a host, enter the remote directory (e.g. `~/project`) — or click **Browse remote folders** to pick a directory on the remote machine.
2. Click **Create remote workspace** (the plugin verifies the directory exists on the remote before reporting success, and sets it active).
3. Open that workspace in the dsh workspace list, or just hand the agent work: it uses `ssh_ws_list/read/edit/search/exec` and `ssh_ws_job_start` for heavy builds/tests.

Manual command: `/ssh ws list|create <name> <host> <remotePath>|use <name>|remove <name>`.

### Add directly from dsh's Add workspace button (0.3.1)

Next to the **Add workspace** button at the top of the workspace list (sidebar) there is a 🖥 **Add remote workspace (SSH)** button:

1. Click 🖥 → a dialog opens: pick a configured host, browse folders on the remote machine (or type a path), set a name (leave empty to derive it from the folder name).
2. Click **Add workspace** → the plugin creates the remote workspace (same record as creating it in Settings, remote directory verified first) and asks dsh to open a new session in it.
3. If no host is enabled yet, the dialog points you to **Settings > SSH** to add one first.

Mechanism: dsh exposes a client slot, `sidebar.workspaces.header.action`, meant exactly for "one more way to add a workspace, such as a folder that is not picked on this machine" — the plugin registers its button there and uses the host's `addWorkspace(placeholderPath)` to open the workspace. The slot is **present in the dsh 0.3.0-rc.4 source** (verified) and **absent in 0.2.2-rc.5** (verified against a local install): on older dsh the 🖥 button simply does not appear, and you create the workspace in **Settings > SSH > Remote workspaces** as before — both paths create the same kind of record and can be mixed freely. `/ssh status` mentions this.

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

1. Settings > SSH > edit the host: fill in **Remote workspace directory** (e.g. `~/project` or `/srv/app`; must be absolute or `~/...`).
2. Optional: **Local mountpoint** (default `$DSH_HOME/ssh/mounts/<name>`, created 0700), **Auto-mount workspace on dsh startup**, **Mount read-only**.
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

Example offload flow: the agent `ssh_upload`s sources → `ssh_job_start` runs the build → does other work → `ssh_job_logs` checks progress → `ssh_download`s the artifact. On the remote, a job lives in `~/<remoteJobDir>/<jobId>/` (`cmd.sh`, `log`, `pid`, `exit`); dsh-side state is kept in `$DSH_HOME/ssh/jobs.json`, so polling/killing still works after a dsh restart.

User command: `/ssh status|hosts|jobs|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create <name> <host> <remotePath>|use <name>|remove <name>]`.

## Security & storage

- Data lives in `$DSH_HOME/ssh/` (directory 0700): `hosts.json` + `jobs.json` at 0600, `keys/` at 0700, a plugin-private `known_hosts`, ControlMaster sockets in `cm/`.
- Secrets are **never** returned to the model/UI/logs: the UI only sees a "secret stored" flag, and leaving the secret field empty when editing a host keeps the existing secret.
- Every command runs `ssh`/`scp` via argument arrays (no local shell string building); host/username are strictly validated against option injection. A remote command is a shell command by the tool's very nature — what the agent can run on the remote is exactly what that SSH user can run, so use a least-privilege user for important hosts.
- Host keys: `StrictHostKeyChecking=accept-new` by default (first connection pins the key into the plugin's `known_hosts`; a later key change is blocked). Set `strictHostKeyChecking: "yes"` in config for stricter behavior (pin manually first).
- Killing a job verifies the `/proc/<pid>/cmdline` marker contains that job's own `run.sh` — a recycled pid is never killed by mistake.
- The Settings routes are not behind dsh's token gate, so they carry a same-origin guard; responses are always redacted.

## Config (namespace `dsh-ssh`)

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Disable all SSH tools |
| `connectTimeoutSeconds` | 10 | Connection timeout |
| `defaultTimeoutSeconds` | 120 | Default timeout for `ssh_exec` |
| `maxTimeoutSeconds` | 3600 | Timeout ceiling |
| `maxOutputBytes` | 65536 | Output cap per stream (middle-truncated, marked) |
| `connectionReuse` | `true` | Reuse connections via ControlMaster |

Add via `cordis.patch.yml` when needed: `maxWorkspaceFileBytes` (1 MB), `workspaceIgnoreDirs`, `maxTransferBytes` (512 MB), `strictHostKeyChecking`, `remoteJobDir` (`.dsh-ssh/jobs`), `sshBinary`/`scpBinary`/`sshfsBinary`/`fusermountBinary`, `unregisterWorkspaceOnUnmount` (default `false` = keep the workspace registration on unmount).

## Known limitations

- Not yet verified on a real dsh + real SSH server + real sshfs/FUSE (tests stub ssh/scp/sshfs/fusermount, but the job lifecycle runs for real through `setsid/nohup` in a sandbox; workspace registration is tested against a mock registry). On first use: test the connection, try a short job, then mount a small directory.
- Automatic workspace registration needs a dsh with `ctx.workspaceRegistry`; on older versions, add the mountpoint as a workspace manually as described in the mount section.
- The Add-workspace picker button needs the `sidebar.workspaces.header.action` slot (present in dsh 0.3.0-rc.4, absent in 0.2.2-rc.5); Settings > SSH works everywhere.
- Password auth needs OpenSSH ≥ 8.4 (`SSH_ASKPASS_REQUIRE`); key/agent auth is unaffected.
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
