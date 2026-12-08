# 01 — Tổng quan hệ thống MES (Codebase Audit)

> Ngày kiểm kê: 2026-11-30 · Nhánh: `master` · Chế độ: chỉ đọc mã nguồn.
> Mọi nhận định kèm đường dẫn để đối chiếu. "Cần xác nhận lại" = chưa đọc được bằng chứng chắc chắn trong code.

## 1. Tech Stack

| Lớp | Công nghệ | Bằng chứng |
|---|---|---|
| Frontend web | React 18 + Vite 5 + Tailwind 3, `react-router-dom` 7, `recharts`, `lucide-react`, `react-hot-toast` | `package.json`, `vite.config.js`, `tailwind.config.js` |
| Gọi API từ web | `fetch` tự viết, gốc `VITE_API_BASE` (mặc định `http://localhost:4000`) + tiền tố `/api` | `src/mesApi.js:2`, `src/mesApi.js:12` |
| Backend | Node.js + Express 4 (CommonJS), `helmet`, `compression`, `cors`, `express-rate-limit`, `multer` | `backend/package.json`, `backend/app.js:1-60` |
| CSDL | PostgreSQL (host trên Supabase), truy cập trực tiếp bằng `pg` Pool (max 10, timeout 10s, `idle_in_transaction_session_timeout` 30s) | `backend/src/core/db.js:8-25` |
| ORM | **Không có ORM.** SQL viết tay + một bộ CRUD dùng chung `makeCrud` | `backend/src/core/genericCrud.js:19` |
| Migration | 1 file schema gộp `schema_consolidated.sql` (có khối `-- POST-MIGRATION`) + SQL sửa tay trong `migrations/manual/` (cặp "xem trước"/"chạy sửa"). Không có công cụ đánh số version | `backend/scripts/migrate.js:1-30`, `backend/migrations/` |
| Xác thực | JWT tự cấp (hạn `8h`, có `tv` = token_version, `jti`), mật khẩu băm `crypto.scryptSync` + salt | `backend/src/modules/auth/authController.js:66-74`, `:127` |
| Phiên & quyền | Middleware `requireAuth` kiểm token → kiểm phiên còn hiệu lực (`isSessionActive`) → nạp user/role → tính quyền hiệu lực kế thừa role cha; `requirePerm` / `requireAnyPerm` gắn vào từng route | `backend/src/core/requireAuth.js:12-40` |
| Ngữ cảnh request | `requestContext.runWithUser` (lưu user hiện tại theo request, dùng cho audit/log) | `backend/src/core/requestContext.js` — Cần xác nhận lại phạm vi sử dụng |
| Phạm vi dữ liệu | `dataScope.js` (lọc dữ liệu theo tổ/người) | `backend/src/core/dataScope.js` |
| Queue / Worker | **Không có** (không có Redis/BullMQ/cron). Mọi xử lý đồng bộ trong request | Không tìm thấy dependency trong `backend/package.json` |
| Ứng dụng di động | Expo 57 + React Native 0.86 + TypeScript, axios | `mobile/package.json`, `mobile/src/api/client.ts:6` |
| Test | 56 file trong `backend/tests/` (chưa commit, hiện là thư mục untracked); file test lẻ ở `backend/test_*.js`; `selenium-webdriver` + `chromedriver` trong devDependencies | `git status`, `backend/package.json` |

**Lưu ý stack:**
- `@supabase/supabase-js`, `@supabase/ssr`, `pdf-parse` có trong `package.json` gốc nhưng **không thấy được import** trong `src/` hay `MesApp.jsx` → dependency thừa (Cần xác nhận lại `pdf-parse` có dùng ở script nào không).
- `xlsx` ở frontend là bản npm `^0.18.5` (bản cũ có lỗ hổng đã biết); backend dùng bản CDN `0.20.3` → hai phiên bản khác nhau.

