# Đối chiếu nguồn kiểm kê 2024

[Sổ kiểm kê 2024](<../Kiểm kê 2024.xlsx>) có một trang tính `CL`. Ba dòng đầu là tiêu đề. Từ dòng 4 đến 573 có 570 dòng mô tả thiết bị tại 41 bộ phận thuộc ba đơn vị. Bảng dưới dùng số lượng theo sổ ở cột G và số lượng thực kiểm ở cột I. Thừa và thiếu được tính riêng trên từng dòng trước khi cộng theo đơn vị.

| Đơn vị | Bộ phận | Dòng mô tả | Theo sổ (G) | Thực kiểm (I) | Thừa theo G/I | Thiếu theo G/I |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cửa Lò | 13 | 222 | 360 | 426 | 78 | 12 |
| Bến Thủy | 7 | 78 | 134 | 140 | 20 | 14 |
| Văn phòng Cảng | 21 | 270 | 478 | 389 | 22 | 111 |
| **Tổng** | **41** | **570** | **972** | **955** | **120** | **137** |

## Dữ liệu đưa vào danh mục local

- 520 dòng có số lượng thực kiểm dương, tương ứng **955 tài sản**. Với mỗi tài sản, mã trong phần mềm là mã do hệ thống cấp vì cột D (mã số) trống trên toàn bộ trang tính.
- 15 dòng ghi số lượng thực kiểm bằng 0, gồm các dòng 137, 202–204, 218, 226–227, 229–232, 428, 433, 534 và 564. Tổng số lượng theo sổ ở các dòng này là 20. Các dòng này được giữ để đối chiếu và không sinh tài sản thực kiểm.
- 35 dòng để trống cả G và I tiếp nối các dòng cùng đơn vị, bộ phận và tên tài sản. Chúng cung cấp chi tiết phẩm chất trong 12 nhóm. Số lượng của mỗi nhóm được lấy một lần ở dòng đầu.
- Cột E (đơn vị tính), F (đơn giá) và các cột thành tiền H, J, L, N đều trống. Sổ không cung cấp năm mua. Giá và năm mua được để trống. Năm 2024 là kỳ kiểm kê nguồn.

Trong bản chạy thử local, mở **Thiết bị** và tìm `KK24-` để xem 955 tài sản của đợt nhập. Ví dụ, mã `KK24-0040-001` là tài sản thứ nhất thuộc dòng 40 của trang CL. Trong lý lịch của tài sản, mục **Kiểm kê** ghi dòng nguồn và ô phẩm chất nếu có. Với các dòng ghi nhiều thiết bị cùng tên, số thứ tự trong mã chỉ giúp phân biệt hồ sơ trong phần mềm. HCTH cần đối chiếu tem thực tế để xác định từng chiếc.

Đã đối chiếu 955 hồ sơ qua API local bằng tài khoản HCTH với bảng gốc, gồm tên, số lượng, đơn vị, phẩm chất, đơn giá trống, năm mua trống và tham chiếu dòng. Danh mục sau nhập có 963 tài sản, gồm 955 tài sản của sổ 2024 và 8 tài sản mẫu đã có.

## Phẩm chất

Các cột O, P và Q ghi tỷ lệ chất lượng còn lại. Khi một dòng số lượng dương chỉ có một mức phẩm chất chung, áp dụng mức đó cho các tài sản cùng dòng. Khi có các dòng mô tả riêng bên dưới, dùng từng mức thực ghi. Kết quả quy đổi như sau.

| Nhãn trong sổ | Số tài sản | Cách thể hiện |
| --- | ---: | --- |
| O · Còn tốt 100% | 18 | Tốt, chất lượng 100% |
| P · Kém phẩm chất | 814 | Kém phẩm chất, giữ tỷ lệ nguồn |
| Q · Mất phẩm chất | 101 | Kém phẩm chất, giữ tỷ lệ và nhãn gốc trong lịch sử. Cột Q không xác nhận đã thanh lý. |
| Chưa xác định | 22 | Để trống tỷ lệ và chờ đối chiếu |

Dòng 40 ghi rõ một điện thoại bàn có chất lượng **0%** ở Q40. Hai dòng 504–505 không có giá trị ở cả O, P, Q, tương ứng 3 bàn hội trường và 10 ghế. Còn 9 tài sản chưa thể gán phẩm chất từ bốn nhóm dưới đây.

| Dòng trên CL | Tài sản | Số thực kiểm | Số mức phẩm chất ghi riêng | Xử lý |
| --- | --- | ---: | ---: | --- |
| 154–158 | Cửa Lò · Ghế cá nhân | 6 | 5 | Gán 5 mức đã ghi, để trống 1 |
| 254–258 | Bến Thủy · Máy tính | 4 | 5 | Giữ đủ 5 mức 80%, 70%, 70%, 70%, 90% để đối chiếu. Để trống phẩm chất cho 4 tài sản do sổ không xác định được mức thừa. |
| 263–268 | Bến Thủy · Bàn làm việc | 7 | 6 | Gán 6 mức đã ghi, để trống 1 |
| 269–272 | Bến Thủy · Ghế cá nhân | 7 | 4 | Gán 4 mức đã ghi, để trống 3 |

Tám nhóm còn lại có đủ chi tiết cho từng tài sản ở các dòng 140–145, 146–147, 149–153, 159–160, 259–260, 261–262, 273–278 và 279–280.

## Chênh lệch cần đối chiếu

Tổng các giá trị số ghi ở cột K (thừa) là 122, ở cột M (thiếu) là 127. Từ G và I tính được 120 thừa trên 27 dòng và 137 thiếu trên 27 dòng. Các ô dưới đây giải thích sự khác biệt và các giá trị bỏ trống.

| Ô trên CL | Giá trị trong sổ | Kết quả tính từ G và I |
| --- | --- | --- |
| K99 | Chữ `o` | Thừa 0 |
| M226, M227, M229, M230, M231 | 0 ở từng ô | Thiếu 1 ở mỗi dòng |
| M232 | 0 | Thiếu 6 |
| K416, K425 | 1 ở từng ô | Thừa 0 ở cả hai dòng |
| M432 | 1 | Thiếu 0 |
| M504, M505 | Trống ở cả hai ô | Thiếu 0 ở cả hai dòng |

Hai chênh lệch lớn nhất nằm ở dòng 567 (94 ghế gỗ tựa Hòa Phát theo sổ, thực kiểm 10) và dòng 221 (2 bàn gỗ Hòa Phát theo sổ, thực kiểm 66). Khi xác minh, HCTH có thể dùng số dòng và tên bộ phận trong sổ giấy để tìm chứng từ tương ứng.
