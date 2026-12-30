# Hướng dẫn lắp cân điện tử cho màn "Cân cuộn" (công đoạn Thổi)

Dành cho người lắp đặt ở nhà máy và Admin MES. Đọc hết trước khi đi mua thiết bị.

## 1. Cách hệ thống chạy

```
Đầu cân ──RS232──▶ Bộ chuyển RS232→WiFi ──HTTP POST qua internet──▶ MES (backend)
                                                                      │
Tablet tại máy Thổi (màn "Cân cuộn") ◀──── tự cập nhật mỗi 1,5 giây ───┘
```

- Công nhân đặt cuộn lên cân, chờ số đứng, **bấm nút in/gửi trên đầu cân**. Mỗi lần bấm = 1 cuộn Thổi trạng thái "Chờ" trong lệnh sản xuất đang gắn với trạm.
- Tablet **không có nút Xác nhận**. Cân gửi số nào thì MES ghi số đó. Tổ trưởng sửa hoặc xóa sau, rồi "Hoàn thành hàng loạt" như hiện nay.
- Mọi gói cân gửi lên đều được lưu, kể cả gói hỏng hoặc bị từ chối, nên không mất số.

## 2. Thiết bị cần có

| Thiết bị | Yêu cầu bắt buộc |
|---|---|
| Đầu cân | Có cổng RS232 và **chế độ gửi khi bấm phím** (thường gọi là "print mode" hoặc "key send"). Không dùng chế độ gửi liên tục. |
| Bộ chuyển RS232→WiFi | Phải **tự gửi được HTTP POST** tới một địa chỉ web (HTTPS). Nhiều loại USR-W610/USR-WIFI232 hoặc ESP32 nạp sẵn chương trình làm được. Hỏi người bán trước khi mua: *"Có chế độ HTTP client / HTTPD client gửi dữ liệu cổng COM bằng POST không?"* |
| WiFi xưởng | Ra được internet (MES chạy trên mạng). Nhà máy tự lo phần này. |
| Tablet | Trình duyệt Chrome, đăng nhập bằng tài khoản có quyền xem Sản xuất. |

> **Nếu bộ chuyển chỉ có TCP thô** (ví dụ HF2211 ở chế độ mặc định), nó không gửi HTTP được. Khi đó cần thêm một chương trình nhỏ chạy trên một máy tính trong xưởng, nhận TCP rồi gửi HTTP lên MES. Phần này **chưa làm**, ước tính khoảng 1 ngày. Báo đội phát triển trước khi mua loại này.

## 3. Các bước lắp đặt

### Bước 1 — Admin tạo trạm cân trên MES
1. Vào **Sản xuất → Cân cuộn**, bấm **Quản trị trạm** (chỉ Admin thấy nút này).
2. Bấm **Thêm trạm cân**, rồi nhập:
   - **Mã trạm**: chỉ chữ, số, `-`, `_`, ví dụ `CAN-THOI-01`. Mã này nằm trong địa chỉ gửi.
   - **Tên trạm**: ví dụ "Cân máy thổi 1".
   - **Khối lượng tối thiểu (kg)**: gói nhỏ hơn mức này bị từ chối (chống bấm nhầm khi cân trống). Mặc định 0,1 kg.
   - **Kiểu đọc chuỗi**: để **Chuẩn** trước, chỉnh ở bước 4.
3. Lưu xong, MES hiện **khóa thiết bị một lần duy nhất**. Chép ngay vào chỗ an toàn, vì đóng hộp thoại là không xem lại được. Mất khóa thì bấm biểu tượng chìa khóa (**Cấp khóa thiết bị mới**) để cấp khóa khác, khóa cũ hết hiệu lực ngay.

### Bước 2 — Cài bộ chuyển RS232→WiFi
1. **Cổng COM**: đặt giống đầu cân. Thường là 9600 baud, 8 bit dữ liệu, không parity, 1 stop bit (9600-8-N-1). Xem trong menu cài đặt của đầu cân.
2. **WiFi**: kết nối vào mạng của xưởng.
3. **Chế độ gửi**: HTTP client, phương thức **POST**.
4. **Địa chỉ gửi**: `https://<địa chỉ backend MES>/api/scale-ingest/<MÃ TRẠM>`, ví dụ `https://mes-api.example.com/api/scale-ingest/CAN-THOI-01`.
5. **Header**:
   - `X-Scale-Key: <khóa thiết bị ở bước 1>`
   - `Content-Type: text/plain`
6. **Thân gói**: gửi nguyên chuỗi nhận được từ cổng COM, không thêm bớt.
   - Nếu bộ chuyển chỉ gửi được JSON thì dùng dạng `{"raw": "<chuỗi từ cân>"}` với `Content-Type: application/json`.