### Cách deploy
| Thành phần | Nơi chạy | Bằng chứng |
|---|---|---|
| Frontend | Vercel, rewrite mọi đường dẫn về `index.html` (SPA) | `vercel.json` |
| Backend | Render (`rootDir: backend`, `npm start`), biến `DATABASE_URL`, `CORS_ORIGINS`, `JWT_SECRET` (Render tự sinh) | `render.yaml` |
| CSDL | Supabase Postgres, SSL `rejectUnauthorized: false` | `backend/src/core/db.js:9` |
| Dev local | `.claude/launch.json`: backend cổng 4000/4001, frontend 5173/5175 | `.claude/launch.json` |

Điểm cần chú ý khi deploy:
- CORS mặc định có sẵn domain `https://procject-mes.vercel.app` trong code (`backend/app.js:26`).
- Khi khởi động, `ensureSeedAdmin` tạo tài khoản `admin` với mật khẩu mặc định nếu chưa có user (`backend/server.js:7`, `backend/src/modules/auth/authController.js:197-206`) — rủi ro nếu deploy cho khách mới mà không đổi mật khẩu.
- Rate limit: 1000 request/phút/IP chung, 60 lần/phút cho `/api/auth/login` (`backend/app.js:40-60`). `trust proxy` tự bật 1 tầng khi chạy trên Render (`backend/app.js:18-19`).

## 2. Cấu trúc thư mục

```
Project_MES/
├── MesApp.jsx              # Vỏ ứng dụng web: menu, router, màn Sản phẩm (1.399 dòng)
├── src/
│   ├── mesApi.js           # Lớp gọi API
│   ├── components.jsx      # Component dùng chung (bảng, modal, badge...)
│   ├── perm.jsx            # Kiểm quyền phía giao diện
│   ├── productionDefaults.js, specs.js, SpecFields.jsx, appSettings.js  # Giá trị mặc định / thông số SP
│   ├── Login.jsx, Qr.jsx, ui.js
│   └── modules/
│       ├── auth/           # Users, Roles, PermissionEditor
│       ├── engineering/    # Bom, Process (quy trình công nghệ)
│       ├── inventory/      # Tồn kho, Nhập/Xuất/Chuyển/Điều chỉnh, In tem QR, Quét QR, Truy xuất lô
│       ├── masterData/     # Danh mục chung, Cài đặt hệ thống
│       ├── production/     # Lệnh SX, Kế hoạch, Gantt, Thực thi, Sản lượng, Phế phẩm, Tái chế, Lịch SX
│       ├── reports/        # Báo cáo giám đốc, KPI, kho, nhân viên
│       └── sales/          # Đơn hàng, Giao hàng, Phiếu thanh toán, Công nợ
├── backend/
│   ├── app.js / server.js  # Cấu hình Express / khởi động
│   ├── src/routes.js       # Gắn toàn bộ router (auth công khai, còn lại qua requireAuth)
│   ├── src/core/           # db, genericCrud, requireAuth, dataScope, requestContext, asyncErrors
│   │   └── lib/            # 21 module quy tắc dùng chung: stock, rolls, qty, units, money, receivables,
│   │                       #   lsxProgress, finalStage, materialReturns, slipIssue, availability, bomSync,
│   │                       #   codes, dates, deleteGuard, periodOutput, scrapSummary, settings, specs, validate, visibility
│   ├── src/modules/        # auth, engineering, inventory, masterData, production, recycling, sales
│   ├── migrations/         # schema_consolidated.sql + manual/*.sql
│   ├── scripts/            # migrate, backup, cleanup, seed, verify_stock...
│   ├── tests/              # Test tích hợp (untracked)
│   └── test_*.js           # Script thử lẻ (test_dot1..3_5, test_roll_btp, test_ecc, test-sql)
├── mobile/                 # App Expo (git riêng)
├── docs/                   # ARCHITECTURE, DEPLOY, phân tích CSDL, docs/ai (plan, QA, bài học), bao-cao
└── (rác gốc) fix_planning.cjs, schema_dump.cjs, check_*.cjs, test_db.js, Backup_supabase.zip,
              Đơn hàng(done).xlsx, MES_Kien_truc_he_thong.pdf, .pdfbuild/
```

### Vai trò từng phân hệ backend

