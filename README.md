# Asset Management

Ứng dụng quản lý tài sản, sửa chữa, mua sắm, bảo dưỡng, kiểm kê và thanh lý thiết bị.

## Cấu trúc

- `backend`: Express, MongoDB/Mongoose, JWT auth.
- `frontend`: React, TypeScript, Vite.

## Chạy local

Repository khóa runtime Node.js `24.x` và npm `11.x`; CI/máy triển khai phải
dùng đúng major này. Bản release hiện được xác minh với Node.js 24.11.1
và npm 11.6.2. Cấu hình `engine-strict` làm lệnh cài đặt dừng sớm
nếu máy build dùng sai major.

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

Khi chạy `npm run dev`, Vite chuyển tiếp các yêu cầu API, chứng từ và kiểm tra
trạng thái đến `VITE_API_URL` trong `frontend/.env`. Có thể đặt biến này thành
địa chỉ backend Render để kiểm tra từ máy. Khi build production, giao diện gọi
trực tiếp địa chỉ HTTPS đã cấu hình cho bản build đó.

## Biến môi trường backend

Tạo `backend/.env` từ `backend/.env.example` và cấu hình:

- `PORT`
- `MONGODB_URI`
- `JWT_SECRET`
- `CORS_ORIGIN`
- `AUDIT_STORAGE` chọn cách lưu nhật ký. Render Free dùng `mongodb`. Chế độ mặc định `spool` cần `AUDIT_SPOOL_DIR` trên ổ bền vững khi chạy production.
- `SEED_USER_PASSWORD`
- `SEED_SYSTEM_ADMIN_PASSWORD` (khuyến nghị): mật khẩu riêng cho `ADMIN` hệ thống; nếu bỏ trống, seed tạm dùng `SEED_USER_PASSWORD`. Có thể đổi tên bằng `SEED_SYSTEM_ADMIN_USERNAME`.
- `HCTH_LEGACY_ADMIN_COMPAT` (mặc định `false`): chỉ dùng tạm ở development; production từ chối khởi động nếu bật.
- `DEPUTY_APPROVAL_LEGACY_COMPAT` phải luôn là `false`; PTGĐ chỉ được phê duyệt khi có đủ căn cứ, thời hạn và phạm vi ủy quyền còn hiệu lực.

Trong cấu hình vận hành chính thức, giữ hai cờ tương thích ở `false`. Tạo vai trò
`HCTH` riêng cho nghiệp vụ và cấu hình `approvalDelegation` (số/văn bản ủy quyền,
thời hạn và phạm vi) cho từng tài khoản `DEPUTY_DIRECTOR` trước khi phê duyệt.
Tài khoản phòng Hành chính tổng hợp do seed tạo có vai trò `HCTH`, không phải `ADMIN`.
Quản trị hệ thống luôn là tài khoản riêng (mặc định `system_admin`) và được tạo trước khi chuyển `admin_hcth` sang `HCTH`, tránh làm mất ADMIN cuối cùng. Nên đặt `SEED_SYSTEM_ADMIN_PASSWORD` khác mật khẩu tài khoản phòng ban.

Để sử dụng đầy đủ các chức năng ghi và chạy E2E, kết nối MongoDB Atlas,
replica set có primary hoặc mongos. Khi chạy replica set cục bộ, dùng URI
có `replicaSet=<tên replica set>` để driver nhận diện topology. Trên
MongoDB standalone, các luồng yêu cầu transaction như quản lý tài khoản sẽ dừng.

Backend ghi thay đổi nghiệp vụ và sự kiện nhật ký trong cùng giao dịch MongoDB.
Với `AUDIT_STORAGE=mongodb`, sự kiện ở trong `auditoutboxes` cho đến khi MongoDB
xác nhận đã ghi vào `auditlogs`. Backend đồng bộ tiếp các sự kiện còn chờ khi
khởi động lại. Với `AUDIT_STORAGE=spool`, backend còn ghi sự kiện xuống ổ bền vững
trước khi cập nhật `auditlogs`. Khi còn sự kiện chưa đồng bộ, backend kiểm tra lại
trước khi tiếp tục nhận yêu cầu ghi.

### An toàn khi nạp hoặc xóa dữ liệu

`npm run seed` nạp sổ **Kiểm kê 2024.xlsx** đã đối chiếu vào database thử nghiệm có hỗ trợ transaction. Lệnh kiểm tra bố cục, 570 dòng nguồn và số lượng 955 tài sản thực kiểm trước khi ghi. Tài sản, thông tin đợt nhập và sự kiện nhật ký được lưu cùng giao dịch. Chạy lại cùng đợt sẽ giữ các chỉnh sửa sau nhập. Nếu phát hiện mã có thể thuộc lần nhập cũ, lệnh dừng để người dùng đối chiếu.

