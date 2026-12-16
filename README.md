# Email Pool

Web app (Google Apps Script) lấy danh sách email từ Google Sheet và phát cho người đã đăng nhập. Mỗi người nhận tối đa `MAX_PER_USER` email (mặc định 1).

## Cách hoạt động

1. Người dùng nhập email của mình và nhận **mã 6 số** qua email.
2. Nhập đúng mã thì đăng nhập thành công (phiên kéo dài 6 tiếng).
3. Bấm **Lấy email** để được gán 1 email còn trống trong sheet `Pool`. Sheet ghi lại ai đã lấy email nào và lấy lúc nào.

> Vì sao đăng nhập bằng mã qua email chứ không dùng nút "Sign in with Google"?
> Với tài khoản Gmail cá nhân, khi web app chạy dưới quyền chủ sở hữu thì Apps Script **không đọc được** email Google của người truy cập (`Session.getActiveUser()` trả về chuỗi rỗng). Gửi mã về email là cách đơn giản và chắc chắn nhất để xác minh người dùng mà không phải chia sẻ Sheet cho họ.

## Cấu trúc sheet `Pool`

| Email | Status | AssignedTo | AssignedAt |
|---|---|---|---|
| a@example.com | available | | |
| b@example.com | assigned | user@gmail.com | 16/12/2026 21:00 |

- `Status`: `available` (hoặc để trống), `assigned`, `disabled`
- Muốn thu hồi email: xoá `AssignedTo` và `AssignedAt`, rồi đặt `Status` = `available`.
- **Không lưu mật khẩu trong Sheet.**

## Cài đặt (khoảng 5 phút)

1. Tạo một Google Sheet mới, chọn **Extensions → Apps Script**.
2. Copy 3 file trong thư mục `src/` vào editor:
   - `Code.gs`
   - `Index.html` (tạo bằng **+ → HTML**, đặt tên `Index`)
   - `appsscript.json` (bật **Project Settings → Show "appsscript.json"**)
3. Chọn hàm `setup` rồi bấm **Run**, sau đó cấp quyền (Sheets + gửi mail).
4. Dán danh sách email vào cột A của sheet `Pool`, bắt đầu từ dòng 2.
5. Vào **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy URL `/exec` rồi gửi cho mọi người.

Sau khi sửa code, vào **Deploy → Manage deployments → Edit → Version: New version** để cập nhật đúng URL cũ.

## Cấu hình (`CONFIG` trong `Code.gs`)

| Key | Mặc định | Ý nghĩa |
|---|---|---|
| `MAX_PER_USER` | `1` | Số email tối đa mỗi người được nhận |
| `ALLOWED_DOMAINS` | `[]` | Giới hạn domain đăng nhập, ví dụ `['fpt.edu.vn']` |
| `CODE_TTL_SEC` | `600` | Thời gian sống của mã đăng nhập |
| `SESSION_TTL_SEC` | `21600` | Thời gian sống của phiên (tối đa 6 tiếng) |

## Dùng clasp (tuỳ chọn)

```bash
npm i -g @google/clasp
clasp login
cp .clasp.json.example .clasp.json   # điền scriptId của project
clasp push
```

## Giới hạn

- Gmail cá nhân gửi được khoảng **100 email/ngày** qua `MailApp`, tức là khoảng 100 lần gửi mã mỗi ngày.
- `LockService` ngăn 2 người lấy trùng một email khi bấm cùng lúc.
