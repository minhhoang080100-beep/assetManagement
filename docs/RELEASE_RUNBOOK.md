# Runbook phát hành phần mềm quản lý tài sản

## Mục tiêu và mốc thời gian

Bản phát hành phải sẵn sàng đưa vào sử dụng trước ngày 30/11/2026. Không triển khai production nếu còn bất kỳ điều kiện no-go nào dưới đây.

Mỗi lần rehearsal/triển khai phải lập một bản sao
`docs/DEPLOYMENT_RECORD_TEMPLATE.md`, điền bằng chứng và ký xác nhận; không
ghi URI, mật khẩu, JWT secret hoặc nội dung manifest tài khoản vào biên bản.

| Ngày | Công việc chính | Điều kiện hoàn tất |
| --- | --- | --- |
| 23-24/11 | Vá bảo mật, mật khẩu/phiên, kiểm kê, cấu hình production và migration | Unit test, lint và build đạt |
| 25/11 | Tạo backup, khôi phục vào Atlas cluster/project cô lập và diễn tập migration | Bản khôi phục đọc được; migration rehearsal và audit đạt |
| 26-27/11 | UAT đủ vai trò và toàn bộ quy trình | Checklist UAT được ký xác nhận |
| 28/11 | Đóng mã phát hành | Audit dữ liệu còn 0 blocker; tạo tag release candidate |
| 29/11 | Backup cuối, maintenance window, migration và triển khai | Smoke test production đạt |
| 30/11 | Dự phòng và rollback nếu cần | Hệ thống ổn định hoặc đã rollback an toàn |

## Điều kiện no-go

- Còn tài khoản dùng chung mật khẩu hoặc chưa bắt buộc đổi mật khẩu tạm.
- Không có ADMIN hệ thống riêng và HCTH hoạt động.
- Hai hồ sơ sửa chữa/bảo dưỡng đang chờ HCTH đối chiếu, hoặc audit vẫn báo lỗi liên kết sau khi đã xử lý.
- Còn thiếu unique index bắt buộc hoặc audit dữ liệu còn blocker.
- Collection `auditoutboxes` chưa được tạo, còn event chờ drain hoặc audit spool chưa sạch.
- Backend production không chạy đúng một instance trong khi rate limiter còn dùng bộ nhớ process.
- Chưa chạy E2E trên database dùng một lần và chưa UAT đủ vai trò.
- Chứng từ tải lên vẫn nằm trên filesystem tạm của Render.
- Chưa có backup đã thử khôi phục và phương án rollback.

## Cấu hình production bắt buộc

Backend phải có:

```text
NODE_ENV=production
MONGODB_URI=<runtime user chỉ readWrite trên asset-management>
JWT_SECRET=<chuỗi ngẫu nhiên mới tối thiểu 32 ký tự>
CORS_ORIGIN=<origin frontend chính xác>
TRUST_PROXY=1
MONGOOSE_AUTO_INDEX=false
MONGOOSE_AUTO_CREATE=false
HCTH_LEGACY_ADMIN_COMPAT=false
DEPUTY_APPROVAL_LEGACY_COMPAT=false
BACKEND_INSTANCE_COUNT=1
UPLOAD_STORAGE=gridfs
AUDIT_STORAGE=mongodb
```

Backend và frontend đều khai báo `engines` Node.js `24.x`, npm `11.x`.
Nền tảng build/runtime phải dùng cùng major; bằng chứng release hiện tại
dùng Node.js 24.11.1 và npm 11.6.2.

Thiết lập triển khai trung lập nền tảng:

- Backend: working directory `backend`; cài bằng `npm ci --omit=dev`; start
  bằng `npm start`; health check `/health/ready`; đúng một instance.
- Frontend: working directory `frontend`; cài bằng `npm ci`; build bằng
  `npm run build`; artifact trong repository là `frontend/dist` (publish directory
  là `dist` nếu nền tảng đã đặt working/root directory là `frontend`);
  đặt `VITE_API_URL` trong môi trường **build** và giữ SPA rewrite về `index.html`.