`npm run db:clear` xóa dữ liệu. Cả hai lệnh đều kiểm tra đích chạy theo các điều kiện sau:

- tên database có nhãn dùng một lần như `local`, `dev`, `test`, `e2e`, `sandbox`, `seed` hoặc `temp`;
- `NODE_ENV` không phải `production`;
- `CONFIRM_DATABASE_RESET` khớp chính xác thao tác và tên database, ví dụ `SEED:asset-management-local` hoặc `CLEAR:asset-management-local`;
- nếu là máy chủ từ xa, còn phải đặt `ALLOW_REMOTE_DATABASE_RESET=REMOTE_DISPOSABLE_ONLY`.

Không đặt các biến xác nhận này trong cấu hình production. Script kiểm tra toàn bộ điều kiện trước khi kết nối MongoDB.

Để nhập danh mục thông thường, vào **Thiết bị → Xuất Excel** để lấy mẫu rồi dùng **Nhập Excel**. Mỗi dòng cần mã, tên và đơn vị. Mã phải mới. Ô trống ở trạng thái, phẩm chất, năm sử dụng và đơn giá được giữ trống. Giá trị số 0 được giữ nguyên cho đơn giá hoặc phẩm chất. Nếu có dòng lỗi, ứng dụng báo vị trí để sửa trước khi nhập cả tệp.

## Kiểm kê cuối năm cho HCTH

Trong **Tài khoản**, quản trị viên xác nhận tài khoản do riêng một nhân viên hoặc quản lý đơn vị sử dụng, nhập họ tên và ghi căn cứ. Khi chuyển tài khoản dùng chung sang cá nhân, quản trị viên đặt mật khẩu tạm mới và bàn giao cho người nhận. Người nhận đổi mật khẩu khi đăng nhập.

Trong biên bản đang kiểm, HCTH chọn **Phân công người kiểm đếm**, chọn người và ghi căn cứ phân công. Người được giao có thể ghi kết quả và tài sản ngoài sổ trên biên bản đó, kể cả khi hỗ trợ đơn vị khác. Người cùng đơn vị có thể xem, in hoặc xuất biên bản thuộc phạm vi của mình. HCTH rà soát và chốt biên bản.

1. Mở **Kiểm kê & Thanh lý** và chọn **Đơn vị kiểm kê**. Chọn **Xem danh sách sản phẩm** để xem số mã và số lượng từng loại ở phòng, ban đã chọn. Nếu đơn vị đã có biên bản trong kỳ, danh sách lấy từ biên bản đó. Với kỳ mới, danh sách xem trước lấy từ danh mục đang hoạt động. Nhập kỳ và tên, rồi chọn **Lập biên bản theo đơn vị** để ghi nhận danh mục tại thời điểm lập. Có thể in phiếu đang kiểm để mang xuống hiện trường.
2. Danh sách kiểm kê hiển thị tên tài sản. Có thể tìm theo tên hoặc mã trên tem. Với sản phẩm lặp lại trong cùng đơn vị, chọn **Ghi số lượng**, nhập tổng số thực đếm của nhóm rồi **Lưu số lượng**. Số này bao gồm những chiếc đã kiểm riêng trong nhóm. Có thể nhập 0 hoặc số lớn hơn số lượng trong danh mục. Để kiểm riêng một chiếc, tìm theo mã tem rồi chọn **Ghi kết quả**. Khi mở nhóm, những chiếc trùng tên có thêm số thứ tự dòng để dễ theo dõi. Biên bản mới phân biệt quy cách đã lưu và tách nhóm theo dòng sổ liên kết. Người được phân công ghi bằng tài khoản đích danh. Khi HCTH nhập hộ, điền họ tên người trực tiếp kiểm trên phiếu.
3. Dùng **Ghi tài sản ngoài sổ** cho thiết bị phát hiện tại chỗ. Ghi tên, mã tem nếu có và vị trí để đối chiếu. Dòng này được lưu trong biên bản để HCTH xác minh trước khi lập hồ sơ tài sản.
4. Trong **Đối chiếu số lượng**, HCTH chọn **Thêm dòng sổ** hoặc, trên biên bản theo đơn vị, **Nhập sổ từ Excel**. Tải mẫu của biên bản, nhập số sổ đúng kỳ, kiểm tra bản xem trước rồi xác nhận nhập. Tệp gốc **Kiểm kê 2024.xlsx** có thể dùng để đối chiếu nguồn 2024. Khi kiểm kê kỳ mới, lấy số sổ từ kế toán của kỳ đó.
5. Với dòng **Theo mã**, gắn mã tài sản hoặc dòng ngoài sổ vào dòng sổ tương ứng. Với dòng **Theo lô**, người kiểm kê đếm trực tiếp và nhập số lượng, kể cả khi đếm được 0. Chọn **Ghi thực kiểm** để lưu tạm hoặc xác nhận từng dòng, kèm họ tên người kiểm kê. Để trống số sổ nếu kế toán chưa cung cấp. Khi đã có số sổ và số thực kiểm đã xác nhận, biên bản tính thừa và thiếu cho từng dòng rồi tổng hợp riêng theo đơn vị tính.
6. Sau khi kiểm xong các nhóm hoặc từng mã và xác nhận các dòng sổ đã nhập, rà lại chênh lệch rồi **Chốt biên bản**. Nếu kết quả cũ còn thiếu tên, chọn **Bổ sung họ tên**, chọn dòng tương ứng và nhập người trực tiếp kiểm theo phiếu. Một lần đếm cả nhóm chỉ cần họ tên ở kết quả nhóm. Tình trạng và chất lượng chỉ được cập nhật cho những tài sản đã kiểm riêng đủ điều kiện. Tài sản không tìm thấy, đang do quy trình khác giữ hoặc có dữ liệu sổ thay đổi được ghi chú để đối chiếu. Biên bản đã chốt chỉ còn quyền xem và xuất.
7. Chọn **In biên bản để ký** hoặc **Xuất kết quả Excel**. Biên bản có nhóm hiển thị số lượng theo sản phẩm trên bản in và trang **Kết quả** của Excel. Trang **Chi tiết theo mã** giữ danh sách mã để tra cứu. Nếu đã nhập sổ kế toán, bản in và Excel có thêm bảng **Đối chiếu số lượng** theo từng dòng sổ.

