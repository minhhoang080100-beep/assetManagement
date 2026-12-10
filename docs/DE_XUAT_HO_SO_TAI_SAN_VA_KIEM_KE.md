# Thiết kế quản lý và kiểm kê thiết bị văn phòng toàn Công ty

Bản đề xuất nghiệp vụ để HCTH và các đơn vị sử dụng góp ý, ngày 09/12/2026. Phạm vi gồm toàn bộ cơ sở, đơn vị, phòng làm việc, phòng dùng chung và nơi tập kết thiết bị văn phòng của Công ty. HCTH cần tra được một chiếc từ lúc tiếp nhận đến khi kết thúc sử dụng, đồng thời tổng hợp được tình hình theo địa điểm, đơn vị chịu trách nhiệm và kỳ kiểm kê. Cách kiểm đã thống nhất là xác nhận từng máy tính và cho phép đếm tổng bàn ghế đồng loại theo phòng. Mỗi chiếc đều có mã riêng.

## 1. Điểm xuất phát

Danh mục tại thời điểm rà soát có 956 hồ sơ ở 41 bộ phận, đủ 956 mã phân biệt. Có một hồ sơ có mô tả kỹ thuật và chưa có hồ sơ nào có ảnh. Phần mềm đã in được tem QR mở lý lịch theo mã. Phần lớn thiết bị thực tế chưa có tem theo ghi nhận của người đi kiểm.

Trong danh mục, 955 hồ sơ ghi năm mua 2024 và 955 hồ sơ có đơn giá 0. Sổ kiểm kê nguồn năm 2024 không cung cấp năm mua và đơn giá. Khi làm sạch dữ liệu, giữ giá trị gốc và nguồn nhập để đối chiếu. Chỉ đánh dấu đã xác minh khi có căn cứ cho từng thông tin. Với tài sản cũ mới nhập, cho phép để trống năm mua, giá và phẩm chất. [Đối chiếu sổ năm 2024](./KIEM_KE_2024_DOI_CHIEU.md)

## 2. Một hồ sơ cho từng chiếc

**Mã và tem.** Mã đi theo chiếc tài sản suốt quá trình sử dụng. Chuyển phòng, đổi tên hoặc sáp nhập phòng vẫn dùng mã cũ, kể cả khi mã có tiền tố của phòng ban đầu. Tem có QR, mã đọc được bằng mắt và tên ngắn. In lại tem hỏng dùng cùng mã. Mở tem thông thường dẫn tới hồ sơ theo quyền xem. Quét trong một kỳ kiểm kê đang mở cho phép ghi nhận tài sản vào đúng biên bản.

**Quy cách mã.** Dùng mẫu `CNT-TB-[đơn vị]-[phòng ban]-[số thứ tự]` theo đơn vị quản lý trên sổ tại ngày cấp. Phòng Kỹ thuật Cửa Lò cấp `CNT-TB-CL-KTH-001`, rồi `CNT-TB-CL-KTH-002`. Phòng Kỹ thuật Bến Thủy có dãy riêng bắt đầu bằng `CNT-TB-BT-KTH-001`. Trong một phòng ban, mọi loại thiết bị dùng chung một dãy cho cả tạo mới, nghiệm thu mua sắm và nhập Excel. Số tăng liên tục qua các năm, hiển thị tối thiểu ba chữ số và tăng từ `999` lên `1000`. Thiết bị đã điều chuyển hoặc thanh lý vẫn giữ số đã cấp. Thiết bị có từ trước được cấp mã theo phòng ban quản lý trên sổ tại thời điểm chuyển đổi. Mỗi hồ sơ giữ mã trước đây để tra cứu và quét tem cũ.

HCTH quản lý mã viết tắt tại **Thiết bị → Mã phòng ban**. Khi một phòng mới đã xuất hiện trong danh mục tài khoản hoạt động hoặc thiết bị, HCTH chọn phòng và đăng ký một mã viết tắt riêng trong đơn vị trước lần cấp mã đầu tiên. Với phòng dùng chung, lấy mã của đầu mối chịu trách nhiệm trên sổ và ghi hội trường, kho hoặc phòng thực tế vào trường vị trí. Khi chưa xác định được bên quản lý, lưu ghi nhận chờ đối chiếu. Khi cho mượn, điều chuyển hoặc sáp nhập, hồ sơ QR hiển thị đơn vị quản lý hiện tại, bên đang giữ và lịch sử theo ngày. Khi chuyển danh mục cũ sang quy cách mới, lưu mã từng dùng làm mã tra cứu phụ để tem cũ và biên bản đã ký vẫn dẫn về đúng chiếc.

**Bổ sung hồ sơ tại phòng.** Nhân viên mở **Thiết bị → Thiết bị cần bổ sung** hoặc quét QR rồi chọn **Bổ sung thông tin**. Mỗi lần gửi có thể chỉ gồm một thông số hoặc một ảnh, kèm nguồn và ngày quan sát. Với các ghế giống nhau chưa dán tem, chọn **Ghi nhận thiết bị chưa xác định** rồi ghi tên nhận biết và vị trí. HCTH mở **Phiếu bổ sung**, đối chiếu từng trường và ảnh, chọn mục đủ căn cứ hoặc gửi yêu cầu làm rõ. Khi đã nhận diện đúng chiếc, HCTH ghép phiếu với hồ sơ hiện có. Người dùng tra được nội dung đã gửi, người cung cấp, người duyệt và lý do xử lý. Vị trí quan sát có thể khác đơn vị đang quản lý trên sổ. Việc thay đổi đơn vị quản lý đi qua quy trình bàn giao hoặc điều chuyển.

