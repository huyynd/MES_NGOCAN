# 05 — Trả lời các điểm "Cần xác nhận lại" và cập nhật phần chốt lệnh

> Đọc mã nguồn nhánh `main` trên máy (`e8e6f49`), ngày 2026-12-02. Viết tắt `PC` = `backend/src/modules/production/productionController.js`, `CC` = `backend/src/modules/production/closingController.js`, `LIB/` = `backend/src/core/lib/`, `S:` = `backend/migrations/schema_consolidated.sql`.

## 1. Trả lời 9 điểm ở File 04 §4

| # | Câu hỏi | Kết luận | Bằng chứng |
|---|---|---|---|
| 1 | Chuyển tay LSX sang 'Hoàn thành' có kiểm sản lượng không | **Không cho chuyển tay.** API trả 400 và bảo người dùng hoàn thành từng dòng phân công. Lệnh chỉ thành 'Hoàn thành' qua `recomputeOrder`, và chỉ khi `canComplete` đạt | `PC:603-605`, `PC:363` |
| 2 | Hàm nào đặt trạng thái giao hàng của đơn | 'Mới'→'Đang sản xuất': khi lên kế hoạch. 'Đang sản xuất'↔'Hoàn thành sản xuất': `orderStatus.js`. 'Chuyển hàng 1 phần'/'Hoàn thành': `updateOrderStatusAfterDelivery` sau giao/trả. **'Đang vận chuyển' không có hàm nào đặt**, chỉ có trong danh sách hợp lệ, màu badge và có thể chọn tay qua `PUT /sales-orders/:id` | `planningController.js:226`; `LIB/orderStatus.js:24-31`; `deliveryController.js:231-249`; `salesOrderController.js:10`, `:248-254`; `src/modules/sales/Orders.jsx:21` |
| 3 | Phiếu giao mới bắt đầu từ trạng thái nào | **Luôn 'Bản nháp'**, gán cứng trong INSERT, không rơi vào mặc định của cột | `deliveryController.js:356-357`, chuyển trạng thái `:49-52` |
| 4 | Phế theo ngày (`daily_scrap_*`) có trừ kho không | **Có ghi kho, nhưng là NHẬP vào kho phế** (chênh lệch so với lần lưu trước), qua `applyStock`. Không có vị trí kho phế thì chặn lưu. Không trừ kho TP/BTP | `scrapController.js:148-161` |
| 5 | Báo cáo kho dùng `quantity` hay `delta` | Báo cáo tồn **không đọc `inventory_transactions`**, mà cộng `inventory_stock.quantity` (qua `VISIBLE_STOCK`). Sổ giao dịch chỉ dùng cho màn lịch sử | `reportController.js:38-43`, `:64-73`; `inventoryController.js:309-316` |
| 6 | Web có tự dựng `spec_key` không | **Hiện không.** Web nhận `spec_key` từ backend, chỉ đảo Rộng/Dài khi hiển thị (`specKeyLabel`). **Nhưng** `src/specs.js:26` vẫn export `buildSpecKey` theo thứ tự web (Rộng trước Dài), **khác** backend. Hàm này chưa ai gọi, nhưng ai dùng sau này sẽ ra khóa sai mà không báo lỗi | `src/specs.js:3-9`, `:26-33`; `LIB/specs.js:3`, `:59-62`; grep `buildSpecKey` trong `src/` chỉ có 1 dòng định nghĩa |
| 7 | Nhánh mobile-hr / kiosk | Có code backend đầy đủ trên nhánh `mobile-hr` (chấm công, nghỉ phép, kiosk, `team.route.js`, ảnh chấm công). Nhánh **lệch `main` 21 commit, đi trước 37 commit**, commit cuối 2026-11-27. `main` chưa có, nên app mobile bản hiện tại gọi các API này sẽ 404. Màn chat: không thấy route backend tương ứng trên cả hai nhánh (**Cần xác nhận lại**) | `git rev-list --left-right --count main...mobile-hr` = `21 37`; `git ls-tree mobile-hr backend/src/modules/hr/`; `mobile/src/screens/chat` |
| 8 | `gen_code_trg` có chống trùng mã khi chèn đồng thời | **Có.** Bản mới khóa theo tên bảng bằng `pg_advisory_xact_lock`, tự nhả khi kết thúc transaction. Phụ: bảng `roles` và `locations` cùng tiền tố mã 'VT' (khác bảng nên không trùng khóa, nhưng dễ nhầm) | `S:2502-2520`; `S:1652`, `S:1680` |
| 9 | Các index đề xuất | Chưa kiểm được. Chuyển sang File 08 (chạy `EXPLAIN` trên DB `mes` ở máy) | — |

## 2. Cập nhật phần chốt lệnh cuối tháng (mục 41–42)

### 2.1 Thành phần

