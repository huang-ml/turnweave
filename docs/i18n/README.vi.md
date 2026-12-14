# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · **Tiếng Việt** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Türkçe](README.tr.md)

**Làm tiếp công việc từ Claude Code trong Codex rồi chuyển kết quả về Claude.** Mỗi agent dùng phiên làm việc, plugin, thông tin đăng nhập và quyền truy cập riêng. Turnweave chuyển nội dung trao đổi và những quyết định mà agent tiếp theo cần biết.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Cài đặt

Dùng Node.js 20 trở lên. Nếu cần máy chủ MCP, cài thêm `turnweave-mcp@1.0.0` cùng với CLI.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Chạy từ mã nguồn

Cần Git và Node.js 20 trở lên trên macOS hoặc Linux. Hãy đăng nhập các agent cần dùng. Nếu đã có mã nguồn, bắt đầu từ lệnh `npm ci` trong thư mục gốc của Turnweave. Thiết lập `PATH` chỉ có hiệu lực trong terminal hiện tại.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

Trong cùng terminal, chuyển đến đúng thư mục dự án nơi bạn đã mở Claude Code. Danh sách phiên được sắp theo lần cập nhật gần nhất.

```bash
turnweave sessions claude
```

## Mở lại công việc trong Codex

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

---

[Hướng dẫn](../README.md) · [Chuyển phiên](../site/handoffs.md) · [Quyền riêng tư](../site/privacy.md) · [Xử lý lỗi](../site/troubleshooting.md) · [Đóng góp](../DEVELOPMENT.md) · [MIT](../../LICENSE)
