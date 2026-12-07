# Checklist UAT phần mềm quản lý tài sản

## Thông tin đợt kiểm thử

- Phiên bản/commit:
- Database UAT:
- Ngày bắt đầu:
- Ngày kết thúc:
- Đại diện HCTH:
- Đại diện TGĐ/PTGĐ:
- Đại diện đơn vị sử dụng:
- Người phụ trách kỹ thuật:

## Đăng nhập và phân quyền

- [ ] Mỗi tài khoản có mật khẩu riêng; đăng nhập lần đầu bắt buộc đổi mật khẩu.
- [ ] Mật khẩu mới có ít nhất 12 ký tự, đủ chữ/số/ký tự đặc biệt và không vượt 72 byte UTF-8.
- [ ] Token cũ bị thu hồi sau khi đổi/reset mật khẩu.
- [ ] Tài khoản bị khóa không đăng nhập hoặc tiếp tục dùng phiên cũ.
- [ ] USER chỉ thấy dữ liệu thuộc đơn vị của mình.
- [ ] HCTH thực hiện nghiệp vụ nhưng không có quyền quản trị tài khoản.
- [ ] ADMIN quản lý tài khoản nhưng không được coi là HCTH khi cờ tương thích tắt.
- [ ] TGĐ phê duyệt đúng các workflow.
- [ ] PTGĐ chỉ phê duyệt khi có số/văn bản, ngày bắt đầu/kết thúc hợp lệ và đúng phạm vi; thu hồi ủy quyền đồng thời với phê duyệt không thể lọt giao dịch cũ.

## Mua sắm

Trong lần thử cục bộ ngày 27/11/2026 trên Chromium, HCTH đã gửi một hợp đồng
20.000.000 đồng kèm PDF. Tài khoản TGĐ mở hồ sơ và duyệt, hệ thống ghi người duyệt.

- [ ] HCTH ban hành thông báo nhu cầu năm và hệ thống kiểm soát mốc 15/01.
- [ ] Đơn vị lập đề nghị định kỳ và hệ thống kiểm soát mốc 30/01.
- [ ] HCTH tổng hợp kế hoạch và kiểm soát mốc 01/03.
- [ ] Đề nghị đột xuất không bị buộc vào kỳ mua sắm năm.
- [ ] Thử trình một kế hoạch năm và một phiếu đột xuất mới chỉ có kết quả thẩm định. Lãnh đạo duyệt nhu cầu trước khi HCTH ghi nhà cung cấp.
- [ ] Với phiếu dưới 20 triệu đồng, HCTH ghi ít nhất ba báo giá, mỗi báo giá có nhà cung cấp và tệp riêng. Nhà cung cấp được chọn phải thuộc danh sách này.
- [ ] Dùng phiếu có dự toán dưới ngưỡng và một báo giá tổng đúng 20 triệu đồng. Chọn nhà cung cấp đó để kiểm tra bước trình hợp đồng, rồi thử trên phiếu khác với một nhà cung cấp có tổng giá dưới ngưỡng.
- [ ] Với phiếu đúng 20.000.000 đồng và phiếu trên ngưỡng, lần lượt bỏ số hợp đồng, bỏ tệp rồi thử trình. Bổ sung đủ hồ sơ và kiểm tra chỉ TGĐ có thể duyệt hợp đồng. Thử tiến hành mua sắm khi hợp đồng đang chờ duyệt hoặc đã bị trả lại.
- [ ] Sau khi TGĐ trả hợp đồng, sửa rồi trình lại. Mở lại tệp và lý do trả lần trước. Thử duyệt phiên bản cũ ở cửa sổ thứ hai.
- [ ] Với hồ sơ cũ đang thực hiện, HCTH đối chiếu chứng từ trước khi hoàn tất hay nhập kho. Kiểm tra phần mềm ghi thời điểm xác nhận thực tế khi bổ sung.
- [ ] TGĐ/PTGĐ duyệt hoặc từ chối có lý do; đơn vị chỉnh sửa và trình lại được.
- [ ] Lý do, người và thời điểm từ chối kế hoạch được giữ trong lịch sử dù hồ sơ đã chỉnh sửa/trình lại.
- [ ] Nghiệm thu, bàn giao lưu đủ người giao/nhận, tình trạng, bảo hành và file.
- [ ] Thử ngày bàn giao trước ngày duyệt hoặc trước ngày bắt đầu thực hiện. Xác nhận hệ thống báo lỗi và chưa tạo thiết bị.
- [ ] Nhập kho tạo đúng số lượng tài sản, mã duy nhất và không thể nhập lặp.
- [ ] Biểu mẫu in sử dụng ngày lưu trong hồ sơ, không tự đổi theo ngày in lại.
- [ ] Từ danh mục thiết bị, in BM.HCTH.05.05 của một đơn vị có nhiều trang và đối chiếu tổng số mã. Từ một tài sản vừa sửa hoặc bảo dưỡng, in BM.HCTH.05.06 rồi so nội dung và kết quả với phiếu gốc.

