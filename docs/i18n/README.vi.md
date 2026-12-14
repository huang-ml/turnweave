# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · **Tiếng Việt** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Làm tiếp công việc từ Claude Code trong Codex rồi chuyển kết quả về Claude.** Mỗi agent dùng phiên làm việc, plugin, thông tin đăng nhập và quyền truy cập riêng. Turnweave chuyển nội dung trao đổi và những quyết định mà agent tiếp theo cần biết.

[1.1.2](https://github.com/huang-ml/turnweave/releases/tag/v1.1.2) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Cài đặt

Đăng nhập Codex để làm tiếp một phiên Claude Code đã lưu. Bạn không cần cài MCP để chuyển phiên.

**macOS / Linux** · [Xem mã cài đặt](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

Lệnh này cài Turnweave vào `~/.local/bin` mà không cần `sudo`. Trình cài sẽ tải bản Node.js riêng nếu cần. Nếu terminal chưa nhận lệnh `turnweave`, hãy chạy dòng `export PATH` mà trình cài in ra.

**Hoặc dùng npm**

Turnweave CLI cần Node.js 18.18 trở lên.

```bash
npm install --global turnweave@1.1.2
turnweave --version
```

## [Kiểm tra môi trường](../site/health-checks.md)

Mở thư mục dự án nơi bạn đã chạy Claude Code. Lệnh `doctor` kiểm tra các agent đã cài, trạng thái đăng nhập, plugin và khả năng đọc lịch sử phiên mà không thay đổi cấu hình.

```bash
turnweave doctor
```

Tìm dòng `claude->codex` trong mục `Available routes`. `CONFIGURED` nghĩa là bước kiểm tra trên máy đã đạt. Lệnh `turnweave doctor --deep` gửi câu hỏi thật đến từng agent và có thể tiêu tốn hạn mức.

Nếu thiếu plugin hoặc skill, bạn có thể thấy `NOT CONFIGURED`. Bạn vẫn có thể xem trước phiên đã lưu bằng `--no-import --dry-run`.

## Chọn phiên tương tác

Chạy lệnh sau trong đúng thư mục bạn đã mở khi bắt đầu phiên.

```bash
turnweave session
```

Chạy `turnweave session claude` để xem ngay danh sách phiên Claude Code. Nhấn `/` để lọc theo ID, ngày hoặc lane và `r` để tải lại. Lần đầu chuyển sang Codex, nhấn `t` để đổi giữa nhập lịch sử và chỉ gửi văn bản nếu có cả hai lựa chọn.

Dùng ↑/↓ và Enter để chọn agent ban đầu, chọn phiên rồi chọn agent muốn dùng tiếp. Nhấn `p` để xem tin nhắn đầu tiên của bạn, Esc để quay lại hoặc `q` để thoát. Lần nhấn Enter cuối sẽ mở agent.

Nếu thấy `No conversation text` sau khi dùng `/clear`, hãy chọn phiên cũ hơn và nhấn `p` để tìm lại yêu cầu. Phiên chỉ có lệnh vẫn mở được bằng Claude. Sau khi gửi tin nhắn mới trong Claude, nhấn `r` để tải lại. [Hướng dẫn kiểm tra](../site/troubleshooting.md#the-picker-reports-no-conversation-text) giải thích từng trạng thái của lệnh `turnweave sessions claude --check` từ bản 1.1.2.

## Mở lại công việc trong Codex

Liệt kê các phiên Claude Code của dự án. Phiên cập nhật gần nhất sẽ hiện đầu tiên.

```bash
turnweave sessions claude
```

Thay `UUID` bằng ID đầy đủ của phiên cần chuyển. Bước xem trước chỉ đọc cuộc trò chuyện, chưa liên kết phiên hay mở Codex.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Kiểm tra kết quả xem trước rồi chạy lệnh sau ngay trong thư mục đó để Codex thấy cả các thay đổi chưa commit.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** khởi động Codex với một đoạn ngữ cảnh giới hạn và đường dẫn tới bản trích xuất đầy đủ. Bỏ cờ này ở cả hai lệnh nếu muốn dùng plugin nhập phiên chính thức của OpenAI trong lần chuyển đầu.
- **`--include-memory`** gửi tối đa 200 dòng hoặc 25 KiB đầu tiên của `MEMORY.md` của dự án Claude cho lần chuyển này. Hãy đọc lại trước khi gửi. Nội dung có thể xuất hiện trong tham số tiến trình, bản lưu cục bộ và yêu cầu gửi đến nhà cung cấp của agent nhận.

## [Hướng dẫn của dự án](../site/project-context.md)

Xem trước các tệp trong dự án. Dùng `--include-project` với `--from claude` để gửi hướng dẫn và các quy tắc phù hợp. Lặp lại `--path` cho từng tệp. Lần nhập đầu bằng plugin có thể sao chép kết quả công cụ cũ. Dùng `--no-import` để chỉ chuyển văn bản.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Chuyển ngay trong agent

Chạy `turnweave doctor --fix` để xem và xác nhận cài đặt các hook và skill. Mở `turnweave claude`, gõ `/turnweave codex` trong Claude Code và dùng `$turnweave claude` trong Codex để quay lại. Mỗi luồng công việc (lane) liên kết một phiên của mỗi agent.

## [Có cần MCP không?](../site/mcp.md)

Model Context Protocol (MCP) là chuẩn giúp ứng dụng AI gọi công cụ bên ngoài. Cài thêm `turnweave-mcp` nếu muốn ứng dụng kiểm tra công việc đang chờ chuyển hoặc liệt kê các agent được hỗ trợ. Ứng dụng chỉ có thể tìm kiếm trong nội dung đã lưu khi bạn bật `--allow-content`.

## Chạy từ mã nguồn

Cần Git và Node.js 20 trở lên trên macOS hoặc Linux. Hãy đăng nhập các agent cần dùng. Nếu đã có mã nguồn, bắt đầu từ lệnh `npm ci --ignore-scripts` trong thư mục gốc của Turnweave. Thiết lập `PATH` chỉ có hiệu lực trong terminal hiện tại.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Hướng dẫn](../README.md) · [Chuyển phiên](../site/handoffs.md) · [Quyền riêng tư](../site/privacy.md) · [Xử lý lỗi](../site/troubleshooting.md) · [Đóng góp](../DEVELOPMENT.md) · [MIT](../../LICENSE)
