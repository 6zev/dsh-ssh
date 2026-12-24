# dsh-ssh

Plugin DeepSeek Harness (dsh): quản lý host SSH trong **Settings > SSH**, agent có tool để chạy lệnh, tải file và **đẩy job nặng/dài hơi sang máy remote** (build, download, train, test dài) để giảm tải host dsh. Job chạy detached trên remote — sống qua mất kết nối SSH và restart dsh. Từ 0.3.0 có **remote workspace không cần mount**: gắn một host + thư mục remote thành workspace, agent đọc/sửa/search/build thẳng trên remote qua tool `ssh_ws_*` (lõi lấy cảm hứng từ flymysql/dsh-remote, MIT — chỉ học kiến trúc, không copy code). Từ 0.3.1 thêm được workspace remote thẳng từ nút cạnh **Add workspace** ở sidebar (dsh có slot header action). Đường SSHFS mount của 0.2.0 vẫn giữ làm lựa chọn phụ.

## Cài đặt

```sh
dsh plugin --profile web add ~/workspace/dsh-ssh
# restart dsh web, mở Settings > SSH
```

Yêu cầu: host dsh có OpenSSH client (`ssh`/`scp` trong PATH — Linux/macOS thường có sẵn; Windows cần OpenSSH Client feature).

## Thêm host đầu tiên

1. Settings > SSH > **Thêm host**: đặt tên (vd `vps-sg`), host/IP, port, username.
2. Chọn cách xác thực, ưu tiên theo thứ tự:
   - **SSH agent / key mặc định** — dùng key sẵn có của user chạy dsh (`~/.ssh`), không lưu secret nào.
   - **Đường dẫn private key** — file key trên host dsh, vd `~/.ssh/id_ed25519`.
   - **Dán private key** — key được ghi vào `$DSH_HOME/ssh/keys/<name>.key` (0600).
   - **Mật khẩu** — lưu trong `$DSH_HOME/ssh/hosts.json` (0600), truyền cho ssh qua `SSH_ASKPASS` (không qua argv). Chỉ dùng khi không có key.
3. Điền tag/ghi chú để agent chọn đúng máy (vd `gpu, build` / "8 core, có docker"), thư mục làm việc mặc định nếu muốn.
4. Bấm **Test kết nối** — OK là agent dùng được ngay. Tắt host bằng nút bật/tắt; host tắt thì mọi tool đều từ chối.