| Phân hệ | File chính | Vai trò |
|---|---|---|
| auth | `authController.js`, `roleController.js`, `userController.js` | Đăng nhập/đăng xuất, phiên, vai trò có kế thừa, quyền theo app/hành động |
| masterData | `masterData.route.js`, `lookupController.js`, `settingsController.js` | CRUD danh mục qua `makeCrud`: customers, machines, warehouses, zones, locations, shifts, employees (`masterData.route.js:61-119`); lookup, sinh mã tiếp theo, cài đặt hệ thống |
| engineering | `productController.js`, `bomController.js`, `processController.js` | Sản phẩm (có tệp đính kèm, import), BOM, quy trình công nghệ |
| sales | `salesOrderController.js`, `deliveryController.js`, `paymentReceiptController.js`, `importController.js` | Đơn hàng, phiếu giao + trả hàng, phiếu thu, công nợ, import đơn từ Excel |
| production | `productionController.js` (1.696 dòng), `planningController.js`, `materialGate.js`, `scrapController.js`, `reportController.js`, `dashboardController.js`, `workScheduleController.js` | Lệnh sản xuất (LSX), công đoạn/task, cấp/trả vật tư, kế hoạch từ đơn, phế phẩm, báo cáo, lịch làm việc |
| inventory | `inventoryController.js` | Tồn kho (cây, chi tiết, cuộn), giao dịch, điều chỉnh, chuyển kho, phiếu xuất |
| recycling | `recyclingController.js` | Phiếu tái chế: tạo → cân → nhận → hoàn thành |

## 3. Danh sách màn hình (web)

Lấy từ menu `MesApp.jsx:141-223`.

| Nhóm | Màn hình | Đường dẫn | File |
|---|---|---|---|
| — | Dashboard | `/` | `MesApp.jsx` |
| Kinh doanh | Đơn hàng | `/orders` | `src/modules/sales/Orders.jsx` |
| | Phiếu giao hàng | `/deliveries` | `src/modules/sales/Deliveries.jsx` |
| | Phiếu thanh toán | `/payment-receipts` | `src/modules/sales/PaymentReceipts.jsx` |
| | Báo cáo công nợ | `/receivables` | `src/modules/sales/Receivables.jsx` |
| Kế hoạch | Kế hoạch sản xuất | `/planning` | `src/modules/production/Planning.jsx` |
| | Lịch sản xuất | `/workschedule` | `src/modules/production/WorkSchedule.jsx` |
| Sản xuất | Lệnh sản xuất | `/production` | `src/modules/production/Production.jsx` |
| | Lệnh theo trạng thái | `/orderstatus` | `Production.jsx` / `ProductionGantt.jsx` (Cần xác nhận lại) |
| | Thực thi sản xuất | `/execution` | `src/modules/production/Execution.jsx` |
| | Sản lượng | `/production/output` | `src/modules/production/OutputReport.jsx` |
| | In tem xuất xứ | `/qrlabels` | `src/modules/inventory/QrLabels.jsx` |
| Phế phẩm & Tái chế | Ghi nhận phế phẩm | `/scrap` | `src/modules/production/ScrapModule.jsx` |
| | Quản lý tái chế | `/recycling` | `src/modules/production/RecyclingModule.jsx` |
| Kho | Tồn kho | `/inventory` | `src/modules/inventory/Inventory.jsx` |
| | Nhập / Xuất / Chuyển / Điều chỉnh | `/inventory/inbound` · `/outbound` · `/transfer` · `/adjust` | `InboundModule.jsx`, `OutboundModule.jsx`, `TransferModule.jsx`, `AdjustModule.jsx` |
| Truy xuất | Tra cứu xuất xứ (QR) | `/qrscan` | `src/modules/inventory/QrScan.jsx` |
| | Truy xuất lô | `/traceability/lot` | `src/modules/inventory/TraceabilityLot.jsx` |
| Báo cáo | Báo cáo giám đốc | `/reports/director` | `src/modules/reports/DirectorReport.jsx` |
| | Báo cáo KPI | `/reports` | `src/modules/reports/Reports.jsx` |
| | Báo cáo kho | `/reports/inventory` | `src/modules/reports/InventoryReport.jsx` |
| | Hiệu suất nhân viên | `/reports/employees` | `src/modules/reports/EmployeeReport.jsx` |
| Thông tin chung | Sản phẩm | `/products` | `MesApp.jsx` (nằm ngay trong vỏ app) |
| | Định mức (BOM) | `/bom` | `src/modules/engineering/Bom.jsx` |
| | Quy trình công nghệ | `/process` | `src/modules/engineering/Process.jsx` |
| | Máy, Nhân viên, Ca, Kho, Khu vực, Vị trí, Khách hàng | `/master-data/<danh mục>` | `src/modules/masterData/MasterData.jsx` |
| | Cài đặt hệ thống (chỉ admin) | `/settings` | `src/modules/masterData/SettingsScreen.jsx` |
| Quản trị | Tài khoản, Vai trò, Phân quyền | `/users`, `/master-data/roles`, `/permissions` | `src/modules/auth/*.jsx` |

