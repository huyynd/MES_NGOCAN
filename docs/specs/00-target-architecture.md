# 00 — Kiến trúc đích: Core · Config · Extensions

> Trạng thái: **Bản nháp, chờ chủ dự án duyệt.** Viết ngày 2026-12-02 từ `docs/audit/01`–`09`.
> Quyết định đã chốt: `docs/audit/00-decisions.md` (D1–D5). Q1–Q11 ở §8 vẫn đang mở.
> Giữ nguyên stack hiện tại: React 18 + Vite + Tailwind (web), Express 4 + node-pg (backend), PostgreSQL, Expo (mobile). Không viết lại hệ thống, chỉ **di chuyển dần** theo `01-execution-roadmap.md`.

## 1. Mục tiêu

1. Lõi MES **không chứa** tên công đoạn, nhà máy, thông số hay thông tin công ty của một khách cụ thể.
2. Một khách mới triển khai được chủ yếu bằng **cấu hình và dữ liệu seed**, không sửa code lõi.
3. Logic thật sự riêng của từng khách (ví dụ tái chế phế liệu nhựa) nằm trong **extension**: bật/tắt được, không bị lõi gọi trực tiếp.
4. Mỗi con số (tồn, tiền, trạng thái) có **một định nghĩa duy nhất** (File 04 rủi ro 6).

## 2. Mô hình 3 tầng

```
backend/src/
├── core/                 # Hạ tầng dùng chung (đã có): db, requireAuth, dataScope, requestContext, asyncErrors
│   └── lib/              # Quy tắc nghiệp vụ một-định-nghĩa (đã có): stock, money, receivables, specs...
├── modules/              # CORE MES — module chuẩn, không biết khách là ai
│   ├── masterData/       # SP, khách, máy, kho, khu vực, vị trí, ca, nhân viên, đơn vị
│   ├── engineering/      # BOM, quy trình (routing), thông số SP
│   ├── sales/            # Đơn hàng (+ phiếu giao, công nợ: xem §5, có thể thành extension)
│   ├── production/       # Kế hoạch, LSX, phân công, NVL, chốt lệnh
│   ├── inventory/        # Kho, WIP, cuộn/lô, phiếu xuất, chuyển kho
│   ├── quality/          # MỚI — QC (chưa có)
│   ├── oee/              # MỚI — OEE, dừng máy (chưa có)
│   └── auth/             # User, role, quyền, phạm vi dữ liệu, audit log
├── config/               # MỚI — đọc cấu hình động theo tenant
│   ├── loader.js         # Nạp cấu hình từ DB (app_settings + bảng cấu hình), cache, xóa cache khi lưu
│   └── schema.js         # Khai báo khóa cấu hình hợp lệ, kiểu, giá trị mặc định trung tính
└── extensions/           # MỚI — logic riêng từng khách
    ├── registry.js       # Danh sách extension đang bật, theo cấu hình
    └── <tên-extension>/  # Ví dụ: film-bag (thổi/cắt), plastic-recycling
        ├── index.js      # Đăng ký hook + route của extension
        ├── hooks.js      # Xử lý tại các điểm mở rộng của lõi (§4)
        └── migrations/   # Bảng riêng của extension
```

Phía web dùng cấu trúc tương tự: `src/core/` (component, hook dùng chung), `src/modules/`, `src/extensions/<tên>/`. Màn của extension được đăng ký vào menu qua `registry`, không import thẳng trong `MesApp.jsx`.

**Luật phụ thuộc (bắt buộc):**
- `extensions/` → được gọi `modules/` và `core/`.
- `modules/` → chỉ gọi `core/`, `config/` và **các điểm mở rộng** (§4). Không `require` từ `extensions/`.
- `core/` → không gọi `modules/`.
- Kiểm bằng một test quét `require`/`import` (roadmap task P2-05).

## 3. Tầng `core/` (module MES chuẩn)