| Phần hồ sơ | Nội dung cần quản lý |
|---|---|
| Nhận diện | Tên chuẩn, tên gọi tại phòng, loại tài sản, hãng, model, serial nếu có, mã kế toán nếu có. Lưu ảnh toàn cảnh, ảnh nhãn máy hoặc serial và ảnh đặc điểm giúp nhận ra đúng chiếc. |
| Mua và bàn giao | Năm hoặc ngày mua, ngày đưa vào sử dụng, nhà cung cấp, nguyên giá, số chứng từ, thời hạn bảo hành, phụ kiện hoặc thành phần bàn giao. Cho phép ghi năm nếu chứng từ chỉ có năm. |
| Quản lý và sử dụng | Đơn vị chịu trách nhiệm trên sổ, đơn vị hoặc người đang giữ, vị trí sử dụng dự kiến theo cơ sở/tòa/tầng/phòng. Lưu riêng vị trí thực thấy, thời điểm và người ghi nhận. |
| Tình trạng thực tế | Khả năng sử dụng, hư hỏng cụ thể, ngày đánh giá, người đánh giá và ảnh minh chứng khi cần. Phân biệt tình trạng vật lý với trạng thái nghiệp vụ như đang mượn, đang sửa, đã thanh lý. |
| Lịch sử | Các lần xác minh hồ sơ, thay linh kiện, cho mượn/trả, điều chuyển, đổi đơn vị quản lý, in lại tem và kiểm kê. Mỗi thay đổi quan trọng có ngày hiệu lực, người ghi và căn cứ. |

**Thuộc tính theo loại.** Chọn loại tài sản để mở đúng bộ trường. Các trường kỹ thuật bổ sung dần từ tem máy, hồ sơ mua hoặc lần kiểm tra chuyên môn. Người đi kiểm có thể xác nhận vị trí và chụp ảnh ngay cả khi chưa biết đủ cấu hình.

| Loại tài sản | Ví dụ trường riêng |
|---|---|
| Máy tính | Loại máy bàn/laptop, CPU, RAM, ổ lưu trữ và dung lượng, hệ điều hành, màn hình, tên máy, phụ kiện. Màn hình có mã riêng có thể liên kết với bộ máy và được điều chuyển riêng. |
| Bàn, ghế, tủ | Kiểu dáng, vật liệu, kích thước, màu, số chỗ hoặc số ngăn, dấu hiệu nhận biết. Ảnh mẫu dùng chung cho kiểu sản phẩm được ghi rõ là ảnh mẫu. |
| Máy in, máy photocopy | Công nghệ in, khổ giấy, in màu, in hai mặt, kết nối, loại mực, bộ đếm trang tại lần ghi nhận. |
| Điều hòa | Công suất, kiểu máy, model và serial dàn nóng/dàn lạnh, vị trí từng dàn, ngày bảo dưỡng gần nhất. |
| Bình chữa cháy | Loại bình, khối lượng danh định, số hiệu trên vỏ, vị trí bố trí, ngày kiểm tra hoặc nạp lại theo tem/chứng từ. |
| Máy chiếu, tivi và thiết bị họp | Kích thước màn hình hoặc độ sáng máy chiếu, độ phân giải, cổng kết nối, vị trí lắp và phụ kiện đi kèm. |
| Thiết bị mạng và bộ lưu điện | Với thiết bị mạng, ghi vai trò, số cổng và vị trí tủ lắp. Với bộ lưu điện, ghi công suất, loại ắc quy, ngày thay gần nhất và thiết bị đang được cấp điện. |

Với năm mua, serial, cấu hình và tình trạng, hiển thị nguồn và ngày xác minh gần nhất khi có. Ảnh nhận diện đi cùng đúng hồ sơ và theo quyền xem tài sản. Người được giao kiểm ghi nhận hiện trường trong phạm vi được phân công. Việc sửa hồ sơ chính thức do HCTH hoặc vai trò được đơn vị ủy quyền xử lý. Khi gặp tem của phòng khác, người kiểm có thể báo nơi tìm thấy mà không cần mở toàn bộ hồ sơ mua sắm của phòng đó.

**Tiếp nhận một lô mới.** Nếu nhận 10 máy cùng model, nhập một lần thông tin chung của lô như nhà cung cấp, chứng từ mua và cấu hình chuẩn. Khi nghiệm thu, ghi serial thực nhận, khác biệt cấu hình nếu có và cấp một mã cho từng chiếc. Từng chiếc có ngày bàn giao, nơi nhận, người hoặc đơn vị nhận riêng. Ví dụ, sáu máy giao phòng A và bốn máy còn trong kho thì danh mục thể hiện cả mười chiếc và đúng hai nơi đang giữ. Nếu cùng chứng từ được nhập lại, hiển thị lô đã ghi để đối chiếu trước khi cấp thêm mã.