## 4. Danh sách API

Mọi API có tiền tố `/api`. Chỉ `/api/auth/*` và `/health` là công khai. Phần còn lại đi qua `requireAuth` (`backend/src/routes.js:6-11`, `backend/app.js:66-68`).

| Nhóm | Endpoint | Nguồn |
|---|---|---|
| Auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | `auth/auth.route.js:5-7` |
| Vai trò | CRUD `/roles` + `/roles/import`, `PUT /roles/:id/permissions`, `GET /roles/:id/effective-permissions` | `auth/role.route.js:17-33` |
| Tài khoản | CRUD `/users` | `auth/user.route.js:12-16` |
| Danh mục | CRUD + `/import` cho `/customers`, `/machines`, `/warehouses`, `/zones`, `/locations`, `/shifts`, `/employees`; `GET /machines/:id/orders` | `masterData/masterData.route.js:53-82` |
| Lookup / cài đặt | `GET /lookups`, `GET /next-code/:entity`, `GET·PUT /app-settings` | `masterData/lookup.route.js:10-13` |
| Sản phẩm | CRUD `/products`, `/products/import`, `/:id/related`, đính kèm (`GET·POST·DELETE /:id/attachments`, tải file) | `engineering/product.route.js:11-21` |
| BOM / Quy trình | CRUD `/boms`, CRUD `/processes` | `engineering/bom.route.js:9-13`, `process.route.js:9-13` |
| Đơn hàng | CRUD `/sales-orders`, `/customers/:id/orders`, `/customers/:id/deliverable-orders`, import Excel `/import/orders/preview·confirm` | `sales/salesOrder.route.js:18-28` |
| Giao hàng | CRUD `/deliveries`, `/from-order/:orderId`, `/deliverable`, `/:id/item-notes`, `POST /:id/ship`, trả hàng `/:id/returns` | `sales/delivery.route.js:10-22` |
| Thu tiền / công nợ | `/payment-receipts` (CRUD + `/cancel`, theo khách), `/receivables`, `/receivables/:customerId`, số dư đầu kỳ `/opening` | `sales/payment.route.js:10-19` |
| Kế hoạch | `GET /planning/from-orders`, `POST /planning/generate`, `/planning/groups`, `/planning/material-requirements` | `production/planning.route.js:6-9` |
| Lệnh sản xuất | CRUD `/production-orders`, `check-material-cap`, `schedule`, `reschedule`, `tasks`, `complete-tasks`, `roll-availability`, `materials`, `planned-materials`, `material-returns`, `finish`, `request-materials` | `production/production.route.js:11-40` |
| Thực thi | `GET /production/gantt`, `/machine-availability`, `/execution`, `/task-by-code/:code`, `PUT /production/tasks/:taskId`, `POST .../reopen` | `production/production.route.js:21-26` |
| Phế phẩm | `/scrap/workers`, `/daily-wos`, `/records` (GET·POST), `/all-records`, `/statistics`, `/summary`, `/daily-details` | `production/production.route.js:44-51` |
| Kho | `/inventory`, `/tree`, `/detail`, `/rolls`, `/transactions`, `POST /adjust`, `/transfer`, `/stock`, `DELETE /stock/:id`; phiếu xuất `/outbound-slips` (+`reverse`, `confirm`, `cancel`) | `inventory/inventory.route.js:9-25` |
| Tái chế | `/recycling` (GET·POST), `/:id`, `PUT /:id/weigh`, `/receive`, `/complete` | `recycling/recycling.route.js:10-15` |
| Báo cáo | `/dashboard`, `/reports/kpi`, `/detailed`, `/machines`, `/director`, `/output`, `/employees`, `/employees/:worker/tasks` | `production/dashboard.route.js:5`, `report.route.js:6-14` |
| Lịch làm việc | `GET·PUT /work-schedules`, `PUT /work-schedules/bulk` | `production/workSchedule.route.js:6-8` |