| Module | Phạm vi | Hiện trạng (audit) | Việc phải làm |
|---|---|---|---|
| Master Data | SP, khách, máy, kho, khu vực, vị trí, ca, nhân viên, đơn vị | Có, qua `genericCrud`. Đọc danh mục để mở (File 06 B7) | Ẩn trường nhạy cảm; enum (loại kho, ca, nhà máy) chuyển thành bảng tra |
| Kỹ thuật | BOM, routing, thông số | `tech_processes`/`process_steps` có nhưng **không dùng** để sinh công đoạn (File 04) | Routing trở thành nguồn sinh công đoạn; thông số thành danh mục động |
| Lệnh SX & Chốt lệnh | Kế hoạch → LSX → phân công → hoàn thành → đóng kỳ | Có. Công đoạn gõ cứng Thổi/Cắt; `productionController.js` 1.695 dòng | Tách service (§6); công đoạn lấy từ routing; hành vi kho của từng bước lấy từ cấu hình |
| Kho / WIP | Tồn, giao dịch, lô/cuộn, phiếu xuất, FIFO | `applyStock` tốt. Tồn ở 3 nơi | Giữ `applyStock` là cửa duy nhất; job đối soát stock ↔ rolls ↔ transactions |
| QC | Kiểm tra đầu vào/công đoạn/thành phẩm, lỗi, giữ hàng | **Chưa có** | Module mới. Phạm vi chờ Q6 |
| OEE | Thời gian chạy/dừng, tốc độ, chất lượng | **Chưa có**. Báo cáo năng suất giả định 8 giờ/ngày | Module mới. Số giờ lấy từ `shifts` |
| Phân quyền / Audit | Role kế thừa, quyền theo hành động, phạm vi dữ liệu, nhật ký | Có. Phạm vi dữ liệu fail-open và chỉ áp 4 chỗ (File 06 B1–B2); audit log rời rạc | Phạm vi mặc định chặn (chờ Q1); bảng `audit_log` chung |

## 4. Điểm mở rộng (extension points)

Lõi chỉ gọi extension qua các hook có tên cố định. Không có hook nào thì lõi chạy hành vi trung tính.

| Hook | Gọi ở đâu (hiện tại) | Ví dụ extension dùng |
|---|---|---|
| `production.stepCompleted(client, { po, task, finishLots, q })` | `postTaskStock` (`modules/production/stockPostingService.js`) — **đã làm P2-08** | film-bag: Thổi nhập cuộn BTP; Cắt trừ cuộn, nhập TP |
| `production.stepReopened(client, { row, q, specs, specKey })` → `{ block }` | `{ done }` | Hoàn kho khi "Hủy hoàn thành" dòng (`taskCompletionService.reopenTask`) — **thêm ở P2-08** | film-bag: gỡ cuộn BTP (Thổi); trừ bao bì TP + hoàn cuộn đã trừ (Cắt). **Phải đi cặp với `stepCompleted`** — tắt extension thì cả hai chiều cùng tắt |
| `production.finalStage(order)` | `core/lib/finalStage.js` | Thay bằng "bước cuối của routing" ở lõi; extension chỉ ghi đè nếu cần |
| `production.validateOutput(ctx)` | Kiểm đơn vị kg cho Cắt (`productionController.js:242`) | film-bag |
| `inventory.unitOfTracking(product)` | `inventory_rolls` stage 1/2 | film-bag: cuộn theo công đoạn |
| `sales.documentHeader()` | Thông tin công ty in phiếu (`settings.js:19-24`) | Lấy từ cấu hình, không cần extension |
| `menu.register(app)` | Menu web — **đã làm P2-09** bằng `src/extensions/registry.jsx` (khai báo menu + route; `MesApp.jsx` đọc từ đó, không import thẳng). Bật/tắt theo khóa `ext_*` ở `core/lib/settings.js`, backend dùng chung khóa qua `extensions/registry.js` | plastic-recycling thêm màn Tái chế |

Mỗi hook: một chữ ký cố định, có test cho trường hợp **không có extension** (lõi chạy trung tính).

## 5. Tầng `config/` (cấu hình động)

