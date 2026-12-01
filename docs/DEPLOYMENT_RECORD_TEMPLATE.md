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
- Backend build/start/health-check config:
- Frontend build/publish config:
- Chế độ lưu nhật ký (`mongodb` hoặc `spool`) và đường dẫn ổ bền vững nếu có:
- Thời gian bắt đầu/kết thúc:
- Người thực hiện:
- Người kiểm tra chéo:

## Bằng chứng trước migration

- [ ] Đính kèm kết quả HCTH đối chiếu hai hồ sơ giữ nguyên và bằng chứng kiểm tra liên kết sau xử lý.
- [ ] Ghi kết quả kiểm thử yêu cầu số và tệp hợp đồng tại đúng 20.000.000 đồng.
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
- [ ] Nếu dùng persistent disk, đã đối chiếu đường dẫn và dung lượng thực tế.
- [ ] GridFS hoặc persistent disk đã xác minh sau restart.
- [ ] Đã xác minh sự kiện trong `auditoutboxes` được đồng bộ sang `auditlogs`. Nếu dùng `spool`, đã kiểm tra ổ bền vững, thư mục riêng và quyền truy cập.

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