## 5. Ứng dụng di động (tóm tắt)

- Màn hình (`mobile/src/screens/`): đăng nhập; trang chủ theo vai trò (`DirectorHome`, `LeaderHome`, `WorkerHome`); lệnh sản xuất (danh sách, chi tiết, dùng vật tư, ghi cuộn `RollRecorder`, báo phế phẩm); kho (phiếu nhập, tạo/duyệt phiếu xuất); tái chế; báo cáo, dashboard; chấm công/kiosk, nghỉ phép, duyệt ca, chat, thông báo, hồ sơ.
- API mobile gọi trùng với web: `/auth/*`, `/production-orders`, `/production/execution`, `/production/tasks`, `/scrap/*`, `/outbound-slips`, `/inventory/transactions`, `/recycling`, `/reports/*`, `/work-schedules`, `/dashboard`, `/lookups`... (`mobile/src/api/*.ts`).
- **Lệch giữa mobile và backend `master`:** mobile gọi `/kiosk/*` (`mobile/src/api/kiosk.ts:1-11`) và `/hr/team` (`mobile/src/api/team.ts`). Không tìm thấy route nào cho các API này trong `backend/src`. Theo chú thích, phần backend nằm ở "nhánh mobile-hr". Các màn chat, chấm công, nghỉ phép cũng chưa thấy API tương ứng → Cần xác nhận lại những màn này đang chạy thật hay mới là giao diện mẫu.

## 6. Điểm tích hợp bên ngoài

| Tích hợp | Hiện trạng | Bằng chứng |
|---|---|---|
| ERP / kế toán | **Không có** kết nối ERP. Công nợ và thu tiền được tính ngay trong MES | Không tìm thấy client HTTP gọi ra ngoài trong `backend/src` |
| Import Excel | Đơn hàng (xem trước → xác nhận), sản phẩm, danh mục (`/import`), vai trò | `backend/src/modules/sales/importController.js`, `product.route.js:13`, `masterData.route.js:55` |
| Export Excel | Ở phía web, qua thư viện `xlsx`: MasterData, OutputReport, DirectorReport, EmployeeReport, InventoryReport, Reports, Orders, Receivables | grep `from "xlsx"` trong `src/` |
| In ấn | In bằng trình duyệt `window.print()`: tem QR, danh sách công đoạn, phiếu giao, phiếu đơn hàng. **Không có** driver máy in tem (ZPL/TSC) | `QrLabels.jsx:127`, `Production.jsx:1233`, `Deliveries.jsx:759`, `Orders.jsx:708` |
| QR / mã vạch | Sinh QR bằng `qrcode`; tra cứu theo mã công đoạn `GET /production/task-by-code/:code` | `src/Qr.jsx`, `production.route.js:24` |
| Thiết bị / IoT / PLC | **Không có.** Sản lượng và cân tái chế đều do người nhập tay | `recycling.route.js:13` (`/weigh` là nhập số cân) |
| Kiosk chấm công | Mobile dùng `X-Kiosk-Token`, backend chưa có trên `master` | `mobile/src/api/kiosk.ts:1` |
| Lưu tệp | Tệp đính kèm sản phẩm gửi dạng base64 trong JSON (giới hạn 10mb), lưu trong DB (Cần xác nhận lại là lưu DB hay lưu ổ đĩa) | `backend/app.js:63-64` |
