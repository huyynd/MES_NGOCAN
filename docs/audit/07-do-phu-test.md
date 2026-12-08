# 07 — Độ phủ test

> Nhánh `main` trên máy, ngày 2026-12-02. Đã **chạy thật** bộ test backend trên DB test riêng `mes_test_hr` (localhost). Helper chặn tên DB không theo dạng `mes_test_*` (`backend/tests/helpers/db.js:7-14`), nên không chạm DB `mes` hay PRD.
> Lệnh chạy: `cd backend && node --test --test-concurrency=1 tests/*.test.js` (Node 24). Thời gian khoảng 54 giây.

## 1. Hiện trạng

| Hạng mục | Tình trạng | Bằng chứng |
|---|---|---|
| Test backend | 56 file, khoảng 480 test khai báo, dùng `node:test`, gọi API thật qua server tạm, tự dọn dữ liệu đã tạo | `backend/tests/*.test.js`, `tests/helpers/*.js` |
| Đưa vào git | **Chưa.** Cả thư mục `backend/tests/` là untracked | `git status`: `?? tests/` |
| Lệnh `npm test` | **Không có** | `backend/package.json` (chỉ có `start`, `dev`, `migrate`) |
| Test web (React) | **Không có** file test nào; `package.json` gốc không có script test | `find src -name "*.test.*"` rỗng |
| Test mobile | Không có | |
| CI | Không có `.github/workflows` | |
| Script test lẻ | `backend/test_dot1.js`, `test_dot2.js`, `test_dot3_5.js`, `test_ecc.js`, `test_roll_btp*.js`. Có chặn tên DB `mes_test_*` | `backend/test_dot1.js:3-5` |
| Selenium | Có trong `devDependencies` (`selenium-webdriver`, `chromedriver`), chưa thấy bộ test UI đi kèm (**Cần xác nhận lại**) | `backend/package.json` |

## 2. Kết quả chạy

**Runner đếm 277 test: 229 đạt, 48 lỗi.** Tổng số test khai báo khoảng 480. Phần chênh là các test HR không chạy được trên `main`.

| Nhóm | Số file | Số test | Lỗi | Nguyên nhân chính |
|---|---|---|---|---|
| `hr.*` (chấm công, kiosk, nghỉ phép) | 20 | 265 khai báo; phần lớn **không chạy**, vì file lỗi ngay khi nạp nên chỉ tính 1 lỗi/file | 35 | **Code HR không có trên `main`** (nằm ở nhánh `mobile-hr`, File 05 §1 mục 7). Test `require('../src/modules/hr/...')` không tìm thấy file |
| `employees.pin-hidden` | 1 | 2 | 2 | Kiểm cột `pin_hash` của HR, `main` chưa có |
| `nvl.*` (cổng NVL) | 18 | 107 | 8 | Xem §2.1 |
| `rolls.*` (cuộn) | 7 | 54 | 1 | Trùng mã khách hàng (dữ liệu DB test) |
| `deliveries.*` | 3 | 16 | 1 | Test còn tên công ty cũ |
| `period.*`, `scrap.*`, `roles.*`, `errors.*`, `smoke` | 7 | 35 | 0 | |

### 2.1 Phân tích các lỗi không thuộc HR (13 lỗi)

| Loại | Test | Chi tiết | Kết luận |
|---|---|---|---|
| **Test lạc hậu so với code** | `nvl.gate.run.api.test.js:35`, `:43`, `:53`; `nvl.gate.output.api.test.js:39`, `:47`; `nvl.review1.api.test.js:119` | Câu báo lỗi đã đổi. Ví dụ code nay trả "chưa thêm dòng Thổi/Cắt được", test vẫn chờ "chưa ghi nhận sản lượng được". Khớp với commit "chặn thêm dòng khi chưa xuất NVL" (nhánh `feat/nvl-chan-them-dong`) | Code đã đổi có chủ đích, test chưa cập nhật. **Cần xác nhận lại** từng câu với chủ dự án |
| **Dữ liệu DB test bẩn** | `nvl.flag.api.test.js:30`, `:41`; `rolls.codes.api.test.js:29` | `duplicate key ... order_code=(DH19214)`, `customers_customer_code_key`. Mã sinh bằng trigger đụng mã do test tự đặt trong lần chạy trước | Test không độc lập với DB dùng lại nhiều lần. Cần dựng DB test sạch mỗi lần chạy, hoặc test không tự đặt mã |
| **Test lạc hậu (dữ liệu)** | `deliveries.notes.schema.test.js:45` | Tên công ty mong đợi khác giá trị migration hiện tại (thêm chữ "XNK") | Cập nhật test |
| **HR trên `main`** | `employees.pin-hidden.test.js:17`, `:26` | Thuộc HR | Như trên |

Kết luận: **chưa thấy lỗi nào chỉ ra code `main` đang sai.** Nhưng một bộ test có 48 lỗi "đã biết" thì không còn là lưới an toàn: lỗi thật mới sẽ lẫn vào giữa các lỗi cũ.

## 3. Độ phủ theo chức năng