## 3. Đợt đầu khi phần lớn chưa có tem

1. HCTH chọn một phòng thí điểm, mang theo danh mục hiện có và tem của các hồ sơ dự kiến đối chiếu. Danh sách trên điện thoại cho tìm theo tên, model, serial, mã hoặc phòng cũ. Có thể tìm tài sản của đơn vị khác qua HCTH khi cần đối chiếu.
2. Tại phòng, tìm chiếc thực tế bằng serial, nhãn hãng, chứng từ hoặc dấu hiệu đủ phân biệt. Khi khớp, gắn tem, quét lại ngay tại chỗ và ghi nhận vị trí. Phân biệt các trạng thái tem **chưa dán**, **đã in**, **đã dán và quét xác minh**, **cần in lại**.
3. Nếu chưa thể ghép một chiếc với hồ sơ cũ, tạo một **ghi nhận chờ đối chiếu** có mã tham chiếu, tên tạm, nơi thấy, ảnh và serial nếu đọc được. HCTH có thể ghép ghi nhận vào mã cũ, xác nhận là tài sản ngoài sổ hoặc xác nhận hai ghi nhận trùng nhau. Chỉ cấp hồ sơ tài sản mới sau khi đã đối chiếu.
4. Với nhiều ghế giống hệt nhau, trước tiên ghi số thực thấy theo phòng. Nếu hồ sơ cũ cũng chỉ có mã thứ tự, HCTH đối chiếu cả lô rồi tổ chức dán từng tem, ghi ngày xác lập nhận diện lần đầu. Chênh một ghế thì ghi thiếu một chiếc. Để trống mã chiếc thiếu cho đến khi xác định được.

## 4. Mượn, điều chuyển và sáp nhập

| Tình huống ngoài thực địa | Cách ghi và kết quả |
|---|---|
| Phòng B mượn máy của phòng A | Ghi bên giao/nhận, ngày giao, ngày dự kiến trả nếu biết và căn cứ. Sổ vẫn thể hiện A quản lý, B đang giữ. Khi trả, ghi một lần trả và vị trí nhận. |
| Chuyển hẳn tài sản sang đơn vị khác | Lập giao nhận cho một hoặc nhiều mã. Khi được xác nhận theo thẩm quyền, ghi đơn vị quản lý mới và ngày hiệu lực. Truy ngược được đơn vị cũ. |
| Tìm thấy ở phòng khác nhưng chưa rõ lý do | Ghi “thấy tại phòng B – chờ đối chiếu”, kèm thời điểm và ảnh nếu cần. HCTH tra việc mượn, điều chuyển hoặc xác minh với hai phòng. Tránh tạo thêm tài sản chính thức cho cùng một chiếc. |
| Đổi tên hoặc sáp nhập phòng | Tách mã đơn vị khỏi tên hiển thị và khỏi vị trí vật lý. Đổi tên giữ định danh đơn vị. Khi sáp nhập, lưu quan hệ đơn vị cũ → đơn vị kế thừa, ngày hiệu lực, danh sách tài sản được tiếp nhận và các ngoại lệ cần phân bổ. Biên bản cũ vẫn thể hiện tên phòng tại thời điểm chốt. |

Ví dụ, A có ba máy tính theo sổ, hai máy ở A và một máy A cho B mượn. Người kiểm tại B quét máy thứ ba. Toàn kỳ ghi nhận ba máy có mặt. Bảng vị trí ghi hai ở A và một ở B. Bảng đối chiếu của A dẫn tới lần xác nhận tại B cùng thông tin cho mượn. Nếu B chưa kiểm, máy đó vẫn là **chưa xác minh trong kỳ**, kể cả khi đã có phiếu mượn.

Nếu A cho B mượn bốn ghế, có thể ghi giao nhận theo mã khi tem đã xác minh hoặc theo số lượng và chứng từ khi đang đối chiếu ban đầu. Số ghế tại B thuộc tổng thực đếm của B. Khi phân bổ về đơn vị quản lý, bốn ghế đã nằm trong tổng này, tránh cộng thêm lần thứ hai. Nếu thiếu căn cứ xác định ghế thuộc A hay B, giữ số thực thấy và đưa phần phân bổ vào danh sách chờ đối chiếu.

## 5. Một vòng kiểm kê