| Nhóm cấu hình | Hiện đang gõ cứng ở | Đích |
|---|---|---|
| Thông tin công ty (tên, MST, địa chỉ, ngân hàng) | `core/lib/settings.js:19-24` | `app_settings`, mặc định rỗng |
| VAT mặc định | `settings.js:6` | `app_settings` (đã có), bỏ giá trị riêng khách khỏi code |
| Ngưỡng NVL (trần 105%, thiếu 2%), nợ xấu, hạn mức | `app_settings` (đã có) | Giữ |
| Danh sách công đoạn và hành vi kho của từng bước | CHECK `production_tasks.stage`, `PC:210-320` | Bảng `routing_steps` + `step_stock_behavior` |
| Nhà máy / khu sản xuất | CHECK `machines.factory`, `src/productionDefaults.js:8-13` | Bảng `factories` |
| Ca làm việc | CHECK `production_orders.shift` | Dùng bảng `shifts` đã có |
| Bộ thông số sản phẩm | `src/specs.js:3-9`, `core/lib/specs.js:3` (2 nơi, khác thứ tự) | Bảng `spec_definitions` (tên, kiểu, đơn vị, thứ tự khóa), web lấy qua API |
| Loại kho, loại khách, loại BOM | CHECK chuỗi | Bảng tra |
| Tiền tố mã (KH, LSX, PG…) | trigger `gen_code_trg` | Bảng `code_sequences` |
| Nhãn trạng thái | Chuỗi tiếng Việt ở web, mobile, backend | Mã trạng thái (tiếng Anh) + nhãn hiển thị theo ngôn ngữ |
| Domain CORS, tài khoản admin khởi tạo | `app.js:26`, `authController.js:197-206` | Biến môi trường; bắt đổi mật khẩu lần đầu |

Phiếu giao, phiếu thu và công nợ (File 04) là nghiệp vụ ERP. Đề xuất: giữ trong lõi cho khách không có ERP, nhưng **tách thành module bật/tắt được**, và có cổng tích hợp ERP (roadmap giai đoạn 4). Chờ Q7.

## 6. Tách file lớn (giữ hành vi)

| File hiện tại | Tách thành |
|---|---|
| `production/productionController.js` (1.695) | `orderService.js`, `taskService.js`, `materialService.js`, `stockPostingService.js` (gọi hook §4); controller chỉ còn nhận/trả HTTP |
| `production/reportController.js` (885) | Mỗi báo cáo một file trong `reports/`; công thức dùng chung đưa vào `core/lib/` |
| `MesApp.jsx` (1.399, ở gốc repo) | `src/app/Shell.jsx` (khung, menu), `src/modules/engineering/Products.jsx` (màn Sản phẩm); chuyển vào `src/` |
| `Production.jsx` (1.631), `DirectorReport.jsx`, `Orders.jsx`, `PermissionEditor.jsx`, `Deliveries.jsx` | Tách theo tab/hộp thoại; mỗi file ≤ 350 dòng |

## 7. Bản đồ di chuyển (Migration Map)

### 7.1 Backend

| Hiện tại | Đích | Ghi chú |
|---|---|---|
| `core/db.js`, `requireAuth.js`, `requestContext.js`, `asyncErrors.js`, `genericCrud.js` | `core/` (giữ) | |
| `core/dataScope.js` | `core/dataScope.js` (viết lại) | Trả `{sql, params}`, mặc định chặn |
| `core/lib/stock.js`, `money.js`, `receivables.js`, `slipIssue.js`, `units.js`, `dates.js`, `validate.js`, `codes.js` | `core/lib/` (giữ) | |
| `core/lib/specs.js` | `core/lib/specs.js` đọc `spec_definitions` | Bỏ `SPEC_NAMES` gõ cứng |
| `core/lib/settings.js` | `config/loader.js` + `config/schema.js` | Bỏ giá trị mặc định của khách |
| `core/lib/finalStage.js` | `modules/production/routing.js` | "bước cuối của routing" |
| `core/lib/rolls.js`, `inventory_rolls` stage 1/2 | `extensions/film-bag/` (phần stage), lõi giữ "đơn vị đóng gói" chung | |
| `core/lib/orderStatus.js`, `monthClose.js`, `periodOutput.js`, `lsxProgress.js`, `materialReturns.js` | `modules/production/` | |
| `modules/production/productionController.js` | `modules/production/*Service.js` + hook | §6 |
| `modules/production/materialGate.js` | `modules/production/materialService.js` | Ngưỡng đã ở config |
| `modules/production/closingController.js` | `modules/production/closing/` | Đã thêm nhật ký đóng/hủy đóng (D8, 2026-12-04) |
| `modules/production/scrapController.js` (phế theo công nhân + ngày) | `extensions/film-bag/scrap/` | Lõi giữ phế theo công đoạn |
| `modules/recycling/` | `extensions/plastic-recycling/` | |
| `modules/sales/deliveryController.js`, `paymentReceiptController.js` | `modules/sales/` (module bật/tắt) | Chờ Q7 |
| `modules/auth/*` | `modules/auth/` + `audit_log` | |
| `modules/hr/*` (nhánh `mobile-hr`) | `modules/hr/` hoặc extension | Chờ Q5 |
| `src/productionDefaults.js` (web, hằng số Thổi/Cắt, nhà máy) | Bỏ; web lấy từ API cấu hình | |
| `migrations/schema_consolidated.sql` (1 file gộp) | `migrations/NNNN_*.sql` có đánh số + bảng `schema_migrations` | Roadmap P3 |
| `migrations/manual/*.sql` (sửa PRD bằng tay) | `ops/data-fixes/` (ngoài migration) | Không chạy tự động |