Chưa có key? Tạo và cài lên remote:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519
ssh-copy-id -p <port> <user>@<host>
```

## Mount thư mục remote thành workspace (0.2.0)

Workspace của dsh là bản ghi bền vững trên **thư mục local** (session gom theo cwd) — không có backend filesystem remote. Nên plugin mount thư mục remote bằng **SSHFS** lên một mountpoint local, rồi đăng ký mountpoint đó thành workspace tên `SSH: <host>` nếu bản dsh đang chạy có `ctx.workspaceRegistry` (dsh mới). dsh cũ không có registry thì mount vẫn chạy, trạng thái sẽ đưa đường dẫn mountpoint để anh thêm thành workspace/project thủ công trong UI dsh, hoặc dùng thẳng đường dẫn đó.

### Cài sshfs trên host dsh

| Nền tảng | Cài |
|---|---|
| Debian/Ubuntu | `sudo apt install sshfs` |
| Arch | `sudo pacman -S sshfs` |
| Fedora | `sudo dnf install fuse-sshfs` |
| macOS | Cài macFUSE (macfuse.github.io) + `brew install gromgit/fuse/sshfs-mac`, cho phép system extension, restart dsh |
| Windows | WinFsp + SSHFS-Win — mount kiểu drive letter/UNC nên đăng ký workspace chỉ best-effort; nên chạy dsh trên Linux/macOS cho tính năng mount |

Thiếu sshfs thì Mount báo lỗi rõ kèm hướng dẫn cài theo nền tảng, không crash plugin.

### Mount workspace đầu tiên

1. Settings > SSH > sửa host: điền **Thư mục workspace trên remote** (vd `~/project` hoặc `/srv/app`; phải tuyệt đối hoặc `~/...`).
2. Tuỳ chọn: **Mountpoint local** (mặc định `$DSH_HOME/ssh/mounts/<name>`, tạo 0700), **Tự mount khi dsh khởi động**, **Mount chỉ-đọc**.
3. Bấm **Mount workspace**. Card host hiện trạng thái: đã mount/chưa mount/stale + mountpoint + đã đăng ký workspace hay chưa. **Unmount**/**Remount** ngay trên card.
4. Mở workspace `SSH: <name>` (nếu đã đăng ký) hoặc trỏ session vào mountpoint — agent sửa file bằng tool file thường tại mountpoint.

Lệnh tay: `/ssh workspace <name> [mount|unmount|remount|status]`. Tool cho agent: `ssh_workspace_mount`, `ssh_workspace_unmount`, `ssh_workspace_status`.

### Sửa qua mount, build qua job

- **Sửa/đọc file**: qua mountpoint bằng tool file thường — tiện, thấy ngay trên remote.
- **Build/test/lệnh nặng**: dùng `ssh_job_start` với `cwd` = đường dẫn **remote**, KHÔNG chạy qua FUSE. Quét đệ quy lớn (grep/find toàn repo, `node_modules`) qua mount rất chậm do độ trễ FUSE — chạy các lệnh đó trên remote bằng `ssh_exec`/`ssh_job_start`.
- Mount dùng `reconnect`, keepalive 15s×3, cache ngắn (5s) nên sửa file phía remote thấy lại nhanh; symlink remote không follow sang máy local.

### Unmount, stale, busy

- Unmount mặc định **giữ đăng ký workspace** để session cũ vẫn gom dưới workspace đó khi chưa mount lại. Muốn gỡ đăng ký: tool `ssh_workspace_unmount` với `unregister=true`, hoặc config `unregisterWorkspaceOnUnmount: true`. Gỡ đăng ký không xoá thư mục/file/session.
- Mount **stale** (mạng rớt/máy remote reboot: còn trong bảng mount nhưng không trả lời) hiện trạng thái STALE — bấm **Remount** (unmount rồi mount lại; stale cứng sẽ lazy-detach). Đừng cố đọc file qua mount stale, sẽ treo.
- Unmount báo **busy**: còn file/session đang dùng mountpoint — đóng chúng rồi unmount lại. Plugin không bao giờ kill process của anh; lazy unmount (`force=true` qua tool) chỉ khi anh chủ động yêu cầu.
- An toàn mountpoint: từ chối thư mục hệ thống (`/`, `/etc`, `/usr`...), home root, `$DSH_HOME`, symlink, và thư mục không rỗng không phải plugin tạo — không mount đè lên file của anh. Host đang tắt thì không mount/auto-mount.
- Auto-mount lúc khởi động chạy nền cho host bật `autoMount` + đang enabled; lỗi chỉ ghi log, không chặn dsh khởi động.


## Remote workspace — không mount, agent làm thẳng trên remote (0.3.0)

Mỗi remote workspace gắn cứng **một host + một thư mục remote**. File chỉ nằm trên remote: không mount, không copy về local, không cần sshfs. Agent thao tác qua tool `ssh_ws_*` với đường dẫn tương đối trong workspace; mọi đường dẫn bị giam trong thư mục gốc đó (chặn `..`, đường tuyệt đối, và symlink trỏ ra ngoài — kiểm tra cả phía remote sau khi resolve symlink).

dsh chỉ biết workspace là thư mục local, nên mỗi remote workspace có một thư mục placeholder rỗng ở `$DSH_HOME/ssh/workspaces/<id>/` kèm file meta (host + remotePath), được đăng ký thành workspace dsh nếu bản dsh có `ctx.workspaceRegistry`. Mở session trong workspace đó thì tool tự nhận binding theo cwd của session; không mở cũng dùng được — tool mặc định lấy workspace **active**, hoặc chỉ định `workspace: "<tên>"` trong từng lần gọi.

### Tạo workspace remote đầu tiên

1. Settings > SSH > mục **Workspace remote**: đặt tên, chọn host, điền thư mục remote (vd `~/project`) — hoặc bấm **Duyệt thư mục remote** để chọn thư mục trên máy remote.
2. Bấm **Tạo workspace remote** (plugin kiểm tra thư mục tồn tại trên remote trước khi báo thành công, và đặt nó làm active).
3. Mở workspace đó trong danh sách workspace của dsh, hoặc cứ giao việc: agent dùng `ssh_ws_list/read/edit/search/exec` và `ssh_ws_job_start` cho build/test nặng.

Lệnh tay: `/ssh ws list|create <name> <host> <remotePath>|use <name>|remove <name>`.

### Thêm thẳng từ nút Add workspace của dsh (0.3.1)

Cạnh nút **Add workspace** ở đầu danh sách workspace (sidebar) có thêm nút 🖥 **Thêm workspace remote (SSH)**:

1. Bấm nút 🖥 → hộp thoại mở: chọn host đã cấu hình, duyệt thư mục trên máy remote (hoặc gõ đường dẫn), đặt tên (bỏ trống thì tự lấy theo tên thư mục).
2. Bấm **Thêm workspace** → plugin tạo remote workspace (cùng record như tạo trong Settings, kiểm tra thư mục remote tồn tại trước) rồi nhờ dsh mở session mới trong workspace đó.
3. Chưa có host nào đang bật thì hộp thoại chỉ đường vào **Settings > SSH** để thêm host trước.

Cơ chế: dsh có slot client `sidebar.workspaces.header.action` dành đúng cho "thêm workspace bằng cách khác, vd thư mục không nằm trên máy này" — plugin đăng ký nút vào đó và dùng `addWorkspace(placeholderPath)` của host để mở. Slot này **có trong source dsh 0.3.0-rc.4** (đã kiểm chứng) và **không có trong bản 0.2.2-rc.5** (đã kiểm chứng bản cài local): trên dsh cũ nút 🖥 không hiện, cứ tạo workspace trong **Settings > SSH > Workspace remote** như cũ — hai đường tạo cùng một loại record, dùng lẫn nhau được. `/ssh status` có dòng nhắc việc này.

### Remote workspace hay SSHFS mount?

| | Remote workspace (0.3.0) | SSHFS mount (0.2.0) |
|---|---|---|
| Cần cài thêm | Không (chỉ OpenSSH client) | sshfs/FUSE trên host dsh |
| File ở đâu | Chỉ trên remote | Thấy như file local qua FUSE |
| Agent sửa file | Tool `ssh_ws_*` | Tool file thường tại mountpoint |
| Build/test | `ssh_ws_job_start` thẳng trên remote | `ssh_job_start` cwd remote (tránh FUSE) |
| Hợp khi | Làm việc remote là chính, nhiều host/project | Muốn tool local/IDE local nhìn thấy file |

So với dsh-remote: plugin này chỉ làm lõi (binding + tool agent), **không** có IDE/editor/cây file/terminal/Git UI. Cần giao diện đó thì cài dsh-remote; hai plugin dùng song song được.

Giới hạn: đọc/ghi/sửa mỗi file tối đa `maxWorkspaceFileBytes` (mặc định 1MB; file lớn dùng `ssh_upload`/`ssh_download`), file binary bị từ chối đọc, search/list có trần kết quả và bỏ qua thư mục ignore (`.git`, `node_modules`, ...). Remote giả định POSIX sh (Linux/macOS).

## Agent dùng thế nào

| Tool | Việc |
|---|---|
| `ssh_hosts` | Liệt kê host (không bao giờ kèm credential) |
| `ssh_exec` | Lệnh ngắn, chờ kết quả; có timeout + cắt output |
| `ssh_job_start` | **Đẩy việc nặng/dài**: chạy detached, trả job id ngay |
| `ssh_job_status` / `ssh_job_logs` | Poll trạng thái / xem log (tail) |
| `ssh_job_list` / `ssh_job_kill` | Danh sách job / kill cả process group |
| `ssh_upload` / `ssh_download` | scp file/thư mục, có giới hạn dung lượng |
| `ssh_workspace_mount` / `ssh_workspace_unmount` / `ssh_workspace_status` | Mount/unmount/xem trạng thái workspace SSHFS + đăng ký workspace |
| `ssh_workspaces` | Liệt kê remote workspace + workspace mặc định |
| `ssh_ws_read` / `ssh_ws_write` / `ssh_ws_edit` | Đọc/ghi/sửa file trong remote workspace (đường dẫn tương đối, bị giam trong root) |
| `ssh_ws_list` / `ssh_ws_search` | Liệt kê cây file / search tên+nội dung trên remote (ignore-aware) |
| `ssh_ws_exec` / `ssh_ws_job_start` | Lệnh ngắn / job nặng detached với cwd trong remote workspace |

Ví dụ luồng offload: agent `ssh_upload` source → `ssh_job_start` chạy build → làm việc khác → `ssh_job_logs` xem tiến độ → `ssh_download` artifact. Job trên remote nằm ở `~/<remoteJobDir>/<jobId>/` (`cmd.sh`, `log`, `pid`, `exit`); trạng thái phía dsh lưu ở `$DSH_HOME/ssh/jobs.json` nên restart dsh vẫn poll/kill được.

Lệnh cho người dùng: `/ssh status|hosts|jobs|test <name>|workspace <name> [mount|unmount|remount|status]|ws [list|create <name> <host> <remotePath>|use <name>|remove <name>]`.

## Bảo mật & lưu trữ

- Data ở `$DSH_HOME/ssh/` (thư mục 0700): `hosts.json` + `jobs.json` 0600, `keys/` 0700, `known_hosts` riêng của plugin, socket ControlMaster trong `cm/`.
- Secret **không** bao giờ trả về model/UI/log: UI chỉ thấy cờ "đã lưu secret", sửa host để trống ô secret = giữ nguyên.
- Mọi lệnh chạy bằng `ssh`/`scp` qua argument array (không ghép chuỗi shell ở máy local); host/username validate chặt chống chèn option. Lệnh remote là shell command theo đúng bản chất tool — agent chạy được gì trên remote là quyền của user SSH đó, hãy dùng user ít quyền cho host quan trọng.
- Host key: mặc định `StrictHostKeyChecking=accept-new` (lần đầu tự pin vào `known_hosts` của plugin, đổi key sau đó sẽ bị chặn). Đặt `strictHostKeyChecking: "yes"` trong config nếu muốn chặt hơn (phải pin tay trước).
- Kill job có kiểm tra marker `/proc/<pid>/cmdline` chứa đúng `run.sh` của job — không kill nhầm pid tái sử dụng.
- Route Settings không nằm sau token gate của dsh nên có same-origin guard; response luôn redacted.

## Config (namespace `dsh-ssh`)

| Key | Mặc định | Ý nghĩa |
|---|---|---|
| `enabled` | `true` | Tắt toàn bộ tool SSH |
| `connectTimeoutSeconds` | 10 | Timeout kết nối |
| `defaultTimeoutSeconds` | 120 | Timeout mặc định cho `ssh_exec` |
| `maxTimeoutSeconds` | 3600 | Trần timeout |
| `maxOutputBytes` | 65536 | Trần output mỗi stream (cắt giữa, có marker) |
| `connectionReuse` | `true` | ControlMaster dùng lại kết nối |

Thêm qua `cordis.patch.yml` khi cần: `maxWorkspaceFileBytes` (1MB), `workspaceIgnoreDirs`, `maxTransferBytes` (512MB), `strictHostKeyChecking`, `remoteJobDir` (`.dsh-ssh/jobs`), `sshBinary`/`scpBinary`/`sshfsBinary`/`fusermountBinary`, `unregisterWorkspaceOnUnmount` (mặc định `false` = giữ đăng ký workspace khi unmount).

## Giới hạn đã biết

- Chưa verify trên dsh thật + SSH server thật + sshfs/FUSE thật (test dùng stub ssh/scp/sshfs/fusermount nhưng job lifecycle chạy thật qua `setsid/nohup` trong sandbox; đăng ký workspace test bằng mock registry). Lần đầu dùng hãy Test kết nối, thử một job ngắn, rồi mount thử một thư mục nhỏ.
- Đăng ký workspace tự động cần bản dsh có `ctx.workspaceRegistry`; bản cũ hơn thì thêm mountpoint thành workspace thủ công như hướng dẫn ở mục mount.
- Password auth cần OpenSSH ≥ 8.4 (`SSH_ASKPASS_REQUIRE`); key/agent không bị ảnh hưởng.
- Job remote giả định POSIX sh + `base64`, `setsid`, `nohup` (Linux/macOS). Windows remote chưa hỗ trợ job.
- Chưa có allowlist lệnh theo host; kiểm soát bằng user SSH ít quyền + tắt host khi không dùng.

## Test

```sh
npm test   # node --test, stub ssh/scp/sshfs/fusermount, không cần mạng
```

---

## English summary

dsh-ssh adds an **SSH** Settings tab to DeepSeek Harness: add hosts (agent / key-path / pasted-key / password auth), test connections, and give the agent tools to exec short commands, transfer files, and offload heavy long-running jobs detached to remote machines (`ssh_job_start` → poll status/logs → kill), surviving disconnects and dsh restarts. Since 0.3.0 it also provides mount-free **remote workspaces** (core inspired by flymysql/dsh-remote, MIT — architecture only, no code copied): bind one host + remote directory, and the agent reads/edits/searches/builds directly on the remote via `ssh_ws_*` tools with paths confined to the workspace root; a local placeholder dir carries the binding meta and is registered as a dsh workspace when `ctx.workspaceRegistry` exists. Since 0.3.1 a remote workspace can be added directly from a button next to the sidebar **Add workspace** button via the host slot `sidebar.workspaces.header.action` (present in dsh 0.3.0-rc.4 source, absent in 0.2.2-rc.5; Settings > SSH remains the fallback). No IDE/editor/terminal/Git UI — that remains dsh-remote's territory. Since 0.2.0 it can also SSHFS-mount a host's `remoteWorkspacePath` at a local mountpoint (default `$DSH_HOME/ssh/mounts/<name>`) and register it as a dsh workspace (`SSH: <name>`) when `ctx.workspaceRegistry` exists; on older dsh it surfaces the mountpoint path for manual registration. Edit through the mount, run heavy builds via `ssh_job_start` with the remote cwd. Secrets stay in `$DSH_HOME/ssh` (0600), are never exposed to the model/UI/logs, and all ssh/scp/sshfs invocations use argument arrays. Install: `dsh plugin --profile web add ~/workspace/dsh-ssh`, restart, then Settings > SSH.