1. **Chuẩn bị kỳ.** Chốt phạm vi, thời điểm lấy số sổ, phòng và người được giao. Lưu danh sách dự kiến cùng đơn vị/vị trí tại thời điểm đó. Trình riêng các mã đang mang trạng thái thanh lý nhưng thiếu chứng từ để HCTH quyết định phạm vi.
2. **Đi theo vị trí thực tế.** Chọn cơ sở và phòng đang đứng. Dùng **Quét/nhập mã** cho thiết bị theo dõi riêng và **Ghi số lượng** cho đồ đồng loại. Quét lại máy đã ghi phải hiển thị lần ghi trước. Nếu cùng mã xuất hiện ở hai nơi, chuyển đối chiếu vị trí, chỉ tính một chiếc trong kỳ.
3. **Ghi khác biệt ngay tại chỗ.** Có thể báo tem hỏng, khác vị trí, chưa xác định mã, đang sửa, phát hiện ngoài sổ hoặc hư hỏng. Khi đếm nhóm, nhập số lượng và ghi chú tùy chọn. Hệ thống ghi tài khoản thao tác và thời gian. ĐVT trên CL lấy từ dữ liệu sổ sẵn có. Với một nhóm đã đếm tổng, các tem quét trong nhóm chỉ giúp nhận diện thành viên. Tổng vẫn là số chiếc đã đếm tại phòng.
4. **Đối chiếu trước khi chốt.** Tách **chưa kiểm** khỏi **đã kiểm và thấy 0**. HCTH xem danh sách sai phòng, khoản mượn, biến động trong kỳ và ghi nhận chưa ghép. Chốt khi đã đếm đủ phạm vi và đã xử lý hoặc ghi rõ ngoại lệ được chấp nhận. Việc tìm thấy ở phòng khác tự nó chưa thay đổi sổ quản lý tài sản.
5. **Xuất và tra lại.** Giữ báo cáo số lượng theo mẫu CL cho một hoặc nhiều bộ phận. Đề xuất lập bảng CL theo đơn vị quản lý tại mốc đối chiếu sổ, kèm phụ lục vị trí thực thấy cùng các khoản mượn và điều chuyển. Trên tệp ghi mã biên bản, kỳ và lần kiểm để phân biệt bản kiểm lại. Phụ lục chi tiết thể hiện mã đã xác nhận, chênh lệch và lý do. Biên bản đã chốt lưu số liệu và tên đơn vị tại thời điểm ký.

## 6. Đơn vị đề nghị xử lý tài sản hỏng hoặc cũ

Theo cách làm tại Cảng đã được xác nhận ngày 09/12/2026, **HCTH trực tiếp kiểm tra, tổng hợp danh sách trình duyệt và mời kỹ thuật khi cần chuyên môn**. Mục VI của quy trình quản lý trang thiết bị văn phòng ghi HCTH và Kế toán lưu hồ sơ thanh lý 10 năm. Các bước và trường thông tin dưới đây là đề xuất cho phần mềm. [Quy trình nội bộ, mục VI](<../QT Mua sắm trang thiết bị VP -4.2026 (1).docx>)

**Điểm cần bổ sung vào phần mềm hiện có.** Hiện chỉ HCTH lập hồ sơ cho một mã và nhập lý do. TGĐ hoặc PTGĐ được ủy quyền đúng phạm vi có thể duyệt hoặc từ chối. Sau phê duyệt, HCTH bấm xác nhận hoàn tất thì hệ thống ghi lịch sử và chuyển thiết bị sang trạng thái “Thanh lý”. Thông tin biên bản giấy được ghi khi bàn giao hồ sơ sang Kế toán. Thiết kế mới bổ sung đầu vào từ phòng đang giữ tài sản, kết luận kiểm tra và bằng chứng thực hiện cho từng chiếc.

| Bước | Ai thực hiện và cần ghi gì | Kết quả |
|---|---|---|
| 1. Báo từ hiện trường | Phòng đang giữ chọn **Đề nghị xử lý** từ hồ sơ QR, danh mục hoặc dòng vừa kiểm. Ghi tên/mã nếu biết, vị trí thực thấy, số chiếc bị ảnh hưởng, biểu hiện hỏng hoặc lý do không còn phù hợp. Có thể chụp ảnh. Hệ thống lấy đơn vị và tài khoản người gửi. | HCTH có danh sách chờ kiểm tra. Phòng gửi theo dõi được tiến độ và kết quả. Với tài sản đang mượn, đơn vị quản lý trên sổ cùng được thông tin. |
| 2. Kiểm tra và tổng hợp | HCTH đối chiếu hiện vật, mã/serial, nơi giữ, thời gian sử dụng, lịch sử sửa chữa và chứng từ nếu có. Khi cần đánh giá khả năng sửa hoặc chi phí, HCTH mời kỹ thuật và lưu ý kiến. | Kết luận riêng từng dòng: tiếp tục dùng, sửa chữa, điều chuyển để dùng tiếp, hoặc trình thanh lý. Nếu cần ngừng sử dụng, ghi ai giữ và giữ ở đâu trong lúc chờ. |
| 3. Trình phương án và duyệt | HCTH lập tờ trình theo đợt, kèm danh sách từng mã, lý do và phương án đề xuất như bán thu hồi hoặc tiêu hủy. Cho phép yêu cầu bổ sung, từ chối hoặc duyệt một phần danh sách. Ghi người duyệt, ngày và số quyết định/căn cứ. | Dòng được duyệt chuyển sang **Đã duyệt – chờ thực hiện**. Tài sản còn tại phòng hoặc kho chờ xử lý vẫn có người giữ và vẫn được kiểm đếm. Dòng bị từ chối giữ kết quả kiểm tra và lý do. |
| 4. Ghi nhận thực hiện | HCTH đối chiếu từng mã với quyết định. Nếu bán hoặc giao thu hồi, ghi ngày giao, bên nhận và biên bản bàn giao. Nếu tiêu hủy, ghi ngày, nơi thực hiện, người/đơn vị thực hiện và biên bản tiêu hủy. Lưu số chứng từ và bản ký hoặc vị trí lưu theo quy định nội bộ. Với máy chứa dữ liệu, ghi việc bàn giao hoặc xử lý ổ lưu trữ theo quy định của Công ty. | Chỉ các chiếc có kết quả thực hiện mới chuyển sang **Đã bàn giao** hoặc **Đã tiêu hủy**. Các chiếc còn lại tiếp tục chờ. QR vẫn tra cứu được lý lịch, quyết định và kết quả. |
| 5. Đối chiếu với Kế toán | HCTH gửi bộ hồ sơ. Kế toán xác nhận đã nhận, đối chiếu mã, số lượng, chứng từ ghi giảm, ngày hiệu lực và số thu hồi nếu phát sinh. | Phân biệt **đã nhận hồ sơ**, **chờ ghi giảm** và **đã ghi giảm**. Lưu ngày thực hiện ngoài thực tế riêng với ngày ghi giảm để giải thích chênh lệch theo kỳ. |