## Sửa chữa

- [ ] Đơn vị chỉ chọn được tài sản thuộc phạm vi và tạo BM.HCTH.05.04.
- [ ] HCTH tiếp nhận/thẩm định; TGĐ/PTGĐ phê duyệt; HCTH tổ chức sửa chữa.
- [ ] Hoàn thành bắt buộc có kết quả chạy thử đạt, nghiệm thu, bàn giao và file.
- [ ] Nhập ngày hoàn tất theo biên bản. Thử nghiệm thu trước ngày hoàn tất, sau đó sửa thành cùng ngày và kiểm tra bản lưu.
- [ ] Lịch sử tài sản chỉ được cập nhật qua workflow, không có đường tắt ghi sửa chữa tay.
- [ ] Hai yêu cầu đồng thời không thể tạo hai phiếu sửa chữa đang hoạt động cho cùng một tài sản.
- [ ] Khi request lỗi, nội dung đang nhập trong modal không bị mất.

## Bảo dưỡng

Trong cùng lần thử, HCTH đã dừng một lượt bảo dưỡng có kết quả không đạt và
mở được phiếu sửa chữa liên kết. Phiếu bảo dưỡng ghi kết quả kiểm tra thực tế.

- [ ] HCTH lập kế hoạch Quý I với dự toán, nguồn kinh phí và lịch từng tài sản.
- [ ] Không thể thêm trùng một tài sản trong cùng kế hoạch.
- [ ] Phê duyệt/từ chối đồng thời không ghi đè trạng thái.
- [ ] Không thể trình/duyệt nếu tài sản đã đổi mã, đổi đơn vị, thanh lý, mồ côi hoặc đang bị workflow khác giữ.
- [ ] Dấu vết từ chối kế hoạch bảo dưỡng vẫn còn trong lịch sử sau khi điều chỉnh.
- [ ] Thông báo sau khi duyệt kế hoạch. So cả ngày dự kiến và ngày thực hiện với thời hạn báo trước ít nhất ba ngày theo lịch Việt Nam.
- [ ] Khi chạy thử đạt, ghi ngày hoàn tất và nghiệm thu bằng BM.05.03. Thử nhập ngày nghiệm thu trước ngày hoàn tất.
- [ ] Khi phát hiện hỏng lớn hoặc cần thay linh kiện giá trị cao, chọn kết quả kiểm tra, dừng bảo dưỡng và mở phiếu BM.05.04 liên kết. Gửi lại và kiểm tra chỉ có một phiếu sửa chữa, có thể tiếp nhận trong khi các thiết bị khác vẫn tiếp tục bảo dưỡng.

## Kiểm kê và thanh lý

Diễn tập kỹ thuật ngày 25/11/2026 trên replica set cục bộ với dữ liệu giả lập:
853 dòng được kiểm qua HTTP trong cùng một biên bản. Khi chốt, 850 tài sản cập
nhật danh mục, 1 tài sản thiếu, 1 tài sản đang được giữ và 1 tài sản đã chuyển
đơn vị giữ nguyên danh mục. Biên bản còn có 1 dòng ngoài sổ. Hai lệnh chốt đồng
thời cho đúng một lần thành công. Một lượt thử riêng trên Chromium đã đi từ
đăng nhập HCTH đến mở lại file Excel vừa tải và kiểm tra nội dung bản in có ô ký.
Các ô dưới đây dành cho đợt nghiệm thu của đơn vị trên môi trường được chọn.

