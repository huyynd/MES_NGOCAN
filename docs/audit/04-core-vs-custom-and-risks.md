# 04 — Phân loại Core / Đặc thù, đối chiếu khung MES & Top 10 rủi ro

> Tổng hợp từ File 01–03 và một số file đọc thêm. Viết tắt `PC` = `backend/src/modules/production/productionController.js`, `MG` = `materialGate.js`, `LIB/` = `backend/src/core/lib/`.
> Khách hàng hiện tại: nhà máy **bao bì nhựa (thổi màng → cắt túi)**. Đây là nhận định rút từ code (công đoạn 'Thổi'/'Cắt', cuộn PE, đơn vị kg), không phải từ tài liệu hợp đồng.

## 1. Bảng phân loại tính năng / quy tắc

**Ký hiệu:** **Core** = nghiệp vụ chuẩn, tái sử dụng được. **Custom** = viết riêng cho khách hiện tại. **Core\*** = khung là core nhưng đang nhúng giá trị riêng của khách, cần tách ra cấu hình.

| Tính năng / Quy tắc | Phân loại | Lý do / Giá trị đặc thù | Vị trí |
|---|---|---|---|
| Xác thực JWT, thu hồi phiên, khóa khi đăng nhập sai | Core | Không phụ thuộc ngành | `authController.js:66-127` |
| Vai trò kế thừa + quyền theo app/hành động, kiểm ở backend | Core | | `requireAuth.js`, `roleController.js` |
| Phạm vi dữ liệu theo nhà máy (`dataScope`) | Core\* | So theo **tên nhà máy** dạng chuỗi. Kiểu CUSTOM chưa làm xong | `backend/src/core/dataScope.js:46-51`, `src/productionDefaults.js:8` |
| CRUD danh mục dùng chung (`makeCrud`), sinh mã bằng trigger | Core | Tiền tố mã (KH, LSX, PG...) là quy ước tiếng Việt, nên đưa vào cấu hình | `genericCrud.js:19`, schema S:1624-1708 |
| Kho → Khu vực → Vị trí, cờ cho phép nhập/xuất/chuyển | Core | | `LIB/stock.js:37-64` |
| Một cửa thay đổi tồn `applyStock`, cấm tồn âm, sổ giao dịch có `delta` | Core | Thiết kế tốt, nên giữ | `LIB/stock.js:1-7` |
| Loại kho 'NVL','BTP','TP','Phế liệu' gõ cứng trong CHECK, chọn kho nhập theo loại (`locOf(client,'BTP')`) | Core\* | Mô hình 3 tầng NVL/BTP/TP chung cho ngành, nhưng hiện mỗi loại chỉ dùng **một kho** | schema S:2201, `PC:183`, `PC:212` |
| Đơn hàng → Kế hoạch → LSX, nhóm theo `product_id + spec_key` | Core | | `planningController.js:129-197` |
| **Công đoạn cố định 'Thổi' → 'Cắt'**, CHECK trong DB, mặc định luôn tạo cả hai | **Custom** | Quy trình riêng của ngành màng/bao bì. Bảng `tech_processes`/`process_steps` có nhưng **không được dùng** để sinh công đoạn | schema S:552, `src/productionDefaults.js:4-6` |
| `postTaskStock`: Thổi nhập cuộn BTP; Cắt trừ cuộn BTP và nhập bao bì TP; công đoạn khác không ghi kho | **Custom** | Logic kho gắn chặt với tên công đoạn | `PC:210-320` |
| "Công đoạn cuối" (SP thành phẩm thì luôn là 'Cắt') | **Custom** | Nên thay bằng "bước cuối của routing" | `LIB/finalStage.js` |
| Tồn theo **cuộn** (`inventory_rolls`, stage 1/2, mã cuộn, bộ đếm) | Core\* | Theo dõi theo đơn vị đóng gói (cuộn/pallet) là nhu cầu chung, nhưng `stage IN (1,2)` gắn với Thổi/Cắt | schema S:2820-2868, `LIB/rolls.js` |
| **Bộ 5 thông số SP**: Số lớp, Chiều ngang (Rộng), Chiều dài, Độ dày (dem/cem/zem), Màu sắc → `spec_key` | **Custom** | Danh sách thông số viết cứng ở **2 nơi** (web và backend). Lưu song song với các cột cũ `attr_size/thickness/color` | `src/specs.js:3-9`, `LIB/specs.js:3`, `:59-62` |
| Đơn vị kg/GRAM bắt buộc cho Cắt và trần NVL | **Custom** | "công đoạn Cắt chỉ hỗ trợ đơn vị kg" | `PC:242`, `MG:197-201` |
| Cổng NVL "xuất ngay khi yêu cầu" (QT1–QT5), backflush theo định mức, trần NVL 105%, thiếu SL 2% | Core\* | Cơ chế là core (kiểm soát cấp phát). Các ngưỡng đã nằm trong `app_settings` (tốt). Nhưng còn 2 luồng song song theo cờ `nvl_strict` | `MG`, `LIB/settings.js:12-14` |
| Phiếu xuất/đảo/hủy, FIFO lô | Core | | `inventoryController.js:425-600`, `LIB/slipIssue.js` |
| Phế phẩm **theo công nhân + ngày** (`daily_scrap_*`), khóa unique theo tên | Custom | Cách ghi nhận riêng của xưởng, tách khỏi phế theo công đoạn | `scrapController.js`, schema S:2187 |
| Tái chế phế liệu (cân → cuộn PE → nhập lại), mã `PE-` | **Custom** | Riêng ngành nhựa | `recyclingController.js` |
| Phiếu giao, trả hàng, phiếu thu, phân bổ FIFO, nợ đầu kỳ, hạn mức nợ | Core (nhưng **ngoài phạm vi MES**) | Đây là nghiệp vụ ERP/kế toán phải thu. Bán MES cho khách đã có ERP thì sẽ trùng chức năng | `deliveryController.js`, `LIB/receivables.js`, `LIB/money.js` |
| VAT 8% mặc định, `has_vat` | Custom | Thuế suất theo thời điểm/khách | `LIB/settings.js:6`, schema S:2490 |
| **Thông tin công ty in trên phiếu** (tên, MST, địa chỉ, SĐT, ngân hàng, email) **viết cứng làm giá trị mặc định** | **Custom** | Dữ liệu định danh của khách hiện tại nằm trong source | `LIB/settings.js:19-24` |
| Domain frontend trong CORS mặc định | Custom | | `backend/app.js:26` |
| Ca 'Ca 1','Ca 2','Ca 3' trong CHECK của LSX | Custom | Trùng chức năng với bảng `shifts` | schema S:523 |
| Nhà máy 'Nhà máy thổi'/'Nhà máy cắt' (CHECK máy, danh sách web, phạm vi dữ liệu) | **Custom** | | schema S:339, `src/productionDefaults.js:8-13` |
| Loại khách 'Khách sỉ'/'Khách lẻ'; BOM 'Định mức NVL'/'Công thức pha màu'; `mix_ratio`, `material_type` | Custom | Pha màu hạt nhựa | schema S:126, S:159 |
| Báo cáo năng suất 8 giờ/ngày, sản lượng dự kiến `capacity_per_hour × 8` | Core\* | Số giờ nên lấy từ ca làm việc | `reportController.js:283`, `:417-418` |
| Báo cáo giám đốc, KPI, kho, nhân viên | Core\* | Nhiều số tính trực tiếp trong controller dài 885 dòng | `reportController.js` |
| In tem QR, tra cứu xuất xứ theo mã công đoạn | Core | | `QrLabels.jsx`, `PC:886` |
| Kiosk chấm công, HR (mobile) | Chưa rõ | Backend không có trên `master`. Test `hr.*` có trong `backend/tests` nhưng code tương ứng ở nhánh khác (Cần xác nhận lại) | `mobile/src/api/kiosk.ts:1-3` |
| SQL sửa dữ liệu PRD bằng tay | Custom (vận hành) | Gắn với dữ liệu và mốc giờ của khách | `backend/migrations/manual/*.sql` |

## 2. Đối chiếu khung MES chuẩn

Thang đánh giá: ✅ Có, đạt · 🟡 Có nhưng sơ sài hoặc gắn đặc thù · ❌ Thiếu

| Khối MES chuẩn | Đánh giá | Hiện trạng | Thiếu / sơ sài |
|---|---|---|---|
| **Master Data** | 🟡 | Có SP, BOM, máy, nhân viên, ca, kho/khu/vị trí, khách | Routing (`tech_processes`) có nhưng **không điều khiển LSX**. Thiếu: đơn vị quy đổi (UoM), mã lỗi, trạm/line, nhà cung cấp, phiên bản BOM/routing |
| **Điều độ WO** | 🟡 | Kế hoạch từ đơn, Gantt, xếp máy/ngày/ca, cảnh báo trùng lịch, máy bảo trì bị chặn | Không có lập lịch theo năng lực (finite capacity), không có thứ tự ưu tiên tự động. Ca gõ cứng 'Ca 1–3'. Chuyển trạng thái tay quá lỏng (Chờ duyệt → Hoàn thành) |
| **Thực thi WIP** | 🟡 | Task theo công đoạn, ghi SL thực/phế, quét QR, hoàn thành/hủy hoàn thành, nhập kho theo sự kiện | Chỉ hai công đoạn Thổi/Cắt. Không có start/stop theo thời gian thực, không ghi thời gian chạy máy, không có WIP giữa các trạm ngoài kho BTP |
| **QC / QMS** | ❌ | Chỉ có số lượng phế (`scrap_qty`, `daily_scrap_items`) | Không có kế hoạch kiểm, IQC/IPQC/OQC, kết quả đo, mã lỗi, NCR/CAPA, giữ hàng (hold). Cờ `is_pqc_required`/`require_qc` chỉ được lưu, **không ai dùng** (grep chỉ ra `productController.js` và `masterData.route.js:90`) |
| **Truy xuất Lô/Serial** | 🟡 | `lot_code = order_code`, mã cuộn, `production_roll_usage` nối cuộn BTP → task Cắt, trả hàng trỏ về giao dịch gốc, màn Truy xuất lô | `tracking_type = 'Theo serial'` có trong CHECK nhưng chưa thấy luồng serial. Lô NVL từ nhà cung cấp chưa được nối vào LSX theo genealogy đầy đủ. Bỏ chặn thiếu cuộn (E1) làm đứt chuỗi truy xuất |
| **OEE / Thiết bị** | ❌ | Máy có `capacity_per_hour`, `expected_lifespan_hours`, trạng thái Bảo trì | Không ghi downtime, lý do dừng, chu kỳ chuẩn, nên không tính được OEE. Không có bảo trì (PM), không kết nối PLC/IoT |
| **Vật tư xưởng** | ✅/🟡 | Cổng NVL, yêu cầu → xuất FIFO, trả NVL, backflush định mức, trần NVL | Hai luồng song song (`nvl_strict`). Chưa có kitting/cấp phát theo trạm. Định mức tiêu hao tuyến tính theo SL |
| **Audit Trail** | ❌ | Chỉ có `created_by`/`created_by_name` trên một số phiếu và giao dịch kho, `updated_at` do trigger | Không có bảng nhật ký thay đổi (ai, sửa gì, giá trị cũ → mới) cho LSX, đơn, danh mục, quyền. File SQL sửa tay còn tắt trigger `updated_at` |

**Ngoài phạm vi MES nhưng đang có:** bán hàng, giao hàng, công nợ, phiếu thu. Khi thương mại hóa nên tách thành một **module tùy chọn** hoặc thay bằng tích hợp ERP.

## 3. Top 10 rủi ro kỹ thuật

| # | Rủi ro | Bằng chứng | Tác động | Hướng xử lý gợi ý |
|---|---|---|---|---|
| 1 | **Logic đặc thù trộn vào core.** Tên công đoạn 'Thổi'/'Cắt', nhà máy, thông số 5 trường, đơn vị kg nằm trong CHECK DB, controller kho và web | schema S:339, S:523, S:552; `PC:210-320`; `LIB/finalStage.js`; `src/productionDefaults.js`; 37 chỗ gõ cứng `'Thổi'`/`'Cắt'`/`'Ca n'` trong backend (grep) | Không bán được cho nhà máy khác nếu không sửa code lõi | Routing cấu hình được (bước → hành vi kho), danh mục thông số động, enum thành bảng tra |
| 2 | **Bỏ chặn tạm: Cắt khi thiếu cuộn** vẫn nhập đủ TP | `PC:257-261` | Sổ kho lệch, đứt truy xuất, hàng "không có nguồn" | Chốt quy tắc với chủ dự án, đưa thành cấu hình (chặn / cho phép + ghi ngoại lệ) |
| 3 | **File quá dài, khó cho người và AI** | `PC` 1.696 dòng; `Production.jsx` 1.473; `MesApp.jsx` 1.399 (chứa luôn màn Sản phẩm); `DirectorReport.jsx` 1.182; `PermissionEditor.jsx` 1.132; `Orders.jsx` 1.118; `reportController.js` 885 | Sửa một chỗ dễ vỡ chỗ khác. AI đọc thiếu ngữ cảnh | Tách `PC` thành order / task / material / stock-posting service. Tách màn Sản phẩm khỏi `MesApp.jsx` |
| 4 | **Thiếu audit log** | Không có bảng audit (File 02 §1.6) | Không truy được ai đổi trạng thái lệnh, quyền hay số tiền. Yếu cho khách cần ISO hoặc kiểm toán | Bảng `audit_log` + ghi tại `requestContext` / trigger |
| 5 | **Phân quyền dữ liệu có lỗ hổng.** CUSTOM fallback `1=1`; ghép chuỗi SQL bằng `escapeSql`; đọc danh mục để mở cho mọi tài khoản | `backend/src/core/dataScope.js:46-51`; `masterData.route.js` (chú thích "Đọc: mặc định để mở") | Lộ dữ liệu giữa nhà máy/tổ, nguy cơ injection | Chặn mặc định (deny), dùng tham số `$n`, test phân quyền |
| 6 | **Nhiều nguồn sự thật cho cùng một số.** Thông số (`attr_*` và `specs`/`spec_key`); tồn ở 3 nơi (stock, rolls, transactions); phế ở 2 nơi; `paid_amount` lưu dư; thứ tự `SPEC_NAMES` **khác nhau giữa web và backend** ('Rộng' và 'Dài' đổi chỗ), phải bù bằng `specKeyValues` | `src/specs.js:3-9` vs `LIB/specs.js:3`, `:62`; `backend/scripts/verify_stock.js`; `manual/2026-10-21_2_chay-sua.sql` | Báo cáo lệch, phải vá dữ liệu PRD bằng tay (đã xảy ra). Cần xác nhận lại web có tự dựng `spec_key` để so với backend không | Một định nghĩa thông số dùng chung, bỏ cột cũ, job đối soát |
| 7 | **Chưa đủ transaction và khóa ở một số đường ghi.** `PUT /production-orders/:id` có nhánh UPDATE ngoài transaction, kiểm trạng thái trước khi khóa; `remove` LSX đọc-rồi-xóa rời rạc | `PC:519`, `:591`, `:680`, `:789-807` | Hai người thao tác cùng lúc có thể vượt qua chốt chặn | Gom vào transaction + `FOR UPDATE`, viết test race (đã có mẫu `nvl.request.race.test.js`) |
| 8 | **Test tự động chưa thành quy trình.** 56 file test nằm trong `backend/tests/` **chưa commit**; `backend/package.json` **không có script `test`**; frontend không có test; còn script lẻ `backend/test_*.js` ở gốc. Có test `hr.*` cho code không có trên `master` | `git status`, `backend/package.json` | Không có lưới an toàn khi tái cấu trúc, không có CI | Commit test, thêm `npm test`, CI chạy trên DB test |
| 9 | **Migration không có phiên bản + vá PRD bằng SQL tay.** Một file schema gộp, nhận biết "DB mới" bằng sự tồn tại của bảng `products`; SQL tay tắt trigger, gắn mốc giờ cụ thể; ràng buộc `NOT VALID` | `backend/scripts/migrate.js:24-30`; `manual/2026-11-13_2_chay-sua.sql:4-12`; schema S:2885 | Khó triển khai nhiều khách (mỗi DB ở một trạng thái khác nhau), khó quay lui | Công cụ migration có đánh số (node-pg-migrate/Knex…), tách seed và dữ liệu khách |
| 10 | **Cấu hình và triển khai gắn với một khách (single-tenant).** Thông tin công ty, VAT, domain CORS viết cứng; tài khoản `admin` mật khẩu mặc định tạo khi khởi động; tệp đính kèm lưu base64 trong DB; dependency thừa (`@supabase/*`, `pdf-parse`); `xlsx` 0.18.5 cũ ở web; rác ở thư mục gốc (`Backup_supabase.zip`, file Excel đơn hàng, `fix_planning.cjs`...) | `LIB/settings.js:19-24`; `backend/app.js:26`; `authController.js:197-206`; schema S:432; `package.json` | Rủi ro bảo mật khi cài cho khách mới, lộ dữ liệu khách cũ trong repo, DB phình to | Cấu hình theo tenant / biến môi trường, bắt đổi mật khẩu lần đầu, lưu tệp ra object storage, dọn repo |

**Rủi ro phụ, nên theo dõi:**
- Chưa có QC/QMS và OEE (§2).
- Trạng thái lưu bằng chuỗi tiếng Việt có dấu, khó đa ngôn ngữ.
- Có khoảng 11 cặp index trùng (File 02 §4.2).
- Mobile gọi các API `/kiosk/*` và `/hr/team` mà backend `master` chưa có.
- Chưa rõ hàm nào đặt các trạng thái giao hàng/thanh toán của đơn hàng (File 03 §2.3).

## 4. Các điểm "Cần xác nhận lại" tổng hợp
1. Nhánh chuyển tay LSX sang 'Hoàn thành' có kiểm sản lượng không (`PC:610`).
2. Hàm nào đặt các trạng thái 'Chuyển hàng 1 phần', 'Đang vận chuyển'... của đơn hàng.
3. Phiếu giao mới luôn bắt đầu từ 'Bản nháp' hay rơi vào giá trị mặc định 'Đã xuất hóa đơn'.
4. Phế phẩm theo ngày (`daily_scrap_*`) có trừ kho không.
5. Báo cáo kho đang dùng cột `quantity` hay `delta` của `inventory_transactions`.
6. Web có tự dựng `spec_key` (theo thứ tự `src/specs.js`) để so với backend không.
7. Trạng thái nhánh mobile-hr / kiosk và các màn chat, nghỉ phép trên mobile.
8. `gen_code_trg` bản mới nhất (S:2506) đã chống trùng mã khi chèn đồng thời chưa.
9. Các index đề xuất thêm: cần kiểm bằng `EXPLAIN` trên dữ liệu thật.