**Quy tắc tại hiện trường**

- Vẫn ghi nhận được đề nghị cho tài sản chưa dán tem, kể cả tài sản phòng mượn hoặc phòng mới tiếp nhận sau sáp nhập. HCTH dùng ảnh, serial, vị trí và bên giao nhận để ghép đúng hồ sơ trước khi trình xử lý từng chiếc. Với ghế giống nhau, có thể đánh dấu tạm các chiếc hỏng trong lúc đối chiếu. Số thiếu khi đếm nhóm không phải căn cứ chọn mã để tiêu hủy.
- Khi tìm không thấy tài sản, mở việc xác minh vị trí, mượn/trả hoặc thất lạc. Khi hiện vật cũ nhưng còn dùng được, HCTH có thể kết luận tiếp tục dùng hoặc điều chuyển. **Rút đề nghị** chỉ kết thúc yêu cầu của phòng. **Tiêu hủy tài sản** là kết quả thực hiện có chứng từ.
- Một mã chỉ có một hồ sơ thanh lý chính thức đang xử lý. Nếu tài sản đang sửa hoặc bảo dưỡng, phòng vẫn báo được hiện trạng. HCTH liên kết hồ sơ liên quan và xử lý dứt điểm phương án đang mở trước khi lập hồ sơ thanh lý chính thức.
- Nếu đưa tài sản ra khỏi phòng để tập kết, ghi giao nhận và vị trí kho. Người kiểm tại kho xác nhận hiện vật một lần cho toàn kỳ. Việc đã có đề nghị hoặc quyết định duyệt tự nó chưa làm giảm số thực thấy.

**Ví dụ đối chiếu mẫu CL.** Sổ ghi 30 ghế, tại phòng có đủ 30, trong đó 3 chiếc gãy. Ghi **theo sổ 30, thực kiểm 30, thiếu 0**, ghi chú “3 ghế gãy, đã đề nghị xử lý”. Nếu tại mốc kiểm kê có 2 chiếc đã bàn giao theo quyết định, phòng còn 28, gồm 1 chiếc hỏng đang chờ. Khi sổ tại mốc đó vẫn là 30, CL ghi **theo sổ 30, thực kiểm 28, thiếu 2**, dẫn số biên bản giao và trạng thái chờ ghi giảm. Khi ghi giảm đã có hiệu lực tại mốc đối chiếu và số sổ là 28, CL ghi **28/28, thiếu 0**. Biến động sau mốc được theo dõi riêng. Biên bản đã chốt giữ nguyên số liệu tại thời điểm ký.

**Dữ liệu chuyển tiếp.** Với 103 mã từng được lần rà soát ngày 07/12/2026 ghi nhận mang trạng thái “Thanh lý” nhưng thiếu dấu vết xử lý tương ứng trên phần mềm, HCTH đối chiếu hiện vật và chứng từ theo ba nhóm: còn thấy, đã có chứng từ thực hiện, hoặc còn chờ xác minh. Việc ghi nhận “còn thấy” kèm vị trí giúp đưa tài sản ra đối chiếu trong kỳ. Mỗi quyết định điều chỉnh danh mục hoặc sổ cần có căn cứ và người xác nhận.

## 7. Tra cứu một chiếc, một phòng hoặc một đơn vị trong toàn Công ty

| Khi mở từ | Thông tin cần thấy | Thao tác cần làm được |
|---|---|---|
| Mã, QR, tên gọi hoặc serial | Ảnh, đặc điểm nhận diện, đơn vị quản lý, bên đang giữ, vị trí dự kiến, nơi và ngày thực thấy gần nhất, tình trạng được đánh giá lần cuối, hồ sơ còn mở | Xem ảnh tem, chứng từ và lịch sử. Từ một lần đổi phòng hoặc thay linh kiện, mở được phiếu gốc. |
| Một phòng vật lý, hội trường hoặc kho | Theo từng loại, xem số dự kiến, số thực thấy tại lần kiểm, số mượn đến, số đang gửi nơi khác và số chờ nhận diện. Mỗi số đều ghi kỳ hoặc ngày tương ứng. | Xem hồ sơ theo chiếc hoặc kết quả đếm theo nhóm. Chọn một chênh lệch để thấy ai đang đối chiếu. |
| Một đơn vị hoặc người nhận bàn giao | Tài sản thuộc trách nhiệm quản lý, tài sản đang giữ hộ hoặc mượn, hạn trả, phiếu bàn giao chưa xác nhận. Phòng dùng chung có thể có đầu mối là đơn vị. | Lập danh sách bàn giao khi đổi người phụ trách, chuyển công tác hoặc sáp nhập. Theo dõi đến khi bên nhận xác nhận từng phần. |
| Một cơ sở hoặc toàn Công ty | Lọc theo đơn vị quản lý, địa điểm thực thấy, nhóm thiết bị, tình trạng, thời điểm và mức độ xác minh. | Từ số tổng mở được danh sách phòng, rồi đến dòng kiểm, hồ sơ thiết bị hoặc danh sách việc chờ. |

