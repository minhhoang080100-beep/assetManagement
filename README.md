# Asset Management

Ứng dụng quản lý tài sản, sửa chữa, mua sắm, bảo dưỡng, kiểm kê và thanh lý thiết bị.

## Cấu trúc

- `backend`: Express, MongoDB/Mongoose, JWT auth.
- `frontend`: React, TypeScript, Vite.

## Chạy local

Backend:

```bash
cd backend
npm install
cp .env.example .env
npm run dev
```

Frontend:

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

## Biến môi trường backend

Tạo `backend/.env` từ `backend/.env.example` và cấu hình:

- `PORT`
- `MONGODB_URI`
- `JWT_SECRET`
- `CORS_ORIGIN`
- `SEED_USER_PASSWORD`
- `SEED_SYSTEM_ADMIN_PASSWORD` (khuyến nghị): mật khẩu riêng cho `ADMIN` hệ thống; nếu bỏ trống, seed tạm dùng `SEED_USER_PASSWORD`. Có thể đổi tên bằng `SEED_SYSTEM_ADMIN_USERNAME`.
- `HCTH_LEGACY_ADMIN_COMPAT` (mặc định `false`): chỉ bật tạm thời trong thời gian chuyển tài khoản nghiệp vụ cũ từ `ADMIN` sang `HCTH`.
- `DEPUTY_APPROVAL_LEGACY_COMPAT` (mặc định `false`): chỉ bật tạm thời nếu PTGĐ cũ chưa được cập nhật hồ sơ ủy quyền.

Trong cấu hình vận hành chính thức, giữ hai cờ tương thích ở `false`. Tạo vai trò
`HCTH` riêng cho nghiệp vụ và cấu hình `approvalDelegation` (số/văn bản ủy quyền,
thời hạn và phạm vi) cho từng tài khoản `DEPUTY_DIRECTOR` trước khi phê duyệt.
Tài khoản phòng Hành chính tổng hợp do seed tạo có vai trò `HCTH`, không phải `ADMIN`.
Quản trị hệ thống luôn là tài khoản riêng (mặc định `system_admin`) và được tạo trước khi chuyển `admin_hcth` sang `HCTH`, tránh làm mất ADMIN cuối cùng. Nên đặt `SEED_SYSTEM_ADMIN_PASSWORD` khác mật khẩu tài khoản phòng ban.

Các thao tác nhiều collection sử dụng transaction khi MongoDB chạy dưới Atlas,
replica set hoặc mongos. Chế độ MongoDB standalone ở localhost vẫn chạy được
nhờ khóa trạng thái/unique key, nhưng không có cam kết atomic xuyên collection;
không dùng topology standalone cho production.

### An toàn khi nạp hoặc xóa dữ liệu

Hai lệnh `npm run seed` và `npm run db:clear` có thể xóa dữ liệu hiện có. Các lệnh này chỉ chạy khi:

- tên database có nhãn dùng một lần như `local`, `dev`, `test`, `e2e`, `sandbox`, `seed` hoặc `temp`;
- `NODE_ENV` không phải `production`;
- `CONFIRM_DATABASE_RESET` khớp chính xác thao tác và tên database, ví dụ `SEED:asset-management-local` hoặc `CLEAR:asset-management-local`;
- nếu là máy chủ từ xa, còn phải đặt `ALLOW_REMOTE_DATABASE_RESET=REMOTE_DISPOSABLE_ONLY`.

Không đặt các biến xác nhận này trong cấu hình production. Script kiểm tra toàn bộ điều kiện trước khi kết nối MongoDB.

## Kiểm thử

Backend E2E an toàn, tự tạo database test riêng và xóa sau khi chạy:

```bash
cd backend
npm run test:e2e
```

Mặc định E2E chỉ suy ra database tạm trên MongoDB loopback. Test không bao giờ tự suy ra database từ `MONGODB_URI` từ xa. Nếu cần dùng một database test từ xa riêng biệt, phải đặt cả `TEST_MONGODB_URI` có tên chứa `test`/`e2e` và `ALLOW_REMOTE_E2E_DATABASE=REMOTE_E2E_DISPOSABLE_ONLY`.

Không chạy trực tiếp `test-suite.js`: đây là bộ kiểm tra cũ gửi yêu cầu ghi/xóa tới server đang mở. File này được khóa mặc định và chỉ giữ lại để tham khảo trong giai đoạn chuyển đổi sang E2E cách ly.

Kiểm tra độc lập các hàng rào bảo vệ database, không cần kết nối MongoDB:

```bash
cd backend
npm test
```

Frontend:

```bash
cd frontend
npm run lint
npm run build
```

## Audit dữ liệu hiện có trước migration

Công cụ `audit:data` chỉ đọc raw collection, tắt `autoCreate`/`autoIndex` và
không import model. Công cụ không backfill, không tạo index và không sửa/xóa dữ
liệu. Báo cáo kiểm tra tài khoản ADMIN/HCTH, ủy quyền PTGĐ, liên kết tài sản cũ,
hồ sơ thanh lý active, phiếu mua sắm bị từ chối, unique index và khả năng
transaction của topology MongoDB.

Trên Atlas/replica set có primary, dữ liệu giữa các collection được đọc tuần tự
trong cùng một snapshot transaction. Nếu topology không hỗ trợ snapshot nhất
quán (ví dụ MongoDB standalone), báo cáo sẽ trả blocker; chỉ nên dùng kết quả để
tham khảo sau khi đã dừng toàn bộ thao tác ghi, không dùng làm căn cứ chạy
migration tự động.

Khuyến nghị tạo user Atlas chỉ có quyền `read`, điền URI trong `.env` cục bộ
(không gửi hoặc commit URI), sau đó chạy:

```bash
cd backend
npm run audit:data -- --verbose
```

Các tùy chọn:

- `--json`: xuất JSON ra stdout;
- `--sample-limit=20`: thay đổi số mẫu tối đa trong mỗi kiểm tra (1–100);
- `--fail-on-blocker`: trả exit code 2 nếu có blocker, phù hợp cổng CI;
- `--verbose`: hiển thị cả các kiểm tra đạt.

Để tránh vô tình dùng database ứng dụng, mặc định phải đặt
`AUDIT_MONGODB_URI`. Nếu chủ động dùng `MONGODB_URI` hiện có, chỉ đặt
`ALLOW_APPLICATION_DATABASE_AUDIT=READ_ONLY_ONLY` trong đúng phiên terminal.
Báo cáo có thể chứa định danh bản ghi và dữ liệu nghiệp vụ như username, mã tài
sản, đơn vị, tiêu đề phiếu; không commit hoặc gửi công khai kết quả audit. Sau
khi có báo cáo và backup đã kiểm thử, mới xây/chạy migration ghi.
