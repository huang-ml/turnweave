# Kiểm tra chuyển phiên giữa 5 agent

Ngày 14 tháng 12 năm 2026 · Linux x64 · Kiểm thử trước khi phát hành 1.1.0

## Cách tiếp tục phiên Claude bằng Codex

Mở đúng thư mục đã dùng với Claude Code rồi chạy `turnweave session claude` với Turnweave 1.1.2. Nhấn `/` để lọc theo ID, ngày hoặc lane. Dùng ↑/↓ để chọn và `p` để xem tin nhắn đầu tiên trên máy. Nhấn Enter, chọn Codex rồi nhấn Enter lần nữa để mở. Nếu lịch sử chưa cập nhật, nhấn `r` ở danh sách phiên.

Chạy `turnweave sessions claude --check` để tìm các phiên có trạng thái `has-text` mà không in nội dung trò chuyện. Chọn một phiên và nhấn `p` để xác nhận đúng yêu cầu.

Từ 1.1.1, nếu phiên chỉ có lệnh như `/clear`, bạn vẫn có thể mở lại bằng Claude. Để chuyển sang Codex, hãy nhấn `p` và chọn phiên có nội dung trao đổi. Khi dùng tính năng nhập chính thức, số tin nhắn nhập vào Codex và phần ngữ cảnh bổ sung được tính riêng. Phần bổ sung trống có thể là bình thường nếu lịch sử đã được nhập.

Nếu có plugin nhập lịch sử chính thức, lần đầu chuyển sang Codex cho phép dùng `t` để đổi cách chuyển. Nhập lịch sử có thể mang theo cả đầu vào và kết quả công cụ trước đây. Dùng `turnweave session claude --no-import` để luôn chọn văn bản cho lượt chuyển mới. Nhấn Enter ở màn hình cuối có thể sử dụng hạn mức của nhà cung cấp.

Mỗi agent vẫn quản lý phiên, quyền và plugin riêng. Để chọn thêm quy tắc dự án hay bộ nhớ Claude, hãy xem [hướng dẫn ngữ cảnh dự án](site/project-context.md) và xem trước bằng `handoff --dry-run`. Thư mục `.claude` không tự động được sao chép sang Codex.

## Kết quả theo agent trước khi phát hành 1.1.0

| CLI đã chạy | Rủi ro đã xử lý | Cách kiểm tra và giới hạn |
| --- | --- | --- |
| Claude Code 2.1.341 | Hook không chạy nhưng lệnh khởi động lại báo đã nhận dữ liệu. Hook thiếu Node.js trong shell. | Kiểm tra plugin thật cả khi cài và khi chỉ nạp cho một lần mở. Kiểm thử hook Turnweave với dữ liệu mẫu. Launcher cung cấp đường dẫn Node.js cho tiến trình Claude mà nó mở. |
| Codex CLI 0.177.4 | Phiên con bị chọn nhầm, kho lớn làm hết giới hạn tìm kiếm, nhập lịch sử lặp lại. | Thử nhập transcript mẫu bằng plugin chính thức, kiểm tra ID và nội dung, thử với 301 phiên cũ. CLI Codex vẫn quản lý lịch sử riêng. |
| Grok 2.0.21 | Nhận nhầm workspace hoặc nhầm giữa định dạng cũ và Grok 2. | Đối chiếu CLI thật và thử với hai định dạng mẫu. Grok 2 cần `grok export` để đọc nội dung. Tiêu đề Markdown giống nhãn người nói có thể gây nhầm. |
| Antigravity 1.5.30 | Một phiên vừa tạo ở cửa sổ khác bị nhận nhầm. Bản ghi bị cắt làm mất dấu nhận diện. | Kiểm tra CLI và mô phỏng các phiên đồng thời, thiếu chỉ mục, khác dự án, nội dung dài. Nếu thiếu bằng chứng liên kết, phiên có thể chưa xuất hiện cho đến khi có thêm tin nhắn trong thư mục đó. |
| OpenCode 1.19.6 | Lệnh ghi hoàn tất nhưng sai phiên hoặc thiếu nội dung. Dòng lệnh quá dài. | Tạo phiên mẫu trong kho riêng, dùng OpenCode thật để liệt kê và xuất lại. SQLite kiểm tra dự án, phiên và nội dung trong cùng giao dịch. Đổi cấu trúc cơ sở dữ liệu có thể khiến Turnweave phải dừng chuyển. |

## Phạm vi xác minh

- Đã kiểm tra 20 chiều chuyển văn bản giữa 5 agent bằng dữ liệu mẫu. Kiểm thử đi qua menu, tạo nội dung, mở tiến trình và kiểm tra dữ liệu ở đích. Giao diện agent và một số lệnh xuất được mô phỏng. Hook của Turnweave và SQLite chạy thật.
- Các lần chạy CLI thật dùng thư mục người dùng riêng. Bộ kiểm thử chuyển phiên này dùng nội dung mẫu và không gửi câu hỏi tính phí tới mô hình. Các phép thử trực tiếp khi phát hành được báo cáo riêng. `CONFIGURED` cho biết trạng thái cục bộ. `turnweave doctor --deep` gửi câu hỏi thật và có thể tốn hạn mức.
- Khi chưa xác nhận được việc chuyển, hãy xem `turnweave status` và `turnweave inspect` trước khi thử lại. Với OpenCode, việc ghi thành công cho biết nội dung đã nằm trong kho. Mô hình có trả lời hay không là một bước riêng.
- Claude Code quyết định hook nào được chạy. Xem [tùy chọn nạp plugin tạm thời](https://code.claude.com/docs/en/cli-reference) và [thiết lập hook](https://code.claude.com/docs/en/hooks). Nếu mở Claude bên ngoài Turnweave và thấy `node: not found`, xem [hướng dẫn sửa PATH](site/troubleshooting.md).

## Chạy lại kiểm thử trong mã nguồn

Sau khi cài các phụ thuộc phát triển bằng `npm ci`, dùng các lệnh sau. Kiểm thử đóng gói chỉ cài vào thư mục tạm.

```bash
npm run check
npm test
npm run test:package
npm run test:github-packages
```

Kiểm thử tích hợp Claude và Codex cần hai CLI cùng đường dẫn đến `codex-companion.mjs` của plugin chính thức. Cách chạy nằm trong [hướng dẫn phát triển](DEVELOPMENT.md).