7. **Không bật "gửi lại khi lỗi" quá nhiều lần.** MES trả mã 200 cho mọi gói đã ghi, kể cả gói bị từ chối, nên bộ chuyển không cần gửi lại.

Ý nghĩa các phản hồi MES trả về:

| Mã | Nghĩa | Cách xử lý |
|---|---|---|
| 200 | Đã nhận và lưu gói | Không cần làm gì |
| 401 | Sai mã trạm, sai khóa, hoặc trạm đang tắt | Kiểm tra lại địa chỉ, khóa và trạng thái trạm |
| 429 | Gửi quá nhiều trong 1 phút | Kiểm tra xem cân có đang ở chế độ gửi liên tục không |

### Bước 3 — Cài đầu cân
- Bật chế độ **gửi khi bấm phím**. Nếu cân gửi liên tục, mỗi gói sẽ thành một cuộn, nên **bắt buộc phải tắt** chế độ đó.
- Đơn vị nên để **kg**. Nếu cân gửi gam (đuôi `g`), MES vẫn tự đổi ra kg.

### Bước 4 — Chỉnh "Kiểu đọc chuỗi" bằng chuỗi gốc
1. Đặt một vật đã biết khối lượng lên cân (ví dụ quả cân 20 kg), rồi bấm nút gửi.
2. Trong **Quản trị trạm**, bấm biểu tượng kính lúp (**Xem chuỗi gốc từ cân**). Màn này hiện 20 gói gần nhất, gồm chuỗi gốc, số MES đọc được và kết quả.
3. So số MES đọc với khối lượng thật, rồi chọn kiểu đọc theo bảng dưới.

| Chuỗi gốc trông như | Kiểu đọc | Ghi chú |
|---|---|---|
| `ST,GS,+0034.50kg` hoặc `wn0034.50kg` | **Chuẩn** | `ST` = số đã đứng. `US` = chưa đứng, MES từ chối gói và báo "bấm lại khi số đã đứng". |
| `=05.4300` (số bị đảo ngược ký tự) | **Đảo ngược ký tự** | Hay gặp ở đầu cân Yaohua khi để chế độ mặc định |
| Dạng khác lạ | **Regex tùy chỉnh** | Cần một biểu thức có 1 nhóm bắt số, ví dụ `NET\s*([\d.]+)`. Nhờ đội phát triển viết. |
| Số không có dấu chấm, ví dụ `+003450` là 34,50 kg | Kiểu tương ứng + **Số chữ số thập phân = 2** | |

4. Bấm gửi lại vài lần với các vật khác nhau. Khi số MES đọc khớp số trên màn cân ở mọi lần là xong.

> MES **không đoán số**. Chuỗi không đọc được sẽ hiện "PARSE_ERROR" trong chuỗi gốc và không tạo cuộn.

### Bước 5 — Chạy thử với lệnh sản xuất
1. Trên tablet: **Cân cuộn** → chọn trạm → chọn lệnh "Đang sản xuất", máy và công nhân → **Gắn**.
2. Cân một cuộn và bấm gửi. Tablet phải bíp và hiện số kg cỡ lớn, mã cuộn dạng `<LSX>_1_xxx`.
3. Mở lệnh đó ở **Lệnh sản xuất**. Dòng mới có nhãn **"Cân"** cạnh mã cuộn, trạng thái "Chờ".
4. Thử bấm khi trạm chưa gắn lệnh: gói vào danh sách **Lần cân cần xử lý**, để tổ trưởng gán vào lệnh hoặc bỏ qua.
5. Xong ca hoặc đổi lệnh: bấm **Nhả** trên tablet. Lệnh bị Hủy hoặc đã Kết thúc thì trạm tự nhả ở lần cân kế tiếp.

## 4. Gói bị từ chối: vì sao và xử lý thế nào

| Lý do | Xử lý |
|---|---|
| Cân chưa ổn định (cờ `US`) | Chờ số đứng rồi bấm lại. Hoặc tổ trưởng gán tay lần cân đó nếu số đúng. |
| Dưới mức tối thiểu | Thường do bấm nhầm khi cân trống. Bỏ qua trong "Lần cân cần xử lý". |
| Vượt 150% SL lệnh | Kiểm tra lệnh. Nếu đúng thì sửa SL lệnh trước, rồi gán lại lần cân. |
| Lệnh chưa xuất NVL / máy đang Bảo trì | Xử lý như khi gõ tay, rồi gán lại lần cân. |

## 5. Lưu ý an toàn
- Khóa thiết bị giống mật khẩu: không dán lên cân, không gửi qua nhóm chat. Nghi bị lộ thì cấp khóa mới ngay.
- Chỉ dùng địa chỉ **https://**.
- Cân giả lập `backend/scripts/scale-sim.js` chỉ dùng để thử trên máy phát triển. Không chạy vào MES thật.
