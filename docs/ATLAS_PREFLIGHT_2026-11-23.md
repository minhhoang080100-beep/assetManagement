# Atlas preflight chỉ đọc — 23/11/2026

## Phạm vi và bằng chứng

- Database: `asset-management`.
- Chế độ: `READ_ONLY_DRY_RUN`, dùng tài khoản Atlas chỉ có quyền `read`.
- Lần xác minh cuối: ngày 23/11/2026 (giờ Việt Nam), sau vòng hardening release.
- Topology: `ReplicaSetWithPrimary`; hỗ trợ transaction; snapshot nhiều collection nhất quán.
- Không có bản ghi, index hay cấu hình Atlas nào được sửa trong đợt kiểm tra này.

## Kết quả hiện tại

- Lần chạy lại sau khi cập nhật kiểm tra tài khoản, index và hợp đồng ghi nhận 8 nhóm blocker, 3 nhóm cảnh báo, 36 nhóm kiểm tra đạt.
- Kiểm tra các phiếu mua sắm từ bước đã lập kế hoạch đến đã nhập kho theo quy tắc từ 20 triệu đồng ghi nhận 0 phiếu còn hiệu lực thiếu số hoặc đường dẫn tệp hợp đồng.
- 43 tài khoản đang hoạt động dùng chung một password hash.
- Cả 43 tài khoản thiếu `passwordVersion` và chưa có trạng thái hoàn tất đổi mật khẩu.
- Chưa có tài khoản role `HCTH`; `admin_hcth` vẫn là `ADMIN` nghiệp vụ cũ.
- Có TGĐ đang hoạt động và hiện bao phủ đủ bốn phạm vi phê duyệt mua sắm, sửa
  chữa, bảo dưỡng và thanh lý; `ptgd` chưa bật ủy quyền.
- Migration kiểm tra 8 unique index. Chỉ mục tên đăng nhập, mã tài sản, mã phiếu sửa chữa và `counters.key_1` đã tồn tại. Còn
  thiếu 4 index và dry-run xác nhận không có dữ liệu trùng cản trở tạo index:
  - `procurementnotices.targetYear_1`;
  - `disposalrequests.unique_active_disposal_per_equipment`;
  - `equipment.unique_procurement_import_unit`;
  - `auditlogs.unique_audit_event_id`.
- Collection `procurementnotices` và collection hạ tầng `auditoutboxes` chưa tồn
  tại; migration sẽ tạo collection/index có kiểm soát sau backup.
- Atlas hiện không có đường dẫn tệp đính kèm, GridFS file hoặc registry
  `attachmentuploads`; vì vậy không có tệp live cũ cần chuyển kho trong lần phát hành này.

## Hai hồ sơ giữ nguyên để HCTH đối chiếu

1. Phiếu sửa chữa `SC-26-001` (`6a027e2a51f44183de4b8e1c`): mã
   `CL.KT-MT.25-001`, tên cũ “May tinh Dell OptiPlex 3060”, trạng thái
   `Đã tiếp nhận`, lập ngày 12/05/2026 bởi `admin_hcth`. Mã mang tiền tố Cửa Lò
   nhưng trường đơn vị lại là HCTH; không có tài sản khớp chính xác.
2. Kế hoạch `KH bao duong may tinh Van phong Q3-2026`
   (`6a027f2851f44183de4b8e39`), dòng `6a027f2851f44183de4b8e3a`: mã
   `VP.HCTH-MT.25-001`, tên cũ “May tinh Dell Vostro 3681”, trạng thái kế hoạch
   `Chờ duyệt`; trường đơn vị của dòng đang rỗng và không có tài sản khớp.

Quyết định ngày 23/11/2026 là giữ cả hai hồ sơ trong khi HCTH đối chiếu.
Ghi kết quả và căn cứ xác minh vào [phiếu đối chiếu](DOI_CHIEU_TAI_SAN_HCTH.md).

## Dry-run migration tài khoản

- Hiện có 43 tài khoản; migration chưa từng áp dụng.
- Sẽ tạo mới `system_admin` role `ADMIN`.
- Sẽ chuyển `admin_hcth` sang role `HCTH`.
- Sẽ sinh mật khẩu tạm duy nhất cho từng tài khoản, tăng `passwordVersion`, thu
  hồi phiên cũ và bắt buộc đổi mật khẩu lần đầu.
- Dry-run không sinh mật khẩu, không ghi manifest và không sửa database.

## Bằng chứng kiểm thử mã nguồn và khôi phục cục bộ

- Backend safety đạt 171/171 kiểm thử. Toàn bộ 111 tệp JavaScript backend qua kiểm tra cú pháp.
- E2E toàn quy trình: đạt trên database ngẫu nhiên cô lập `codex_e2e_*`
  được suy ra từ máy chủ disposable đã xác nhận; đã kiểm tra upload GridFS thực,
  phân quyền đọc nháp/đã ban hành, chặn chiếm URL khác đơn vị, `/auth/me`,
  race audit outbox và reservation liên workflow; database tạm được xóa sau test.
- Frontend đạt kiểm thử hồi quy phiên giữa hai tab, ESLint, TypeScript và build production.
- E2E xác nhận tại đúng 20.000.000 đồng phải đủ số và tệp hợp đồng, ở cả đường duyệt phiếu đột xuất và kế hoạch tổng hợp. Phiếu cũ thiếu chứng từ có thể được HCTH bổ sung khi kế hoạch đang lập hoặc đã trả lại. Hệ thống giữ thông tin thẩm định ban đầu.
- Build frontend xác minh CSP/anti-clickjacking, security headers Vercel và
  `sw.js` không bị cache; API nghiệp vụ trả `Cache-Control: no-store`.
- Runtime đã khóa Node.js `24.x`/npm `11.x`; production từ chối audit spool
  hoặc kho upload dùng đường dẫn tương đối, thư mục gốc hay hai kho lồng nhau.
- Cổng `preflight:release` tổng hợp trên Atlas chỉ đọc trả exit code `2`
  (`NO-GO`) đúng thiết kế: 8 blocker dữ liệu, migration tài khoản chưa
  áp dụng, thiếu `auditoutboxes` và 4 index; không có nhóm duplicate index.
- `npm audit --omit=dev`: backend và frontend đều 0 vulnerability.
- ExcelJS smoke test xuất và đọc lại workbook đạt sau khi khóa `uuid@11.1.1`.
- Fingerprint migration đã ràng buộc cả hostname, port và database. Migration
  index có journal, CAS theo `attemptId` và quy trình `--resume` riêng sau sự cố.

Ngày 23/11, nhóm kỹ thuật diễn tập trên replica set MongoDB 8.0.17 trên loopback
với ba tài khoản giả lập theo cấu trúc cũ. Sau khi dừng MongoDB đúng trình tự,
nhóm sao lưu thư mục dữ liệu, khôi phục vào thư mục mới và đối chiếu lại dữ liệu
gốc. Hai công cụ migration chạy thành công trên bản khôi phục. Kết quả có bốn
tài khoản, đủ tám unique index, collection outbox và hai journal hoàn tất.
Chạy lại migration giữ nguyên kết quả. Sau khi quay về bản sao và diễn tập lại,
kiểm thử HTTP xác nhận ba tài khoản hoạt động đổi được mật khẩu tạm, phiên cũ
bị thu hồi và tài khoản đã khóa tiếp tục bị chặn.

Kiểm thử E2E qua HTTP chạy trên database dùng riêng của replica set. Thử nghiệm
Chromium với API giả lập xác minh đăng nhập lại sau đổi mật khẩu, đồng bộ danh tính
giữa hai tab và bảo vệ phiên mới khi phản hồi 401 của phiên cũ đến muộn. Bằng chứng
về việc khôi phục snapshot Atlas thật sẽ được ghi riêng vào biên bản triển khai.

## Việc còn bắt buộc trước go-live

1. Tạo backup Atlas và khôi phục thử sang cluster/project cô lập; database trên
   cluster diễn tập vẫn phải tên `asset-management`; ghi mã backup.
2. Nhận kết quả đối chiếu của HCTH cho hai hồ sơ. Diễn tập xử lý và chạy lại audit trên bản khôi phục.
3. Trong maintenance window, chạy migration tài khoản, collection audit outbox
   và các unique index theo runbook hiện hành.
4. Phân phối riêng từng mật khẩu tạm. Khóa tài khoản chưa có chủ sở hữu sẵn sàng.
   Khi đã xác minh chủ tài khoản, kích hoạt trong cửa sổ truy cập hạn chế để người
   dùng đăng nhập và đổi mật khẩu trước khi mở quyền sử dụng bình thường.
5. UAT đủ vai trò, file đính kèm, backup/rollback và ký checklist.
6. Chạy audit cuối; chỉ go-live khi còn 0 blocker.