Nếu mạng ngắt khi lập, chọn lại cùng đơn vị và kỳ để mở biên bản hiện có. Sau khi đã chốt, chọn **Lập biên bản kiểm kê lại** để lập lần kiểm tiếp theo. Với biên bản cũ chưa lưu thông tin phạm vi, giao diện cho mở đối chiếu trước khi xác nhận lập thêm biên bản toàn đơn vị.

## Kiểm thử

Backend E2E an toàn, tự tạo database test riêng và xóa sau khi chạy:

```bash
cd backend
npm run test:e2e
```

Để diễn tập một biên bản lớn trên replica set thử nghiệm, đặt `E2E_YEAR_END_SCALE=853`
trong phiên chạy lệnh trên. Ca kiểm thử gửi 853 lượt ghi thực địa qua HTTP và kiểm
tra chốt đồng thời, lịch sử tài sản, các dòng chênh lệch và dữ liệu ngoài sổ.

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
npm test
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
- `--disposal-review` xuất danh sách đầy đủ các tài sản còn trong danh mục, mang trạng thái “Thanh lý” và thiếu cả phiếu hoàn tất khớp tài sản lẫn sự kiện thanh lý trong lịch sử. Mỗi dòng gồm ID, mã, tên và đơn vị để HCTH tra chứng từ.

Để tránh vô tình dùng database ứng dụng, mặc định phải đặt
`AUDIT_MONGODB_URI`. Nếu chủ động dùng `MONGODB_URI` hiện có, chỉ đặt
`ALLOW_APPLICATION_DATABASE_AUDIT=READ_ONLY_ONLY` trong đúng phiên terminal.
Báo cáo có thể chứa định danh bản ghi và dữ liệu nghiệp vụ như username, mã tài
sản, đơn vị, tiêu đề phiếu; không commit hoặc gửi công khai kết quả audit. Sau
khi có báo cáo và backup đã kiểm thử, mới xây/chạy migration ghi.

## Phát hành production

Runbook triển khai, backup, migration, rollback và các điều kiện no-go nằm tại
`docs/RELEASE_RUNBOOK.md`. Checklist nghiệm thu theo vai trò và toàn bộ quy trình
nằm tại `docs/UAT_CHECKLIST.md`; mỗi rehearsal/triển khai phải sao chép và
điền `docs/DEPLOYMENT_RECORD_TEMPLATE.md`.

Cổng tổng hợp trước phát hành chỉ đọc dùng `AUDIT_MONGODB_URI`:

```bash
cd backend
npm run preflight:release
```

Exit code `0` là GO-candidate; `2` là còn blocker; `1` là lỗi công cụ/kết nối.

Production phải tắt `MONGOOSE_AUTO_INDEX`/`MONGOOSE_AUTO_CREATE` và tạo unique
index bằng migration kiểm soát:

```bash
cd backend
npm run migrate:release-indexes -- --dry-run
```

Chỉ chạy `--apply` sau khi đã có backup được khôi phục thử và đã đặt đúng marker
xác nhận được mô tả trong runbook. File đính kèm production phải dùng GridFS hoặc
ổ đĩa bền vững; không dùng filesystem tạm của nền tảng triển khai.
