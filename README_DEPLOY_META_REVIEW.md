# Hướng Dẫn Đưa HEALER Social Studio Lên HTTPS & Nộp Meta App Review

## 1. Đưa web lên mạng có HTTPS (Bắt buộc với Meta)
Bạn có thể chạy thư mục `HEALER Social Web` bằng 1 trong 2 cách (không cần cài thêm thư viện npm nào):
- **Cách 1 (Nhanh nhất — Render.com / Railway.app miễn phí/rẻ):**
  1. Đẩy thư mục `HEALER Social Web` lên GitHub repo riêng.
  2. Tạo Web Service trên Render/Railway (`Start Command: node server.js`), gắn **Domain công ty của bạn** (có SSL HTTPS tự động).
  3. Khai báo các biến môi trường (Environment Variables) theo `.env.example`:
     - `BASE_URL=https://tenmiencuaban.com`
     - `FB_APP_ID=...` (lấy trong App Dashboard)
     - `FB_APP_SECRET=...` (lấy trong App Dashboard → Settings → Basic)
     - `COMPANY_NAME=Tên Công Ty Trên GPKD`
     - `CONTACT_EMAIL=support@tenmiencuaban.com`
- **Cách 2 (VPS Windows/Linux có Nginx/Cloudflare Tunnel):**
  1. Copy `.env.example` thành `.env`, điền đủ thông tin.
  2. Chạy `node server.js` (cổng `3080`) và trỏ HTTPS domain công ty vào `http://127.0.0.1:3080`.

## 2. Các URL bắt buộc dán vào Meta App Dashboard (`developers.facebook.com`)
Vào **App Settings → Basic**:
- **App Domains:** `tenmiencuaban.com`
- **Privacy Policy URL:** `https://tenmiencuaban.com/privacy`
- **Terms of Service URL:** `https://tenmiencuaban.com/terms`
- **User Data Deletion:** Chọn *Data Deletion Callback URL* → `https://tenmiencuaban.com/api/fb/data-deletion-callback` (hoặc *Data Deletion Instructions URL* → `https://tenmiencuaban.com/data-deletion`).

Vào **Facebook Login for Business / Facebook Login → Settings**:
- **Valid OAuth Redirect URIs:** `https://tenmiencuaban.com/auth/facebook/callback`

## 3. Bộ quyền nộp App Review (Advanced Access)
1. `pages_show_list` — Hiển thị danh sách Fanpage người dùng quản lý để chọn.
2. `pages_read_engagement` — Đọc danh sách bài đã đăng và chỉ số Like/Comment/Share trên Dashboard.
3. `pages_manage_posts` — Cho phép người dùng soạn và đăng bài viết/ảnh trực tiếp lên Fanpage đã chọn.

## 4. Kịch bản quay Video Screencast nộp Meta (2 phút, dễ duyệt)
1. Mở `https://tenmiencuaban.com`, bấm **Open Dashboard**.
2. Bấm **Continue with Facebook**, chọn 1 Fanpage test của doanh nghiệp, đồng ý cấp quyền.
3. Chỉ vào ô chọn Page (chứng minh `pages_show_list`).
4. Gõ 1 bài đăng sạch (VD giới thiệu sản phẩm áo dài chính hãng) → bấm **Publish Now to Facebook Page** (chứng minh `pages_manage_posts`).
5. Bấm **Open Post on Facebook ↗** cho thấy bài đã hiện thật trên Fanpage, sau đó quay lại Dashboard bấm **Refresh** để hiện bài vừa đăng cùng lượt Like/Comment/Share (chứng minh `pages_read_engagement`).
