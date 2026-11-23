# Biên bản rehearsal/triển khai

> Không ghi URI, mật khẩu, JWT secret, token hoặc nội dung manifest tài khoản vào biên bản này.

## Nhận diện bản phát hành

- Môi trường: rehearsal / production
- Commit/tag:
- Node.js/npm quan sát ở build và runtime:
- Backend service/project ID:
- Frontend project ID:
- Backend URL:
- Frontend URL:
- Backend service/project ID:
- Frontend service/project ID:
- Node/npm quan sát trên build/runtime:
- Backend build/start/health-check config:
- Frontend build/publish config:
- Persistent disk mount (không ghi secret):
- Thời gian bắt đầu/kết thúc:
- Người thực hiện:
- Người kiểm tra chéo:

## Bằng chứng trước migration

- [ ] Quyết định hai hồ sơ orphan đã được ghi nhận.
- [ ] Quy tắc đúng 20.000.000 đồng đã được HCTH/TGĐ xác nhận.
- [ ] Mã backup rehearsal đã khôi phục thử:
- [ ] Mã backup cuối trong maintenance window:
- [ ] Cluster/project khôi phục cô lập đã được xác minh.
- [ ] Database đích đúng `asset-management`; target fingerprint đã đối chiếu hai người.
- [ ] Source fingerprint tài khoản đã đối chiếu hai người.
- [ ] Audit dry-run: blocker / warning / passed:
- [ ] Index dry-run: duplicate=0; collection/index cần tạo:

## Migration và cấu hình

- [ ] Writer/ingress đã đóng băng; không còn request ghi/index DDL.
- [ ] Migration tài khoản hoàn tất; journal/mã lần chạy:
- [ ] Migration outbox/index hoàn tất; journal/mã lần chạy:
- [ ] Manifest tạo ngoài repository, ACL đã kiểm tra; người giữ:
- [ ] `JWT_SECRET` đã xoay; không ghi giá trị vào biên bản.
- [ ] Runtime không còn URI/marker migration hoặc biến seed.
- [ ] Backend chạy một instance; health check dùng `/health/ready`.
- [ ] Mount path persistent disk thực tế và dung lượng đã đối chiếu:
- [ ] GridFS hoặc persistent disk đã xác minh sau restart.
- [ ] Audit spool nằm trên ổ bền vững, tách khỏi kho upload và có ACL phù hợp.

## Xác minh trước khi mở hệ thống

- [ ] `/health/live` và `/health/ready` trả HTTP 200.
- [ ] `system_admin` và `admin_hcth` đăng nhập/đúng role.
- [ ] Người dùng thử đổi mật khẩu và phiên cũ bị thu hồi.
- [ ] Upload, restart và đọc lại file thành công.
- [ ] Smoke test một workflow và audit log thành công.
- [ ] Audit cuối: 0 blocker; warning đã có quyết định.
- [ ] UAT đã ký; ingress được phép mở.

## Rollback và theo dõi

- Commit/tag forward-fix tương thích:
- Mã backup đồng bộ database/file/spool để rollback:
- Người có quyền ra lệnh rollback:
- Kết quả theo dõi hai giờ đầu:
- Sự cố/quyết định forward-fix hoặc rollback:

## Ký xác nhận

- HCTH:
- TGĐ/PTGĐ:
- Kỹ thuật:
- Người chịu trách nhiệm phát hành:
