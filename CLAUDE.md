# Project MES — Bao Bì Ngọc An Thư

Hệ thống MES cho nhà máy bao bì nhựa (thổi màng → cắt túi): đơn hàng/kinh doanh, sản xuất, tồn kho, kỹ thuật (BOM/specs), tái chế, master data, báo cáo giám đốc.

> **Trả lời tiếng Việt.** Người dùng là chủ dự án, không phải dev chuyên sâu: giải thích rõ, ít thuật ngữ.
> Kết quả audit 12/2026 nằm ở `docs/audit/01`–`09`. Đọc file liên quan trước khi sửa vùng đó.

## Stack và lệnh chạy

- **Frontend:** React 18 + react-router, Vite 5 (port 5173), Tailwind 3, recharts, react-hot-toast.
  - Entry: `src/main.jsx` → `MesApp.jsx` (ở gốc repo, khoảng 1.400 dòng) + `src/modules/`.
  - Lệnh: `npm run dev` · `npm run build`. **Chưa có lint, chưa có test web.**
- **Backend:** Express 4 + node-pg (port 4000). Entry `backend/server.js`.
  - Lệnh: `cd backend && npm run dev` · `npm start` · `npm run migrate`.
- **DB:** PostgreSQL, DB `mes`. Thông tin kết nối ở `backend/.env` (gitignored). Không ghi mật khẩu, kể cả mật khẩu đăng nhập app, vào code, log hay file commit.
- **Test backend** (chưa có `npm test`):
  `cd backend && node --test --test-concurrency=1 tests/*.test.js`
  - Chạy trên DB riêng `mes_test_*`. Helper chặn tên DB khác (`tests/helpers/db.js`).
  - Chạy 1 file: `node --test tests/<tên>.test.js`.
  - Hiện có 48 lỗi đã biết trên `main` (test HR, test lạc hậu, DB test bẩn; xem `docs/audit/07`). Không coi đó là lỗi do mình gây ra, nhưng **không để tăng thêm lỗi**.
- **Mobile:** repo riêng `xone184/MES_Mobile` (Expo + React Native + TS). Thư mục `/mobile/` bị gitignore. Chấm công/kiosk/ghi cuộn nhanh của mobile cần code ở nhánh `mobile-hr`, chưa có trên `main`.

## Cấu trúc

7 nhóm nghiệp vụ dùng chung cho backend và frontend: `auth · sales · production · inventory · engineering · masterData · recycling` (+ `reports` ở web).
- Backend: `backend/src/modules/<nhóm>/` gồm `*.route.js` + `*Controller.js`. Lõi ở `backend/src/core/` và `core/lib/`.
- Frontend: `src/modules/<nhóm>/`. Component dùng chung ở `src/components.jsx` (`Modal`, `useDialog`, `DataTable`, `SearchSelect`, `Pagination`, `LoadError`…).
- Lỗi async: `core/asyncErrors.js` (nạp đầu `server.js`) đưa Promise reject về error handler → 500. Vẫn viết `try/catch/finally { client.release() }`.

## Một định nghĩa cho một quy tắc (bắt buộc dùng, không tự viết lại)

| Việc | Chỉ dùng |
|---|---|
| Thay đổi tồn kho | `applyStock()` trong `core/lib/stock.js`. Không UPDATE tồn trực tiếp. Lỗi thiếu tồn → `if (stockErrorResponse(res, err)) return;` |
| Quyền xem / ghi tiền | `canViewAmounts(req, app)` / `canEditAmounts(req, app)` trong `core/lib/money.js` |
| "Phiếu giao tính tiền" | `PAYABLE_NOTE_STATUSES` hoặc `moneyNoteFilter(alias)`. Không tự viết `<> 'Đã hủy'` |
| Tổng phải thu / đã thu / còn nợ | `receivableTotals()` trong `core/lib/receivables.js` |
| Phân bổ phiếu thu | `allocateCustomer` / `rebuildCustomer` (FIFO phiếu cũ nhất trước) |
| Khóa thông số `spec_key` | `buildSpecKey` **của backend** (`core/lib/specs.js`). Thứ tự: Số lớp, Chiều dài, Chiều ngang (Rộng), Độ dày, Màu sắc. Specs rỗng = `'\|\|\|\|'`. **Không dùng `buildSpecKey` ở `src/specs.js`** (sai thứ tự, chưa ai gọi) |
| Trạng thái đơn theo sản xuất | `core/lib/orderStatus.js`. Theo giao hàng: `updateOrderStatusAfterDelivery` |
| Lệnh/đơn đã đóng tay | Mọi đường tự đổi trạng thái phải tôn trọng `close_reason IS NOT NULL` |
| Khung ngày chốt lệnh | `core/lib/monthClose.js` (`assertCloseWindow`) |
| Ngưỡng, tỷ lệ, thông tin công ty | `app_settings` qua `core/lib/settings.js`. Không gõ cứng giá trị mới |

Sửa một quy tắc thì grep **hết** nơi dùng và mọi cửa vào (web, mobile, import, API).

## Phân quyền và bảo mật (từ audit 06)

- **Mọi route ghi phải kiểm quyền ở backend**: `requirePerm` / `requireAnyPerm` ở route, hoặc kiểm ngay đầu controller (`denyNoPerm`, `canEditAmounts`, chỉ-Admin). Ẩn nút ở web không thay cho kiểm backend.
- Route mới **không được** chỉ dựa vào `requireAuth`. Route đọc dữ liệu nhạy cảm (tiền, báo cáo, thông tin khách/nhân viên) phải có quyền xem.
- **Phạm vi dữ liệu** (`core/dataScope.js`) hiện chỉ áp ở 4 chỗ, và lỗi thì mở hết (fail-open). Đây là lỗ hổng đã biết. **Chưa chốt** cách sửa: không tự đổi hành vi, hỏi chủ dự án. Khi viết code mới, **không** dùng thêm mẫu `1=1` hay ghép chuỗi `escapeSql`.
- SQL luôn dùng tham số `$1, $2…`. Tên cột/bảng động phải lấy từ whitelist trong code.
- Không trả `pin_hash`, mật khẩu, token. Thông tin liên hệ khách đi qua `hideCustomerContact`.
- Tệp upload: chỉ nhận loại tệp trong whitelist. Không mở `text/html` / `image/svg+xml` dạng dataURL.

## CSDL, transaction, chốt lệnh

- Mọi thay đổi schema đi qua migration (`backend/migrations/`). Phần POST-MIGRATION phải **chạy lại được nhiều lần** (`IF NOT EXISTS`, `ON CONFLICT`…). Phải chịu được dữ liệu cũ xấu.
- Thao tác ghi nhiều bảng: một transaction, kiểm điều kiện **sau khi** `FOR UPDATE`. Thứ tự khóa trong luồng NVL/đóng lệnh: **phiếu xuất → lệnh** (tránh deadlock).
- Đã biết còn chỗ ghi ngoài transaction: `PUT /production-orders/:id` và `remove` LSX (`docs/audit/04` rủi ro 7). Sửa vùng này thì gom vào transaction.
- Không DROP/TRUNCATE/DELETE không WHERE. Không chạy test, script hay backend nối vào PRD. Cần số liệu PRD thì đưa câu SELECT cho chủ dự án tự chạy.
- **Chốt lệnh cuối tháng** (`closingController.js`): giữ cổng quyền `close_period` (+ `approve_material_loss` khi hao hụt vượt ngưỡng), khung ngày, chặn khi còn dòng đang chạy. Hủy đóng lệnh hiện **xóa dấu vết** người đóng và kết quả duyệt trong tháng. Chưa chốt có thêm log hay không: hỏi trước khi đổi.
- **Audit log:** đã có `app_settings_log`, `sales_order_close_log`, `production_material_losses`, `production_closing_reviews`. Thao tác mới chạm tiền, trạng thái, quyền thì phải ghi được ai làm, lúc nào.
- Nghiệp vụ cũ cần giữ: tồn không âm (có `CHECK (quantity >= 0)`); phiếu giao mới luôn 'Bản nháp' (state machine `DN_TRANSITIONS`); giao vượt chỉ cảnh báo; lệnh 'Hoàn thành' không sửa SP/SL; đã `posted_qty > 0` thì không đổi sản phẩm; không đặt tay lệnh sang 'Hoàn thành'; import từng dòng dùng SAVEPOINT.
- Chặn tạm ở công đoạn Cắt (`productionController.js:257`, thiếu cuộn vẫn nhập TP): **chưa chốt**, không tự đổi.

## Hiệu năng (từ audit 08)

- Danh sách mới phải phân trang phía server (mặc định có `LIMIT`). Không thêm danh sách trả toàn bộ bảng.
- Không gọi query trong vòng lặp ở đường **đọc**. Gom bằng `= ANY($1)` hoặc JOIN.
- Lọc theo ngày dạng khoảng (`created_at >= $1 AND created_at < $2`). Không ép kiểu cột trong WHERE.
- Thêm index qua migration, và kiểm trước bằng `EXPLAIN`. Đã có 14 nhóm index trùng: không tạo thêm bản trùng.
- Web: màn mới nên nạp bằng `React.lazy`. Thư viện nặng (`xlsx`) nạp khi cần.

## Ranh giới kiến trúc: Core và Custom

- **Cấm** viết thêm logic riêng của khách hiện tại vào tầng lõi (`core/`, `applyStock`, `dataScope`, `genericCrud`…). Đã có sẵn những thứ gõ cứng sau; không nhân bản thêm: tên công đoạn 'Thổi'/'Cắt', nhà máy 'Nhà máy thổi'/'Nhà máy cắt', ca 'Ca 1..3', bộ 5 thông số, đơn vị kg cho Cắt, thông tin công ty, VAT.
- Giá trị riêng của khách → `app_settings` hoặc bảng cấu hình. Nhãn trạng thái → một nguồn dùng chung, không gõ lại ở nhiều file.
- **File mới không vượt 350 dòng.** File cũ đã quá dài (`productionController.js`, `Production.jsx`, `MesApp.jsx`, `DirectorReport.jsx`, `Orders.jsx`, `PermissionEditor.jsx`…): không làm dài thêm. Phần thêm mới tách ra file riêng.
- Web: hộp thoại dùng `Modal`/`useDialog`; xác nhận xóa/hủy không dùng `window.confirm`/`alert` cho code mới; bảng danh sách dùng `DataTable`; màu lấy từ Tailwind / `src/ui.js`.

## Quy trình làm việc (Spec-Driven)

1. **Đọc trước:** spec trong `docs/specs/` (nếu có) và file audit liên quan. Thay đổi chạm nghiệp vụ, DB hay phân quyền mà chưa có spec thì viết spec ngắn trước.
2. **Trình bày kế hoạch và chờ xác nhận**, trừ khi là sửa nhỏ, rõ ràng, trong một file. Kế hoạch gồm: file bị tác động, thay đổi DB, rủi ro, cách kiểm, cách rollback.
3. **TDD:** viết test thất bại trước (bug fix: test tái hiện bug), rồi code tối thiểu cho pass.
4. **Không tự chọn giá trị nghiệp vụ** (mã, ngưỡng, tỷ lệ, quyền theo role). Hỏi chủ dự án. Điều đã chốt thì không đề xuất lại.
5. **Git:** không commit/push nếu chưa được yêu cầu. Không `--force`, `--no-verify`, `reset --hard`. `.gitignore` đang bỏ qua `*.test.js` và `docs/ai/`: commit test là việc **chưa chốt**, hỏi trước.

## Definition of Done

Chỉ báo "xong" khi đủ:
- [ ] Test liên quan đã chạy và **pass** (dán lệnh và kết quả). Số lỗi của cả bộ không tăng so với trước khi sửa.
- [ ] Thay đổi API: đã gọi thử, gồm trường hợp **không có quyền → 403**.
- [ ] Thay đổi DB: migration chạy được 2 lần liên tiếp trên DB test.
- [ ] Thay đổi web: `npm run build` thành công.
- [ ] Không còn `console.log` debug, không lộ secret.
- [ ] Đã tick task trong plan / spec tương ứng.
Lỗi thì báo thật kèm output. Bỏ bước nào thì nói rõ.

## Tiết kiệm token

- Mỗi việc một phiên; xong thì `/clear`.
- File lớn: đọc đúng đoạn (offset/limit). Không đọc lại file vừa sửa.
- Chỉ dùng model và tính năng trong gói Pro. Hạn chế mở subagent.