- Ghi service/project ID, lệnh build/start, runtime và chế độ lưu nhật ký
  thực tế vào biên bản. Nếu có ổ bền vững, ghi thêm đường dẫn mount.

Trên Render Free, dùng `UPLOAD_STORAGE=gridfs` và `AUDIT_STORAGE=mongodb` như
trong `render.yaml`. File đính kèm, nhật ký và các sự kiện chờ đồng bộ đều
nằm trong Atlas. Nếu chuyển từ một backend đang dùng `spool`, đóng băng
các thao tác ghi, chờ backend cũ đồng bộ hết sự kiện trên ổ và xác nhận
`/health/ready` báo `audit: ready` trước khi dừng nó. Sau 15 phút vắng truy cập, Render có thể đưa dịch vụ vào
trạng thái ngủ. Lần truy cập kế tiếp có thể mất khoảng một phút để khởi động.
[Giới hạn của Render Free](https://render.com/docs/free)

Bản ứng viên dùng `RELEASE_MAINTENANCE_MODE=true`. Chỉ `GET` và `HEAD` tới
`/health/live` và `/health/ready` được mở. `/health/ready` vẫn kiểm tra
MongoDB và nhật ký thực tế, đồng thời trả `maintenance: true`. Frontend hiển thị
thông báo bảo trì trước khi hỏi mật khẩu. Trình duyệt từ origin được phép nhận
phản hồi CORS cho `OPTIONS`; đăng nhập, xem chứng từ và nghiệp vụ đều nhận HTTP 503. Giữ cờ này trong
lần triển khai đầu. Có thể trỏ frontend tới backend ứng viên ở bước này và
kiểm tra thông báo bảo trì trên trang người dùng. Khi đã xác nhận tài khoản, phân quyền và điều kiện mở
truy cập, đổi giá trị thành `false` trong nguồn cấu hình thực tế (Blueprint
hoặc Environment của dịch vụ), rồi triển khai lại. Xác nhận
`/health/ready` trả 200 và đăng nhập đúng vai trò trước khi thông báo mở sử dụng.

Để quản trị viên kiểm thử ngay trên trang chính thức trong thời gian bảo trì,
đặt đồng thời `RELEASE_MAINTENANCE_MODE=true` và `RELEASE_ADMIN_PILOT=true`.
Trang sẽ hiện biểu mẫu đăng nhập. Chỉ tài khoản đang hoạt động `system_admin`
với vai trò `ADMIN` được đăng nhập, đổi mật khẩu tạm và sử dụng các chức năng
thuộc quyền của mình. Các thao tác lưu sẽ ghi vào cơ sở dữ liệu mà dịch vụ đang dùng.
Sau khi triển khai, kiểm tra `/health/ready` trả `adminPilot: true`, rồi mở
trang Vercel để kiểm tra biểu mẫu. Để trở lại bảo trì toàn bộ, đặt
`RELEASE_ADMIN_PILOT=false`, giữ `RELEASE_MAINTENANCE_MODE=true` và triển khai lại.
Khi mở cho mọi người dùng, đặt cả hai cờ thành `false` trong cùng lần triển khai.

Nếu dùng ổ bền vững cho cả chứng từ và nhật ký, đặt các biến sau.

```text
UPLOAD_STORAGE=disk
UPLOAD_DIR=/var/data/uploads
AUDIT_STORAGE=spool
AUDIT_SPOOL_DIR=/var/data/audit-spool
```

Không lưu `SEED_USER_PASSWORD`, `SEED_SYSTEM_ADMIN_PASSWORD`, `AUDIT_MONGODB_URI`, `MIGRATION_MONGODB_URI` hoặc các marker xác nhận trong runtime production.

`MONGODB_URI` production phải trỏ chính xác database `asset-management`, không
được là loopback và phải dùng `mongodb+srv` hoặc TLS xác thực đầy đủ. Backend từ
chối `tls=false`, `ssl=false`, `tlsInsecure=true`, chứng thư không hợp lệ hoặc
bỏ qua kiểm tra hostname.

Việc seed mật khẩu dùng chung chỉ được phép trên database dev/test dùng một lần với marker
`ALLOW_SHARED_DEVELOPMENT_PASSWORDS=LOCAL_SEED_ONLY`; script từ chối chạy trong production.

Frontend production phải có `VITE_API_URL` là URL HTTPS của backend. Build production phải dừng nếu biến này bị thiếu.

Khi dùng `AUDIT_STORAGE=spool`, `AUDIT_SPOOL_DIR` phải nằm trên ổ bền vững, chỉ user chạy backend được
đọc/ghi và không nằm trong thư mục phục vụ file. Production từ chối
đường dẫn tương đối; nếu dùng `UPLOAD_STORAGE=disk`, `UPLOAD_DIR` và
`AUDIT_SPOOL_DIR` phải là hai thư mục tuyệt đối tách biệt, không lồng
nhau. Mỗi thao tác ghi nghiệp vụ lưu sự kiện vào `auditoutboxes` trong cùng
giao dịch MongoDB. Ở chế độ `mongodb`, backend giữ sự kiện ở đó đến khi Atlas
xác nhận đã ghi `auditlogs`. Ở chế độ `spool`, sự kiện được ghi bền vững
xuống ổ trước khi chuyển sang `auditlogs`. Render health check dùng `/health/ready`.
Readiness và middleware ghi trả 503 nếu MongoDB mất kết nối, outbox còn chờ hoặc
audit spool chưa replay; liveness nội bộ dùng `/health/live`.

Rate limiter hiện dùng bộ nhớ của process, vì vậy bản phát hành này bắt buộc đúng
một backend instance (`BACKEND_INSTANCE_COUNT=1`). Không scale ngang trước khi
thay bằng rate-limit store dùng chung và có kiểm thử tương ứng.

## Backup và diễn tập khôi phục

1. Dừng hoặc đóng băng thao tác ghi trong maintenance window.
2. Tạo Atlas snapshot/on-demand backup hoặc export đầy đủ database `asset-management`.
3. Ghi mã snapshot vào biên bản triển khai.
4. Khôi phục sang **Atlas cluster/project cô lập**, dùng network access và database user riêng. Database bên trong bản khôi phục vẫn phải có đúng tên `asset-management` để các công cụ migration giữ được hàng rào exact-database; tuyệt đối không dùng cluster/URI production.
5. Chạy audit chỉ đọc trên bản khôi phục và mở thử các collection chính.
6. Nếu dùng `UPLOAD_STORAGE=gridfs`, xác nhận `attachments.files`, `attachments.chunks` và sổ nguồn gốc `attachmentuploads` có trong backup.
7. Nếu dùng disk, sao lưu riêng toàn bộ `UPLOAD_DIR` và thử mở ngẫu nhiên ít nhất một PDF, một ảnh.
8. Kiểm tra bản sao lưu có cả `auditlogs` và `auditoutboxes`. Với chế độ
   `spool`, sao lưu thêm `AUDIT_SPOOL_DIR`. Trước khi đưa vào sử dụng,
   xác nhận đã đồng bộ hết sự kiện chờ và `/health/ready` báo `audit: ready`.

Không chạy migration production nếu chưa hoàn tất bước khôi phục thử.

### Diễn tập migration trên bản khôi phục

1. Chỉ đặt `AUDIT_MONGODB_URI` và `MIGRATION_MONGODB_URI` bằng URI của cluster khôi phục cô lập; kiểm tra hostname/project trước khi chạy.
2. Chạy audit và dry-run của cả migration tài khoản lẫn migration index.
3. Dùng mã backup rehearsal riêng, actor riêng và đúng các marker xác nhận để chạy `--apply` trên bản khôi phục (database vẫn tên `asset-management`).
4. Với migration tài khoản, ghi manifest rehearsal vào thư mục bí mật tạm ngoài repository; dùng nó đăng nhập thử `system_admin` và `admin_hcth`, rồi hủy an toàn manifest này. Không phân phối mật khẩu rehearsal cho người dùng.
5. Chạy audit lại, kiểm tra tám unique index cùng collection outbox, đăng nhập/đổi mật khẩu và một luồng nghiệp vụ có tệp đính kèm.
6. Ghi kết quả vào biên bản rồi xóa cluster/project khôi phục theo quy trình của đơn vị.

Không đổi tên bản khôi phục thành `restore-test` trong cùng cluster production để
lách hàng rào migration. Việc cách ly phải nằm ở cấp cluster/project và tài
khoản kết nối, còn exact database name vẫn là `asset-management`.

## Xử lý tài khoản và phiên đăng nhập

Công cụ migration tài khoản không được chạy trước khi backup đã khôi phục thử. Dry-run chỉ đọc, không sinh mật khẩu và không ghi file:

```bash
cd backend
npm run migrate:release-accounts -- --dry-run
```

Dry-run dùng `AUDIT_MONGODB_URI`. Chạy thêm `--json`, lưu nội bộ
`targetFingerprint` và `sourceFingerprint`, rồi để hai người đối chiếu hostname Atlas,
project và số lượng tài khoản. Kết quả phải đúng số tài khoản dự kiến và không có
username trùng sau chuẩn hóa. Trong maintenance window, tạo trước một thư mục bí
mật **nằm ngoài repository**, được mã hóa/giới hạn ACL chỉ cho người phụ trách.
Sau đó đặt các biến chỉ trong phiên terminal hiện tại:

```text
MIGRATION_MONGODB_URI=<URI có quyền ghi trên asset-management; không lưu file>
RELEASE_BACKUP_REFERENCE=<mã backup đã restore-test>
RELEASE_MIGRATION_ACTOR=<người thực hiện>
RELEASE_EXPECTED_TARGET_FINGERPRINT=<targetFingerprint từ dry-run đã duyệt>
RELEASE_EXPECTED_SOURCE_FINGERPRINT=<sourceFingerprint từ dry-run đã duyệt>
RELEASE_ACCOUNT_MANIFEST_PATH=<đường dẫn tuyệt đối .json ngoài repository>
CONFIRM_RELEASE_ACCOUNT_MIGRATION=APPLY_ACCOUNTS:asset-management:2026-11-23-account-rotation-v1
```

Chạy đúng một lần:

```bash
npm run migrate:release-accounts -- --apply
```

Công cụ ghi manifest bằng chế độ exclusive (`wx`), yêu cầu file chưa tồn tại, đặt mode `0600`, fsync và kiểm tra lại **trước bất kỳ ghi database nào**. Trên Windows, mode POSIX không thay thế ACL; phải xác minh thư mục chỉ người phụ trách đọc được. Migration sau đó dùng một transaction để:

1. Tạo/chuẩn hóa `system_admin` riêng với role `ADMIN`.
2. Chuyển/chuẩn hóa `admin_hcth` sang role `HCTH`.
3. Sinh mật khẩu tạm ngẫu nhiên, duy nhất và bcrypt riêng cho từng tài khoản.
4. Tăng `passwordVersion`, thu hồi token cũ và đặt `mustChangePassword=true`.
5. Ghi journal idempotent trong `release_migrations`; không bao giờ ghi mật khẩu/hash vào log hay journal.

Không gửi cả manifest qua email/chat, không tải lên kho chia sẻ và không commit. Chỉ trích **một dòng** cho đúng chủ tài khoản qua kênh riêng. Sau khi áp dụng:

1. Đăng nhập thử `system_admin`, xác nhận mở được trang quản lý tài khoản.
2. Xác nhận `admin_hcth` chỉ có quyền nghiệp vụ HCTH.
3. Yêu cầu từng người đổi mật khẩu và đăng nhập lại; audit sẽ còn blocker cho đến khi tất cả tài khoản hoạt động hoàn tất bước này.
4. Xoay `JWT_SECRET` một lần sau đợt reset để thu hồi toàn bộ phiên cũ.
5. Chạy `npm run audit:data -- --verbose --fail-on-blocker` và chỉ go-live khi còn 0 blocker.
6. Xóa manifest bằng quy trình hủy file bí mật được đơn vị phê duyệt; ghi nhận người/thời điểm hủy.
7. Xóa biến seed/migration khỏi Render/terminal và không chạy lại `add-users.js` trên production.

Nếu lệnh báo manifest đã tạo nhưng không xác nhận commit, **không phân phối mật khẩu và không chạy lại ngay**. Trước tiên kiểm tra journal `2026-11-23-account-rotation-v1` và audit trạng thái tài khoản.

## Đối chiếu hồ sơ và quy tắc mua sắm đã chốt ngày 23/11/2026

Hai hồ sơ hiện không có tài sản phù hợp để liên kết:

- Phiếu sửa chữa `SC-26-001`, mã cũ `CL.KT-MT.25-001`, trạng thái `Đã tiếp nhận`.
- Kế hoạch bảo dưỡng có dòng mã cũ `VP.HCTH-MT.25-001`, trạng thái `Chờ duyệt`.

Theo quyết định ngày 23/11, giữ nguyên cả hai hồ sơ và trạng thái hiện tại.
HCTH ghi mã tài sản thực tế, đơn vị và căn cứ hồ sơ giấy vào
[phiếu đối chiếu](DOI_CHIEU_TAI_SAN_HCTH.md). Khi có kết quả xác định được
tài sản, kỹ thuật kiểm tra mã/ID với danh mục, diễn tập liên kết trên bản khôi
phục, kiểm tra lịch sử và trạng thái giữ tài sản của từng quy trình. Nếu còn
thiếu căn cứ, tiếp tục giữ hồ sơ chờ HCTH.

PTGĐ phải có số văn bản, ngày hiệu lực, ngày hết hạn và phạm vi ủy quyền được xác nhận. Nếu chưa có, để ủy quyền không hoạt động và dùng tài khoản TGĐ để phê duyệt.

Người phụ trách dự án xác nhận ngày 23/11 rằng gói mua sắm **từ 20.000.000
đồng trở lên bắt buộc có số và tệp hợp đồng**. Dưới ngưỡng này cần tối thiểu
ba báo giá của ba nhà cung cấp. Nếu dự toán ban đầu dưới ngưỡng nhưng tổng báo
giá của nhà cung cấp được chọn cho phiếu đạt 20 triệu đồng, phải trình hợp đồng.
HCTH ghi nhận lựa chọn nhà cung cấp sau khi
lãnh đạo duyệt kế hoạch hoặc đề nghị đột xuất. Với hợp đồng từ ngưỡng trên,
TGĐ duyệt hợp đồng trước khi HCTH bắt đầu mua sắm. Phiếu đề nghị lưu 5 năm,
hợp đồng lưu 10 năm. Với phiếu cũ đang xử lý, dùng chứng từ thực tế để bổ sung
và ghi nhận thời điểm xác nhận hiện tại. UAT kiểm tra riêng số tiền đúng ngưỡng.

Với thông báo năm lập mới, hạn ban hành là hết ngày 14/01, hạn nhận đề nghị là
hết ngày 29/01 và hạn trình kế hoạch là hết ngày cuối tháng 2, theo giờ Việt Nam.
Hệ thống tiếp tục sử dụng các mốc đã ghi trên thông báo đã ban hành hoặc văn bản
gia hạn chính thức của kỳ đó.

## Migration unique index

### Preflight tổng hợp chỉ đọc

Trước rehearsal và trước maintenance window production, chỉ đặt
`AUDIT_MONGODB_URI` bằng user Atlas có quyền `read`, sau đó chạy:

```bash
cd backend
npm run preflight:release
```

Công cụ chạy tuần tự audit dữ liệu, dry-run tài khoản và dry-run
collection/index; nó bắt buộc cả ba kết quả cùng `targetFingerprint`, không
fallback sang URI ghi và không in URI/mẫu bản ghi nghiệp vụ. Exit code `0` nghĩa là
ba nhóm gate đều đạt; `2` nghĩa là NO-GO còn blocker; `1` nghĩa là công cụ
hoặc kết nối lỗi. Dùng `--json` khi cần lưu kết quả nội bộ.

Vì ba thành phần là ba lần đọc tuần tự, kết quả cuối chỉ có giá trị
go-live khi ingress/backend writer và index DDL đã đóng băng. Lưu
`targetFingerprint` và `sourceFingerprint` từ kết quả đã duyệt cho bước apply;
không lưu URI hoặc credentials.

Dry-run bằng user chỉ đọc:

```bash
cd backend
npm run migrate:release-indexes -- --dry-run
```

Kết quả phải báo `duplicates=0` cho cả tám index (tên đăng nhập, mã tài sản, mã phiếu sửa chữa,
`counters.key`, năm thông báo, tài sản đang thanh lý, nguồn nhập kho và `auditlogs.eventId`) và báo collection
`auditoutboxes` đang có hoặc sẽ được tạo. Sau khi có backup, dùng
URI migration có quyền phù hợp trong đúng phiên terminal:

```text
MIGRATION_MONGODB_URI=<không lưu trong file>
RELEASE_BACKUP_REFERENCE=<mã snapshot/backup đã restore-test>
CONFIRM_RELEASE_MIGRATION=APPLY_INDEXES:asset-management:2026-11-23-required-unique-indexes-v1
RELEASE_MIGRATION_ACTOR=<người thực hiện>
RELEASE_EXPECTED_TARGET_FINGERPRINT=<targetFingerprint từ dry-run đã duyệt>
```

Sau đó chạy:

```bash
npm run migrate:release-indexes -- --apply
npm run audit:data -- --verbose --fail-on-blocker
```

Migration tạo trước các collection `auditoutboxes`, `inventorycampaigns`, `disposalobservations` và `assetlocations`, bổ sung các index còn thiếu trong tám index bắt buộc,
kiểm tra duplicate lại trước từng index và ghi journal có `_id` cố định vào
`release_migrations`; lệnh apply đồng
thời thứ hai bị từ chối. Không dùng `syncIndexes` vì lệnh đó có thể xóa index
ngoài schema. Metadata collection/index được đọc ngoài snapshot transaction;
audit cuối chỉ có giá trị khi ingress/backend writer và mọi index DDL đã đóng băng.

Nếu migration bị ngắt ở trạng thái `applying`/`failed`, hoặc lần chạy cũ ghi
`completed` nhưng dry-run mới phát hiện index/collection còn thiếu, dùng quy trình sau.

1. Giữ writer/ingress đóng băng và dùng kiểm tra hai người để xác nhận process
   migration cũ đã kết thúc hoàn toàn.
2. Chạy lại `npm run migrate:release-indexes -- --dry-run --json`; xác nhận
   duplicate vẫn bằng 0, đúng target fingerprint và ghi lại `journal.attemptId`.
3. Trong đúng phiên terminal migration, đặt thêm:

   ```text
   RELEASE_EXPECTED_INDEX_ATTEMPT_ID=<journal.attemptId từ dry-run mới nhất>
   CONFIRM_RELEASE_INDEX_RESUME=RESUME_INDEXES:asset-management:2026-11-23-required-unique-indexes-v1
   ```

4. Chạy `npm run migrate:release-indexes -- --resume`, rồi chạy lại dry-run và
   audit. Resume dùng CAS trên `attemptId`, chỉ tạo các index còn thiếu và đổi
   `attemptId` cho mỗi lần thử; nếu lại lỗi, phải đọc attempt mới trước lần resume
   tiếp theo. Không chạy `--resume` khi còn bất kỳ process migration nào hoạt động.

## E2E cách ly

Tạo URI trỏ tới một database disposable đã được cho phép trên máy chủ test,
tuyệt đối không trỏ tới `asset-management`. Script chỉ dùng URI này để
xác nhận máy chủ, sau đó tự sinh một database riêng `codex_e2e_*` cho mỗi lần
chạy để các tiến trình song song không thể xóa outbox/dữ liệu của nhau:

Các luồng ghi cần transaction. Với replica set thử nghiệm cục bộ, đặt
`replicaSet=<tên replica set>` trong URI để driver nhận diện primary.
E2E mở cổng HTTP trên loopback và tạo thư mục audit spool riêng cho mỗi lần chạy.

```text
TEST_MONGODB_URI=<URI database disposable có nhãn test/e2e trên máy chủ đã duyệt>
ALLOW_REMOTE_E2E_DATABASE=REMOTE_E2E_DISPOSABLE_ONLY
```

Chạy:

```bash
cd backend
npm run test:e2e
```

Script tự kiểm tra máy chủ/nhãn disposable, tạo collection outbox trước khi
mở server, chờ `/health/ready`, tạo dữ liệu tạm và chỉ xóa đúng database
`codex_e2e_*` của invocation hiện tại khi kết thúc.

## Trình tự triển khai production

1. Xác nhận tag/commit phát hành và lưu lại cấu hình hiện hành để rollback.
2. Bật maintenance ở ingress và **scale backend cũ về 0/khóa toàn bộ writer**; xác nhận không còn request ghi hay index DDL đang chạy.
3. Trong cùng cửa sổ đóng băng, sao lưu database, kho file và thư mục nhật ký nếu đang dùng chế độ `spool`. Ghi mã backup.
4. Kiểm tra hai người đối với hostname/project/database và `targetFingerprint` trong cả URI audit/migration; phải đúng production `asset-management` và khớp dry-run đã duyệt.
5. Chạy migration tài khoản bằng manifest bí mật ngoài repository, đúng `sourceFingerprint`. Chạy tiếp migration collection audit outbox và tám unique index rồi xác nhận journal.
6. Cấu hình runtime user chỉ `readWrite` trên `asset-management`, kho file, `AUDIT_STORAGE`, `NODE_ENV`, CORS, health check và **JWT_SECRET mới**. Xóa URI/marker migration khỏi runtime.
7. Deploy backend ứng viên và frontend ứng viên nhưng vẫn giữ ingress maintenance/chỉ cho nhóm triển khai truy cập; chờ `/health/ready` HTTP 200.
8. Dùng bản ứng viên để đăng nhập `system_admin`, xác nhận `admin_hcth` là HCTH. Trong maintenance, allowlist lần lượt từng chủ tài khoản đã xác minh để nhận riêng mật khẩu tạm và đổi mật khẩu; gỡ khỏi allowlist ngay khi hoàn tất. Khóa tài khoản chưa có chủ sở hữu/chưa sẵn sàng và đóng lại allowlist người dùng trước audit cuối.
9. Chạy smoke test và UAT chốt: đổi mật khẩu, phân quyền, danh mục tài sản, upload/đọc lại sau restart, một workflow và audit log.
10. Khi writer vẫn đóng băng, chạy audit chỉ đọc cuối; không tiếp tục nếu còn bất kỳ blocker nào.
11. Lưu biên bản, thu hồi user migration, rồi mới mở ingress cho người dùng.
12. Theo dõi log, `/health/ready`, các sự kiện nhật ký chờ đồng bộ và lỗi đăng nhập trong ít nhất hai giờ đầu.

## Rollback

Rollback ngay khi có mất dữ liệu, lỗi đăng nhập hàng loạt, file đính kèm không đọc được hoặc workflow sai trạng thái.

1. Đóng ingress/scale writer về 0 và giữ hệ thống trong maintenance.
2. Ưu tiên **forward-fix** trên bản ứng viên vì mã cũ không hiểu role `HCTH`, `passwordVersion` và luồng bắt đổi mật khẩu.
3. Chỉ redeploy một tag đã được xác nhận tương thích với schema tài khoản sau migration; tuyệt đối không tự động quay về `origin/main`/bản cũ không hỗ trợ HCTH.
4. Nếu phải quay về thời điểm trước migration tài khoản, khôi phục đồng bộ Atlas snapshot và kho file cùng mốc. Nếu dùng `spool`, khôi phục cả thư mục nhật ký cùng mốc. Giữ sự kiện spool lệch mốc ở vùng cách ly đến khi đối chiếu xong.
5. Snapshot cũ làm quay lại mật khẩu dùng chung, vì vậy hệ thống **phải tiếp tục đóng**; chạy lại rotation tài khoản, xoay JWT và triển khai mã hỗ trợ HCTH trước khi mở.
6. Không tự động drop unique index; chỉ thay đổi index theo biên bản được duyệt sau khi kiểm tra tương thích.
7. Chạy audit chỉ đọc, smoke test và UAT tối thiểu trước khi mở lại; lập biên bản nguyên nhân, dữ liệu ảnh hưởng và quyết định tiếp theo.
