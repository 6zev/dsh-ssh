# dsh-ssh

Plugin DeepSeek Harness (dsh): quản lý host SSH trong **Settings > SSH**, agent có tool để chạy lệnh, tải file và **đẩy job nặng/dài hơi sang máy remote** (build, download, train, test dài) để giảm tải host dsh. Job chạy detached trên remote — sống qua mất kết nối SSH và restart dsh.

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

## Agent dùng thế nào

| Tool | Việc |
|---|---|
| `ssh_hosts` | Liệt kê host (không bao giờ kèm credential) |
| `ssh_exec` | Lệnh ngắn, chờ kết quả; có timeout + cắt output |
| `ssh_job_start` | **Đẩy việc nặng/dài**: chạy detached, trả job id ngay |
| `ssh_job_status` / `ssh_job_logs` | Poll trạng thái / xem log (tail) |
| `ssh_job_list` / `ssh_job_kill` | Danh sách job / kill cả process group |
| `ssh_upload` / `ssh_download` | scp file/thư mục, có giới hạn dung lượng |

Ví dụ luồng offload: agent `ssh_upload` source → `ssh_job_start` chạy build → làm việc khác → `ssh_job_logs` xem tiến độ → `ssh_download` artifact. Job trên remote nằm ở `~/<remoteJobDir>/<jobId>/` (`cmd.sh`, `log`, `pid`, `exit`); trạng thái phía dsh lưu ở `$DSH_HOME/ssh/jobs.json` nên restart dsh vẫn poll/kill được.

Lệnh cho người dùng: `/ssh status|hosts|jobs|test <name>`.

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

Thêm qua `cordis.patch.yml` khi cần: `maxTransferBytes` (512MB), `strictHostKeyChecking`, `remoteJobDir` (`.dsh-ssh/jobs`), `sshBinary`/`scpBinary`.

## Giới hạn đã biết

- Chưa verify trên dsh thật + SSH server thật (test dùng stub ssh/scp nhưng job lifecycle chạy thật qua `setsid/nohup` trong sandbox). Lần đầu dùng hãy Test kết nối và thử một job ngắn.
- Password auth cần OpenSSH ≥ 8.4 (`SSH_ASKPASS_REQUIRE`); key/agent không bị ảnh hưởng.
- Job remote giả định POSIX sh + `base64`, `setsid`, `nohup` (Linux/macOS). Windows remote chưa hỗ trợ job.
- Chưa có allowlist lệnh theo host; kiểm soát bằng user SSH ít quyền + tắt host khi không dùng.

## Test

```sh
npm test   # node --test, stub ssh/scp, không cần mạng
```

---

## English summary

dsh-ssh adds an **SSH** Settings tab to DeepSeek Harness: add hosts (agent / key-path / pasted-key / password auth), test connections, and give the agent tools to exec short commands, transfer files, and offload heavy long-running jobs detached to remote machines (`ssh_job_start` → poll status/logs → kill), surviving disconnects and dsh restarts. Secrets stay in `$DSH_HOME/ssh` (0600), are never exposed to the model/UI/logs, and all ssh/scp invocations use argument arrays. Install: `dsh plugin --profile web add ~/workspace/dsh-ssh`, restart, then Settings > SSH.