Dùng hai danh mục riêng cho **cơ cấu tổ chức** (đơn vị, phòng ban, đầu mối quản lý) và **địa điểm vật lý** (cơ sở, khu/tòa, tầng, phòng/kho). Mỗi mục có mã ổn định, tên và thời gian có hiệu lực. Một phòng ban có thể sử dụng nhiều phòng ở nhiều cơ sở. Một hội trường có thể phục vụ nhiều đơn vị. Khi thống kê tài sản được giao quản lý tại một ngày, mỗi chiếc đã xác định trách nhiệm chỉ thuộc một đơn vị. Tài sản chưa xác định đơn vị được trình riêng để HCTH bổ sung.

**Ví dụ.** Máy thuộc phòng A, đang cho phòng B mượn và B vừa giao nhà cung cấp sửa. Tra theo A vẫn thấy tài sản của A. Tra theo B thấy khoản mượn và hạn trả. Mở hồ sơ thấy nơi tiếp nhận sửa, số phiếu giao và ngày hẹn. Báo cáo toàn Công ty ghi một máy. Vị trí có thể xác nhận gần nhất là nơi ghi trên bằng chứng giao nhận hoặc lần kiểm còn giá trị, kèm ngày và nguồn.

## 8. Ai cập nhật thông tin và căn cứ vào đâu

| Nhóm thông tin | Khi nào ghi và căn cứ | Đầu mối đề xuất |
|---|---|---|
| Nhận diện và tem | Khi tiếp nhận hoặc xác minh lần đầu, đối chiếu tên, ảnh và serial nếu có. Theo dõi riêng các bước đã in, đã dán và đã đối chiếu trên đúng chiếc. Nếu tem dán nhầm, lưu ảnh/lần quét, hai mã liên quan và kết quả sửa liên kết. | Đơn vị sử dụng ghi nhận tại chỗ, HCTH xác nhận ghép mã. |
| Thông số và cấu tạo | Theo mẫu của loại thiết bị, lấy từ nhãn máy, hồ sơ mua hoặc lần kiểm kỹ thuật. Mỗi trường có kiểu giá trị, đơn vị kỹ thuật khi cần và nguồn xác minh. HCTH quản lý tên chuẩn, tên gọi khác và phiên bản mẫu. | HCTH quản lý hồ sơ, kỹ thuật xác nhận thông số cần chuyên môn. |
| Mua, bảo hành và dịch vụ | Số chứng từ, ngày hoặc năm mua, ngày bắt đầu/kết thúc bảo hành, bên bảo hành. Mỗi lần sửa ghi lỗi, ngày giao/nhận lại, nơi sửa, kết quả, linh kiện thay, chi phí có chứng từ và bảo hành sau sửa nếu có. | HCTH theo dõi giao nhận và dịch vụ, Kế toán đối chiếu thông tin trên sổ, kỹ thuật ghi kết quả kiểm tra khi tham gia. |
| Trách nhiệm, vị trí và hiện trạng | Tách lần bàn giao được xác nhận, lần nhìn thấy thực tế và lần đánh giá khả năng sử dụng. Mỗi lần có người ghi, thời gian, căn cứ và nơi liên quan. | Bên giao/nhận ghi bàn giao, người đi kiểm ghi hiện trường, HCTH xử lý khi các nguồn khác nhau. |
| Phê duyệt, đối chiếu và tra cứu | Quyết định gắn với người duyệt và phạm vi được giao hoặc ủy quyền tại ngày duyệt. Lãnh đạo xem tổng hợp theo phạm vi phụ trách, đơn vị xem hồ sơ mình quản lý hoặc được giao xử lý. | Người có thẩm quyền duyệt, HCTH theo dõi thực hiện, Kế toán xác nhận phần sổ. Quyền quản trị kỹ thuật và quyền duyệt nghiệp vụ được cấp riêng. |

**Bộ thiết bị và linh kiện.** Khi cả màn hình và thân máy đều có mã độc lập, liên kết hai mã thành bộ để tra cứu. Một bộ gồm hai chiếc có mã theo dõi riêng sẽ hiện hai chiếc trong danh mục và một liên kết bộ. RAM bên trong có thể chỉ là thông số của thân máy. Khi nâng RAM từ 8 GB lên 16 GB, lưu giá trị cũ, mới, ngày thay và phiếu sửa. Khi chuyển màn hình sang bộ khác, kết thúc liên kết cũ và mở liên kết mới. Tra cứu tại ngày bàn giao cũ vẫn cho đúng cấu hình và thành phần lúc đó.