Ngày 27/11/2026 đã thử với hai tài khoản HCTH cùng lập một biên bản và cùng yêu cầu kiểm kê lại sau khi chốt. Mỗi lần tạo đúng một hồ sơ và một sự kiện nhật ký trên replica set thử nghiệm. Bài thử 853 lượt ghi thực địa đã đạt. Trên Chromium, đã nhập và xuất danh mục thử, đọc lại file để đối chiếu ô trống, 0%, giá 0 đồng và đơn giá 12.400.000 đồng.

Đã diễn tập việc giao nhận một biên bản kiểm kê trên Chromium bằng tài khoản
HCTH và tài khoản Kế toán riêng. Đã đối chiếu đủ 52 mã của hai đơn vị trên bản in
thử BM.HCTH.05.05 và kiểm tra bản in lý lịch BM.HCTH.05.06.

- [ ] HCTH đối chiếu danh sách tài sản đang có trạng thái Thanh lý với chứng từ giấy, ghi căn cứ cho từng mã trước khi quyết định phạm vi kiểm kê.
- [ ] Trong danh mục thử nghiệm, xuất rồi nhập lại Excel với mã mới. Kiểm tra ô phẩm chất trống, phẩm chất 0%, năm trống và đơn giá có số tiền. Thử một dòng thiếu mã và xác nhận toàn bộ file được giữ lại để sửa.
- [ ] Hai tài khoản cùng lập kiểm kê cho một đơn vị và kỳ. So mã của biên bản hai bên, mở lại sau tải trang và xác nhận chỉ một biên bản được tạo. Sau khi chốt, lập lần kiểm kê lại và đối chiếu mã biên bản trước.
- [ ] HCTH chọn một đơn vị, tạo biên bản và so mã/số dòng với danh mục chưa thanh lý của đơn vị tại thời điểm lập.
- [ ] Khi lập biên bản, số thực kiểm của mỗi sản phẩm để trống. Ghi một dòng đếm được 0, một dòng nhiều hơn danh mục và một dòng ngoài sổ có số lượng lớn hơn 1.
- [ ] Ghi số lượng sản phẩm, ghi tài sản ngoài sổ và thêm dòng sổ mà không nhập đơn vị tính. Thử nhập mẫu sổ mới và mẫu cũ có ĐVT. Kiểm tra cột ĐVT trên Excel CL để trống cho các dòng mới và hiển thị giá trị có sẵn của sổ cũ.
- [ ] Thử chốt khi còn sản phẩm chưa đếm. Dùng tài khoản HCTH ghi đủ số lượng của các sản phẩm, tải lại và kiểm tra có thể chốt mà không cần nhập họ tên cho các lần ghi số lượng. Nếu có dòng sổ, đối chiếu số đã liên kết, xác nhận số thực kiểm và kiểm tra thừa, thiếu theo từng ĐVT.
- [ ] Mở biên bản đã chốt, in để ký và xuất Excel theo mẫu CL. Kiểm tra số 0, số sổ chưa có và một dòng chênh lệch giữa giao diện và Excel.
- [ ] Xuất chung hai bộ phận cùng kỳ. Kiểm tra mỗi bộ phận có bảng riêng và mỗi kết quả liên kết với sổ chỉ xuất hiện một lần. Thử chọn thêm một lần kiểm kê lại của cùng bộ phận.
- [ ] Revision cũ bị từ chối, không ghi đè kết quả của người khác.
- [ ] So sánh danh mục và lịch sử thiết bị trước, sau khi chốt. Việc chốt kiểm kê số lượng chỉ ghi biên bản và nhật ký nghiệp vụ.
- [ ] Đề xuất thanh lý không tự chuyển tài sản sang trạng thái Thanh lý.
- [ ] Một tài sản không có hai hồ sơ thanh lý đang hoạt động.
- [ ] Chỉ HCTH hoàn tất thanh lý sau khi TGĐ/PTGĐ phê duyệt.
- [ ] Với biên bản kiểm kê đã chốt và hồ sơ thanh lý đã hoàn tất, HCTH ghi số biên bản giấy có ký, vị trí lưu và đơn vị Kế toán nhận. Đăng nhập bằng tài khoản riêng của đơn vị nhận để xác nhận bản giấy và ghi vị trí lưu ở Kế toán.
- [ ] Đối chiếu thời hạn lưu của biên bản kiểm kê (5 năm), hồ sơ thanh lý (10 năm) và kết quả khi gửi lại thao tác giao hoặc nhận.
- [ ] Sửa chữa, bảo dưỡng, đổi đơn vị và thanh lý đồng thời trên cùng tài sản chỉ có một workflow giành được reservation; các request còn lại nhận 409 và không ghi dở dang.