### 7.2 Cơ sở dữ liệu

| Hiện tại | Đích |
|---|---|
| CHECK `production_tasks.stage IN ('Thổi','Cắt')` | FK tới `routing_steps` |
| CHECK `machines.factory`, `production_orders.shift` | FK tới `factories`, `shifts` |
| `attr_size/thickness/color` + `specs`/`spec_key` song song | Chỉ `specs` + `spec_key`; bỏ cột cũ sau khi đối soát |
| `delivery_notes.paid_amount`, `returned_amount` (lưu dư) | Giữ làm cache, có job đối soát; nguồn thật là `delivery_payments`/`delivery_returns` |
| `product_attachments.data` (base64) | Object storage, DB chỉ lưu đường dẫn |
| Trạng thái chuỗi tiếng Việt | Mã trạng thái + bảng nhãn |
| 14 nhóm index trùng (File 08) | Mỗi nhóm giữ 1 |
| Không có `audit_log` chung | Bảng `audit_log(actor, action, entity, entity_id, before, after, at)` |
| `production_closing_reviews` bị DELETE khi hủy đóng | Vẫn DELETE, nhưng chụp cả dòng vào `production_closing_logs` trước khi xóa (D8 — bảng duyệt là trạng thái hiện tại, nhật ký là lịch sử) |

## 8. Câu hỏi mở (cần chủ dự án chốt, ghi vào `docs/audit/00-decisions.md`)

| # | Câu hỏi | Ảnh hưởng |
|---|---|---|
| Q1 | Có chặn dữ liệu thật theo nhà máy/kho không? Chặn mặc định (deny) khi chưa cấu hình? | `dataScope`, mọi route đọc |
| Q2 | Tách quyền "xem tiền" khỏi "sửa tiền"? | `money.js`, role |
| ~~Q3~~ | ~~Thêm nhật ký đóng/hủy đóng LSX, và giữ bản ghi duyệt khi hủy đóng?~~ **Đã chốt 2026-12-04 — xem D8** | `closingController`, DB |
| ~~Q4~~ | ~~Bỏ hay giữ chặn tạm ở công đoạn Cắt?~~ **Đã chốt 2026-12-03 — xem D7** | Kho TP, truy xuất |
| Q5 | Nhánh `mobile-hr` (chấm công, kiosk): gộp vào lõi, thành extension, hay tạm hoãn? | Mobile, test HR |
| Q6 | QC và OEE: có làm không, phạm vi tối thiểu là gì? | Module mới |
| Q7 | Phiếu giao, công nợ, phiếu thu: giữ trong MES hay đẩy sang ERP khi khách có ERP? | Module sales, tích hợp |
| Q8 | Role nào xem báo cáo KPI/máy/nhân viên; role nào có `close_period`, `approve_material_loss`? | Seed quyền |
| Q9 | Trạng thái "Đang vận chuyển": bỏ, hay gắn vào bước cụ thể? | Đơn hàng |
| Q10 | Một DB cho mỗi khách (single-tenant, cài riêng), hay một DB nhiều khách (multi-tenant)? | Toàn bộ `config/`, triển khai |
| Q11 | Ô "Tổng công nợ" ở Báo cáo giám đốc **có** tính nợ đầu kỳ hay không? Hiện KHÔNG tính, trong khi Dashboard và Báo cáo công nợ thì CÓ — nên 2 màn ra 2 số khác nhau cho khách có nợ đầu kỳ (phát hiện khi viết test S1-12) | `reportController.js:669-685` (biến `agQ`) |

Đề xuất mặc định cho Q10: **mỗi khách một DB** (cài riêng). Đơn giản, hợp với cách vận hành hiện tại, không phải thêm `tenant_id` vào mọi bảng. Chỉ là đề xuất, chờ chốt.