| Thành phần | Vai trò | Vị trí |
|---|---|---|
| `app_settings_log` | Ghi ai đổi cài đặt nào, giá trị cũ/mới | `settingsController.js:39`, `:54-57` |
| `production_closing_periods` / `_reviews` | Kỳ chốt theo tháng và kết quả duyệt từng lệnh (kèm snapshot) | `LIB/monthClose.js:83-113` |
| `production_material_losses` | Ghi hao hụt NVL khi đóng lệnh | `CC:485` |
| `sales_order_close_log` | Lịch sử đóng / hủy đóng **đơn hàng** | `salesOrderController.js:412` |
| Cột `close_reason`, `close_note`, `closed_by*`, `closed_at` | Đánh dấu lệnh/đơn đã đóng thủ công | `CC:502`, `salesOrderController.js:408` |
| `LIB/monthClose.js` | Khung ngày được phép đóng, tạo kỳ, ghi duyệt | `monthClose.js:33-113` |
| `LIB/orderStatus.js` | Tính trạng thái đơn theo sản xuất, chỉ đè các trạng thái tự động | `orderStatus.js:24-31` |
| Guard `close_reason` trong `recomputeOrder` | Lệnh đã đóng tay thì không tự đổi trạng thái | `PC:371-375` |
| 10 API mới | 8 API sản xuất + 2 API đơn hàng (đóng / hủy đóng) | `production.route.js:43-51`; `salesOrder.route.js:29-30` |

### 2.2 Phân quyền
- **Cả 10 API đều kiểm quyền ở backend.** 8 API sản xuất gọi `denyNoPerm` (quyền `production:close_period`) ở đầu hàm (`CC:56, 208, 246, 262, 279, 346, 384, 537`). API đóng/hủy đóng đơn hàng cũng kiểm `close_period` (`salesOrderController.js:367`, `:439`).
- Hao hụt vượt ngưỡng cần thêm quyền `approve_material_loss` (hoặc admin) (`CC:457`).
- Route không dùng `requirePerm` mà kiểm trong controller (`production.route.js:40-41`). Đúng, nhưng ai thêm API mới vào nhóm này dễ quên dòng `denyNoPerm`. Nên có test phân quyền cho cả nhóm (File 06).

### 2.3 Đóng lệnh: tính đúng khi chạy đồng thời
- Đóng lệnh chạy trong một transaction, kiểm khung ngày, khóa phiếu xuất rồi mới khóa lệnh, cùng thứ tự với tạo phiếu trả nên tránh deadlock (`CC:400-410`).
- Chặn khi còn dòng phân công đang chạy (`CC:414-415`).
- Đơn đã đóng thì chặn giao thêm và chặn sửa ở API (`deliveryController.js:252-260`, `salesOrderController.js:262-270`).

### 2.4 Rủi ro 4 "Thiếu audit log": đánh giá lại
Rủi ro này **đã giảm một phần**:
- Đã có lịch sử cho: đổi cài đặt, đóng/hủy đóng đơn hàng, hao hụt NVL, kết quả duyệt theo kỳ.
- **Còn thiếu:**
  - **Hủy hoàn thành lệnh sản xuất xóa trắng người đóng.** Hàm `reopen` gán `closed_by`, `closed_by_name`, `closed_at` về NULL (`CC:559-560`). Không có bảng log riêng cho lệnh như `sales_order_close_log`, nên sau khi hủy đóng không còn biết ai đã đóng lệnh. Bản ghi duyệt của **tháng hiện tại** cũng bị xóa (DELETE thật) khi hủy đóng (`CC:565`, `monthClose.js:113-119`). Chỉ các tháng cũ còn giữ. Kết quả: đóng rồi hủy đóng trong cùng tháng thì không còn dấu vết nào.
  - Vẫn chưa có log chung cho đổi trạng thái lệnh, đổi quyền/role, sửa tiền trên phiếu.

Mức độ mới: **Trung bình** (trước đây là Cao).

## 3. Phát hiện mới trong đợt này
1. Trạng thái **'Đang vận chuyển'** không có luồng tự động. Chỉ đặt được bằng tay, và lần giao/trả kế tiếp sẽ ghi đè thành 'Chuyển hàng 1 phần'/'Hoàn thành'. Đề xuất: bỏ khỏi danh sách hoặc gắn vào một bước cụ thể (chủ dự án quyết).
2. `buildSpecKey` phía web (`src/specs.js:26`) sai thứ tự so với backend nhưng không ai dùng. Đề xuất: xóa hàm, hoặc cho web dùng chung một nguồn với backend. Đây là phần của rủi ro 6.
3. Hủy đóng lệnh sản xuất làm mất dấu người đóng (§2.4).
4. App mobile trên `main` gọi API HR/kiosk chưa có trên `main`, vì code còn nằm ở nhánh `mobile-hr`.

## 4. Còn cần xác nhận
- Màn chat trên mobile dùng backend nào.
- Index: để File 08 xử lý.