**Chất lượng dữ liệu.** Với hồ sơ cũ, cho phép ghi “chưa rõ”, “đã khai, chờ đối chiếu” hoặc “đã xác minh” cho thông tin quan trọng. Chẳng hạn, năm chép từ danh mục cũ và năm có hóa đơn là hai mức bằng chứng khác nhau. Khi tổng hợp giá trị, hiển thị số hồ sơ có giá được xác minh trên tổng số hồ sơ thuộc phạm vi. Ngày sửa bản ghi, ngày thực thấy và ngày kiểm tra kỹ thuật hiển thị riêng. Người đi kiểm vẫn chỉ nhập số lượng và ghi chú khi cần, tài khoản thao tác do hệ thống ghi.

## 9. Một kỳ chung cho nhiều địa điểm

1. **Mở kỳ toàn Công ty.** Ghi mốc đối chiếu sổ, phạm vi địa điểm, đơn vị và người phụ trách từng phòng. Lưu số liệu sổ, cơ cấu và danh sách tài sản tại mốc đó. Cho phép nhiều tổ đi kiểm vào các ngày khác nhau trong cùng kỳ.
2. **Ghi nhận biến động trong kỳ.** Mỗi phiếu lưu ngày giao thực tế, ngày hiệu lực và thời điểm ghi vào hệ thống. Ví dụ, máy tính được kiểm ở A ngày 10, giao sang B ngày 11, được quét lại ở B ngày 12. Giữ cả hai lần quan sát và phiếu giao, tính một chiếc trong tổng kỳ. Muốn lập báo cáo tại mốc ngày 10 thì dùng trách nhiệm và vị trí đã đối chiếu tại mốc đó. Với ghế đếm nhóm, đối chiếu số lượng từ phiếu giao giữa hai lần đếm và lưu phép điều chỉnh cùng hai số đếm gốc. Nếu thiếu căn cứ, giao HCTH xử lý chênh lệch.
3. **Kiểm tra điều kiện chốt.** Phòng chưa đi, nhóm chưa ghi và nhóm đã đếm được 0 hiển thị khác nhau. Đề xuất chỉ chốt kỳ khi tất cả phòng thuộc phạm vi đã nộp kết quả, mọi dòng đã kiểm có số đếm và các xung đột làm thay đổi tổng đã được giải quyết. Nếu thiếu một ghế sau khi đã đếm đủ phòng, biên bản có thể ghi thiếu một và kèm người đối chiếu, hạn xử lý, người chấp nhận ngoại lệ. Mã chiếc ghế thiếu vẫn để ngỏ. Trường hợp phải loại một phòng khỏi phạm vi cần lưu lý do, người duyệt và phạm vi trước/sau.
4. **Giữ bản đã ký.** Lưu phiên bản, mốc sổ và danh sách biên bản phòng đã dùng khi xuất CL cho một hoặc nhiều bộ phận. Giữ bố cục bảng số lượng của mẫu CL, đặt phần giải trình chi tiết ở phụ lục. Bằng chứng đến sau hoặc điều chỉnh có hiệu lực từ kỳ trước được lập thành phiếu bổ sung dẫn tới bản đã ký. Có thể xem cả bản gốc, phần điều chỉnh, người xác nhận và báo cáo cập nhật.

## 10. Báo cáo điều hành và danh sách việc HCTH cần xử lý

| Câu hỏi của người quản lý | Cách thể hiện và xử lý |
|---|---|
| Đã đi kiểm đến đâu? | Hiện số phòng đã nộp trên số phòng trong phạm vi. Với thiết bị phải nhận diện từng chiếc, hiện số mã đã xác nhận trên số mã dự kiến. Với nội thất đếm nhóm, hiện số nhóm đã đếm trên số nhóm dự kiến và số lượng thực đếm tại từng phòng. Cho phép lọc các phòng chưa đi. |
| Thiếu gì và đang chờ ai? | Danh sách chênh lệch theo phòng, loại, số sổ, thực đếm, thừa/thiếu, nguyên nhân nếu rõ. Tách việc tìm mã, xác minh sai phòng, xử lý quét trùng và xác nhận chứng từ đến muộn. Mỗi việc có đầu mối, hạn xử lý, số ngày đang chờ, bước tiếp theo và căn cứ đóng. |
| Thiết bị nào đã quá hạn trả, còn ở nơi sửa hoặc đang chờ thanh lý? | Từ danh sách đến hạn/quá hạn, mở được phiếu giao, nơi đang giữ, người phụ trách và hạn hẹn. Với tài sản chờ xử lý, tra riêng ngày thực hiện, chứng từ và tình trạng ghi giảm. Có thể lọc theo cơ sở hoặc đơn vị. |
| Hồ sơ nào cần bổ sung trước kỳ kiểm tiếp theo? | Lọc thiết bị chưa có tem đã xác nhận, chưa ghép được mã, thiếu thông số nhận diện theo loại hoặc thiếu bằng chứng cho năm mua. HCTH giao từng danh sách cho đầu mối phù hợp và xem ngày xác minh gần nhất. |