Đo bằng cách xem test gọi API nào và `require` file nào. Đây không phải đo độ phủ dòng (line coverage).

| Chức năng | Có test | Ghi chú |
|---|---|---|
| Cổng NVL (yêu cầu, xuất, trả, đảo, bổ sung, trần, chạy đồng thời) | ✅ nhiều (107 test) | Có cả test chạy đồng thời `nvl.request.race.test.js` |
| Cuộn tồn kho (mã cuộn, nhập/xuất, trả, chạy đồng thời) | ✅ (54 test) | `rolls.race.test.js` |
| Sản lượng theo kỳ, báo cáo sản lượng | ✅ (21 test) | `period.output.*` |
| Phiếu giao: ghi chú, schema | 🟡 ít (16 test) | **Không có** test cho giao hàng, trả hàng, trừ kho khi giao, trạng thái đơn sau giao |
| Phế phẩm tổng hợp | 🟡 (6 test) | Không test lưu phế, ghi kho phế |
| Gộp quyền role | 🟡 (2 test) | |
| **Chốt lệnh cuối tháng** (`closingController`, `monthClose`, `orderStatus`) | ❌ | 10 API mới (File 05 §2) chưa có test. Đây là phần chạm tiền, kho và trạng thái |
| **Phiếu thu, công nợ, phân bổ FIFO** (`paymentReceiptController`, `LIB/receivables.js`, `LIB/money.js`) | ❌ | Phần tiền không có test nào |
| **Đơn hàng** (`salesOrderController`, `importController`) | ❌ trực tiếp | Chỉ được gọi gián tiếp qua fixture |
| **Kế hoạch** (`planningController`) | ❌ trực tiếp | 2 lần gọi `/planning/generate` trong test NVL |
| Kho: danh sách, cây, điều chỉnh, phiếu xuất | 🟡 | Có test chuyển kho, điều chỉnh, đảo phiếu. Thiếu danh sách tồn theo phạm vi |
| Sản phẩm, BOM, quy trình, tệp đính kèm | ❌ | |
| Tái chế (`recyclingController`) | ❌ | |
| Báo cáo KPI, máy, nhân viên, dashboard | ❌ | Chỉ có `reports/output` và `reports/director` |
| User, đăng nhập, phiên | 🟡 | `smoke`, fixture tạo token. Không test khóa tài khoản, thu hồi phiên |
| **Phân quyền** (File 06) | 🟡 | 31 file có kiểm 403/quyền, nhưng chỉ cho NVL, HR, giao hàng. **Không có test phạm vi dữ liệu** (B1, B2), không test ẩn tiền |
| Web (React), mobile | ❌ | |

## 4. Rủi ro

| # | Mức | Rủi ro | Hướng xử lý gợi ý |
|---|---|---|---|
| T1 | **Cao** | Test chưa commit: mất máy hoặc dọn thư mục là mất toàn bộ test | Commit `backend/tests/` (sau khi gỡ hoặc tách test HR) |
| T2 | **Cao** | Tiền (phiếu thu, công nợ, chốt đơn) và chốt lệnh **không có test**, trong khi đây là chỗ đã từng phải sửa dữ liệu PRD bằng tay (File 04 rủi ro 6) | Viết test cho `receivables.js` (FIFO, nợ đầu kỳ, trả trước), `closingController` (đóng/hủy đóng, hao hụt, khung ngày, quyền) |
| T3 | Cao | 48 lỗi "đã biết" che lỗi mới | Sửa 13 test lạc hậu; chuyển test HR theo nhánh `mobile-hr`; mục tiêu: 0 lỗi trên `main` |
| T4 | Trung bình | DB test dùng lại giữa các lần chạy nên test phụ thuộc dữ liệu cũ (trùng mã) | Tạo DB mới mỗi lần chạy (`DROP`/`CREATE` DB `mes_test_*`), hoặc mỗi test chạy trong transaction rồi rollback |
| T5 | Trung bình | Không có `npm test` và CI, nên test không tự chạy trước khi gộp nhánh | Thêm `"test": "node --test --test-concurrency=1 tests/*.test.js"`; CI dùng Postgres service |
| T6 | Trung bình | Không test phân quyền theo bảng File 06 | Một file test duyệt danh sách route: không quyền → 403, phạm vi A gọi id B → 404 |
| T7 | Thấp | Script test lẻ ở gốc `backend/` song song với `tests/` | Chuyển vào `tests/` hoặc xóa |
| T8 | Thấp | Web và mobile không có test | Ưu tiên thấp hơn backend. Nếu làm thì bắt đầu bằng hàm thuần (`src/specs.js`, định dạng số) |

## 5. Thứ tự đề xuất
1. Tách test HR sang nhánh `mobile-hr`, sửa 13 test lạc hậu, thêm `npm test`, commit `tests/` → `main` có 0 lỗi.
2. Viết test cho tiền và chốt lệnh (T2).
3. Viết test phân quyền và phạm vi dữ liệu (T6).
4. Dựng DB test sạch mỗi lần chạy (T4), rồi mới thêm CI (T5).