## File đính kèm và vận hành

- [ ] File giả mạo đuôi/MIME bị từ chối; ảnh/PDF hợp lệ tối đa 5 MB tải được.
- [ ] Người chưa đăng nhập không mở được file.
- [ ] USER không mở được file của hồ sơ thuộc đơn vị khác, kể cả khi biết URL; HCTH/TGĐ/ADMIN chỉ mở file tham chiếu bởi hồ sơ họ được phép xem.
- [ ] Không thể lấy URL tệp do tài khoản/đơn vị khác tải lên rồi gắn vào một hồ sơ mới để chiếm quyền đọc; HCTH chỉ dùng được chứng từ nghiệp vụ đã đăng ký đúng nguồn gốc.
- [ ] Đổi đơn vị/role hoặc tạo lại cùng username không làm tài khoản nhận được upload cũ; hồ sơ đã lưu trữ vẫn mở được file theo đúng ACL.
- [ ] Sau khi tải lại trang, mở lại được phiếu, báo giá, hợp đồng, thông báo, biên bản bàn giao/nghiệm thu.
- [ ] File vẫn tồn tại sau redeploy/restart backend.
- [ ] `/health/live` và `/health/ready` phản ánh đúng trạng thái.
- [ ] Giả lập process dừng ngay sau business commit: sự kiện còn trong `auditoutboxes`; startup/worker chuyển nó qua fsync spool vào AuditLog, readiness trả 503 và request ghi bị khóa cho tới khi drain/replay xong.
- [ ] Production chạy đúng một backend instance; cấu hình nhiều instance bị từ chối cho tới khi có rate-limit store dùng chung.
- [ ] Khi backend mất kết nối, UI hiện lỗi rõ, không hiển thị số 0 hoặc “không có dữ liệu” giả.
- [ ] Menu mobile dùng được ở chiều rộng 375 px, nút thao tác không tràn màn hình.
- [ ] Audit log ghi nhận các thao tác quan trọng và không lộ mật khẩu.

## Kiểm thử kỹ thuật cuối

- [ ] `npm test` backend đạt.
- [ ] `npm run test:e2e` đạt trên database dùng một lần.
- [ ] `npm run lint` frontend đạt.
- [ ] `npm run build` frontend đạt với đúng API production.
- [ ] `npm audit --omit=dev` của backend và frontend không còn vulnerability.
- [ ] `npm run audit:data -- --verbose --fail-on-blocker` đạt 0 blocker.
- [ ] Backup đã được khôi phục thử vào cluster/project cô lập (database vẫn tên `asset-management`) và rollback đã được diễn tập.

## Xác nhận

- [ ] HCTH đồng ý nghiệm thu nghiệp vụ.
- [ ] TGĐ/PTGĐ đồng ý ma trận phê duyệt và ủy quyền.
- [ ] Kỹ thuật xác nhận backup, bảo mật, giám sát và rollback.
- [ ] Người chịu trách nhiệm phát hành cho phép go-live.