Mọi báo cáo có mốc dữ liệu và phạm vi ngay cạnh số tổng. Ví dụ, “9/12 phòng đã nộp” cho phép mở được ba phòng còn lại. Một lần đếm thấy 29 ghế xác nhận số lượng của nhóm tại phòng đó. Chỉ những chiếc được đối chiếu trực tiếp với mã mới góp vào số hồ sơ đã xác minh từng chiếc.

## 11. Phạm vi thí điểm và điều kiện nghiệm thu đề xuất

Chọn hai phòng có mượn hoặc chuyển tài sản qua lại, có cả máy tính và bàn ghế. Thử từ lúc chưa dán tem đến lúc tải tệp CL. Đối chiếu các tình huống sau với người đi kiểm và HCTH trước khi áp dụng cho toàn bộ danh mục.

- Máy có mã cũ nhưng chưa dán tem được ghép đúng hồ sơ. In lại hoặc chuyển phòng vẫn mở đúng chiếc.
- Một máy mượn được quét ở phòng khác, xuất hiện một lần trong tổng kỳ, truy được bên giữ và bên quản lý.
- Phòng có 30 ghế theo sổ, thấy 29. Báo cáo thể hiện thiếu một. Quét thêm tem của một trong 29 ghế đã đếm vẫn giữ tổng 29.
- Hai phòng cũ nhập thành một đơn vị. Chuyển trách nhiệm quản lý được theo ngày hiệu lực, báo cáo kỳ trước vẫn mở đúng cơ cấu cũ.
- Thiết bị chưa rõ mã vẫn ghi được tại hiện trường. Ghép hồ sơ sau đó giữ được ảnh, người ghi và số thực kiểm. Năm mua chưa biết tiếp tục để trống.
- Phòng mượn báo một máy tính hỏng chưa dán tem. HCTH ghép được hồ sơ với đơn vị quản lý, mời kỹ thuật khi cần và trả kết quả về phòng gửi. Phê duyệt phương án vẫn giữ nguyên kết quả kiểm đếm khi máy còn ở kho.
- Một đợt trình ba chiếc ghế gãy, hai chiếc đã giao và một chiếc còn tại phòng. Mỗi chiếc có kết quả riêng. Kế toán nhận bộ hồ sơ và ghi giảm vào kỳ sau thì số liệu kỳ trước và bằng chứng bàn giao vẫn tra được.
- Hai tổ kiểm cùng một máy ở hai phòng vào hai ngày cách nhau bởi lần bàn giao. Tổng toàn Công ty là một chiếc, tra được cả hai lần quét, phiếu giao và đơn vị chịu trách nhiệm tại mốc sổ.
- Khi phát hiện tem dán nhầm, HCTH tra được bằng chứng của lần quét đầu, lý do sửa và liên kết đúng. Nếu kỳ đã chốt, tra được bản ký ban đầu và phiếu điều chỉnh.
- Từ một phòng chưa nộp hoặc một máy mượn quá hạn trên báo cáo tổng, HCTH mở được phòng, đầu mối và công việc cần xử lý. Đơn vị tiếp nhận sau sáp nhập xem được các khoản bàn giao còn mở.

Bên giao lập phiếu mượn/trả, bên nhận xác nhận thực nhận. Với điều chuyển chính thức hoặc tiếp nhận sau sáp nhập, HCTH ghi căn cứ đã được phê duyệt. Hai phòng thí điểm dùng để kiểm tra luồng làm việc, điều kiện mạng và đối chiếu tệp CL. Danh mục, mã và báo cáo dùng chung cho toàn Công ty.

**Quyết định chốt kỳ ngày 09/12/2026.** Khi đã đi đủ vị trí và có đủ biên bản đã chốt, HCTH được chốt kỳ còn chênh lệch đã xác định số lượng. Từng dòng chờ xử lý có đầu mối và hạn đối chiếu. HCTH có thể phân một đầu mối chung hoặc phân riêng theo dòng. Kết quả xử lý sau đó dẫn về biên bản gốc.

**Áp dụng từ 10/12/2026.** HCTH chọn **Theo đơn vị, địa điểm đã chọn** khi kiểm thử hoặc kiểm riêng một số phòng. Với kỳ **Toàn Công ty**, phần mềm lưu danh sách đơn vị và địa điểm đã đăng ký tại lúc mở kỳ. HCTH đưa từng mục vào kế hoạch hoặc ghi lý do loại trừ. Khi chưa có địa điểm vật lý đã đăng ký, HCTH ghi căn cứ danh sách phòng, kho thực tế và thêm các vị trí cần đi kiểm. Phụ lục **Chốt kỳ** trong tệp Excel CL ghi phạm vi đã ký, các vị trí đã đi và lý do loại trừ.

Với thiết bị kiểm từng chiếc, dòng sổ có thể khớp số lượng nhưng còn sai mã. Ví dụ, máy A chưa tìm thấy và máy B mới phát hiện cùng nằm trên dòng sổ có số lượng 1. HCTH giao riêng việc tìm A và xác minh B, ghi đầu mối và hạn cho từng việc. Nếu cả hai việc có cùng người phụ trách, có thể dùng đầu mối và hạn chung. Khi đủ căn cứ, HCTH ghi kết quả xử lý vào từng việc để tra cứu cùng số liệu gốc.
