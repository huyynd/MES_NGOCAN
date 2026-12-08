# 06 — Phân quyền và bảo mật

> Đọc mã nguồn nhánh `main` trên máy, ngày 2026-12-02. Không chạy thử API. Viết tắt `RA` = `backend/src/core/requireAuth.js`, `DS` = `backend/src/core/dataScope.js`, `M/` = `backend/src/modules/`.

## 1. Khung phân quyền

| Lớp | Cách làm | Vị trí |
|---|---|---|
| Đăng nhập | JWT Bearer; kiểm phiên còn hiệu lực (đăng xuất, đổi mật khẩu thì hết ngay); tài khoản phải 'Hoạt động' | `RA:12-38` |
| Gắn quyền | Quyền của role (kế thừa role cha) **gộp với quyền riêng của user** (quyền user ghi đè) | `RA:40-56` |
| Mọi API trừ `/auth` | Đều qua `requireAuth` | `backend/src/routes.js:6-11`; `/api/products` gắn riêng `app.js:69` |
| Kiểm theo hành động | `requirePerm('module:action')`, `requireAnyPerm([...])`, admin luôn qua | `RA:70`, `RA:152` |
| Kiểm trong controller | Tiền (`canViewAmounts`/`canEditAmounts`), chốt lệnh (`denyNoPerm`), một số thao tác chỉ Admin | `backend/src/core/lib/money.js`; `M/production/closingController.js:43` |
| Phạm vi dữ liệu | `getDataScope` trả về điều kiện SQL theo nhà máy hoặc kho | `DS:16-56` |
| Hạ tầng | `helmet`, giới hạn tần suất (riêng `/auth/login` chặt hơn), JSON tối đa 2MB (tệp đính kèm 10MB) | `backend/app.js:23-66` |

## 2. Bảng endpoint (khoảng 160 route)

**Ký hiệu:** ✅ có kiểm quyền ở route. 🟡 kiểm trong controller. 🔓 chỉ cần đăng nhập. 🔴 ghi dữ liệu mà chỉ cần đăng nhập.

### 2.1 Các route GHI dữ liệu

| Nhóm | Route ghi | Kiểm quyền | Ghi chú |
|---|---|---|---|
| Đăng nhập | `POST /auth/login`, `/auth/logout` | Không cần (đúng) | Giới hạn tần suất riêng |
| Role / User | CRUD `/roles`, `PUT /roles/:id/permissions`, CRUD `/users` | ✅ `sys:roles:edit`, `sys:users:edit`, `can(...)` | `M/auth/role.route.js:17-31`, `user.route.js:12-16` |
| Danh mục | CRUD khách hàng, máy, kho, khu vực, vị trí, ca, nhân viên | ✅ `md_<danh mục>:create/edit/delete` | `M/masterData/masterData.route.js:53-58` |
| Cài đặt | `PUT /app-settings` | ✅ chỉ Admin | `M/masterData/lookup.route.js:12-14` |
| Sản phẩm, BOM, quy trình | tạo / sửa / xóa / nhập file / tệp đính kèm | ✅ `products:*`, `bom:*`, `process:*` | `M/engineering/*.route.js` |
| Đơn hàng | tạo / sửa / xóa / nhập Excel | ✅ `orders:*` | `M/sales/salesOrder.route.js:21-34` |
| Đơn hàng | `POST /sales-orders/:id/close`, `/reopen` | 🟡 `production:close_period` | `M/sales/salesOrderController.js:367`, `:439` |
| Phiếu giao | tạo / sửa / giao / trả hàng / xóa | ✅ `deliveries:*` | `M/sales/delivery.route.js:11-22` |
| Phiếu thu, công nợ | tạo / sửa / hủy phiếu thu; lưu / xóa nợ đầu kỳ | 🟡 `canEditAmounts` | `M/sales/paymentReceiptController.js:117-292` |
| Kế hoạch | `POST /planning/generate` | ✅ `planning:create` | |
| Lệnh SX | tạo / sửa / lên lịch / phân công / hoàn thành / NVL / trả NVL / kết thúc / xóa | ✅ `production:*` | `M/production/production.route.js:12-53` |
| Lệnh SX | `POST /production/tasks/:taskId/reopen` | 🟡 chỉ Admin | `M/production/productionController.js:1588` |
| Chốt lệnh | 8 route `/production/closing/*`, `close`, `reopen` | 🟡 `close_period` (+ `approve_material_loss`) | File 05 §2.2 |
| Phế phẩm | `POST /scrap/records` | ✅ `production:edit` | |
| Tái chế | tạo / cân / nhận cuộn / hoàn thành | ✅ `production:edit` | `M/recycling/recycling.route.js:12-15` |
| Kho | chuyển kho, thêm/xóa dòng tồn, tạo/xác nhận/hủy phiếu xuất | ✅ `inv_*` | `M/inventory/inventory.route.js:15-25` |
| Kho | `POST /inventory/adjust` | 🟡 `checkPerm` trong controller | `M/inventory/inventoryController.js:379` |
| Kho | `POST /outbound-slips/reverse` | 🟡 chỉ Admin | `inventoryController.js:572` |
| Lịch làm việc | `PUT /work-schedules`, `/bulk` | ✅ `workschedule:edit` | |

**Kết luận:** không tìm thấy route GHI nào 🔴. Mọi route ghi đều có kiểm quyền, ở route hoặc trong controller.

### 2.2 Các route ĐỌC

| Nhóm | Kiểm quyền | Ghi chú |
|---|---|---|
| User, role | ✅ `canReadUsers` / `canReadRoles`; role của chính mình thì xem được quyền hiệu lực | `user.route.js:10`, `role.route.js:13`, `:33-35` |
| Khách hàng | ✅ cần quyền xem khách / đơn / giao; ẩn liên hệ qua `hideCustomerContact` | `masterData.route.js:45-47` |
| Cài đặt + lịch sử cài đặt | ✅ chỉ Admin | `lookup.route.js:12-13` |
| Đơn hàng | ✅ `canReadOrders`; ẩn tiền nếu không có quyền | `salesOrderController.js:28`, `:78` |
| Phiếu giao | 🔓 xem được, **ẩn tiền** nếu không có quyền | `deliveryController.js:99`, `:127`, `:153`, `:209` |
| Phiếu thu, công nợ | 🟡 `canViewAmounts`; `customerSummary` chỉ trả mức cảnh báo, không lộ số | `paymentReceiptController.js:98-243` |
| Báo cáo giám đốc, sản lượng | ✅ `requireAnyPerm` | `report.route.js:10-12` |
| Dashboard | 🔓 xem được, ẩn tài chính nếu không có quyền | `dashboardController.js:89-92` |
| **Máy, kho, khu vực, vị trí, ca, nhân viên** | 🔓 **mở cho mọi tài khoản** (chú thích: dropdown và app mobile cần) | `masterData.route.js:41-43` |
| **Lệnh SX** (chi tiết, phân công, NVL, Gantt, thực thi), **BOM, quy trình, sản phẩm, tệp đính kèm, kho, phế, tái chế, kế hoạch, lookups** | 🔓 chỉ cần đăng nhập | các file `*.route.js` |
| **Báo cáo KPI, chi tiết, máy, nhân viên** | 🔓 chỉ cần đăng nhập | `report.route.js:6-14` |

## 3. Phát hiện

| # | Mức | Vấn đề | Bằng chứng | Hướng xử lý gợi ý |
|---|---|---|---|---|
| B1 | **Cao** | **Phạm vi dữ liệu chỉ áp ở 4 chỗ:** danh sách LSX, danh sách tồn, chốt lệnh, một báo cáo. Các đường đọc khác bỏ qua phạm vi: chi tiết LSX theo id, phân công, Gantt, thực thi, `task-by-code`, báo cáo KPI/máy/nhân viên, phế, lịch sử kho. Người bị giới hạn "Nhà máy thổi" vẫn xem được dữ liệu nhà máy cắt nếu biết id hoặc gọi API khác | `grep getDataScope`: `inventoryController.js:24`, `closingController.js:67,130,255`, `productionController.js:441`, `reportController.js:883` | Đưa phạm vi vào một hàm truy vấn dùng chung. Viết test "user phạm vi A gọi id của B → 404" |
| B2 | **Cao** | **Phạm vi lỗi thì mở hết (fail-open).** Kiểu CUSTOM trả `1=1`; chọn FACTORY/WAREHOUSE mà để trống giá trị cũng trả `1=1` | `DS:38-39`, `DS:44-45`, `DS:49-52` | Chưa cấu hình xong thì trả `1=0` (chặn), và báo lỗi khi lưu role |
| B3 | Trung bình | **SQL ghép chuỗi** trong `getDataScope` (`'${escapeSql(val)}'`). Giá trị lấy từ cấu hình role, chỉ người có `sys:roles:edit` sửa được, nên khó khai thác. Nhưng đây là ngoại lệ duy nhất với luật "SQL luôn dùng tham số", và tên cột cũng được chèn thẳng | `DS:6`, `DS:40`, `DS:46` | Trả `{ sql, params }` dùng `$n` |
| B4 | Trung bình | **Quyền riêng của user ghi đè quyền role** từng hành động, không có giao diện cảnh báo. Một user có thể được cấp quyền ngoài role mà người quản lý role không biết | `RA:46-54` | Hiển thị "quyền riêng" ở màn user; ghi log khi đổi |
| B5 | Thấp (hiện tại) | **Tệp đính kèm không lọc loại tệp.** `content_type` do client gửi, lưu base64 trong DB, ai đăng nhập cũng tải được, ai có `products:edit` thì đẩy tệp tối đa 10MB tùy ý. Web hiện **không dùng** API này: `productFiles` trong `src/mesApi.js:48-53` không có chỗ nào gọi. Khi làm màn xem tệp, mở `text/html` hoặc `image/svg+xml` dạng dataURL có thể bị XSS | `M/engineering/productController.js:309-331`; `app.js:66` | Whitelist loại tệp (ảnh, PDF), kiểm magic bytes, tải về với `Content-Disposition: attachment` |
| B6 | Trung bình | **Báo cáo nhân viên:** chỉ chặn tài khoản gắn `linked_worker`. Tài khoản không gắn công nhân, không có quyền báo cáo, vẫn xem được năng suất mọi người | `reportController.js:437-456` | Thêm `requireAnyPerm` cho `/reports/employees*`, `/reports/kpi`, `/reports/machines` |
| B7 | Thấp | **Danh mục nhân viên mở cho mọi tài khoản**, có số điện thoại | `masterData.route.js:41-43`; bảng `employees` cột `phone` | Ẩn `phone` khi không có `md_employees:view`, giống `hideCustomerContact` |
| B8 | Thấp | **Quyền viết ở 2 kiểu:** chuỗi `module:action` ở route, và kiểm động ở controller (chốt lệnh, tiền, kho). Người sửa sau dễ quên dòng kiểm trong controller | `production.route.js:40-41`; `inventory.route.js:21` | Gom về middleware; thêm test phân quyền cho mỗi route |
| B9 | Thấp | `canEditAmounts`: có `view_amounts` thì coi như được GHI tiền, trừ khi `fields.amounts = 'view'`. Nghĩa là "được xem" mặc định kéo theo "được sửa" | `money.js:15-21` | Tách quyền `edit_amounts` riêng (chủ dự án quyết) |

Đã nêu ở File 04, không lặp lại: tài khoản `admin` mật khẩu mặc định (`authController.js:197-206`), domain CORS viết cứng (`app.js:26`).

## 4. Điểm tốt nên giữ
- Mọi route ghi đều kiểm quyền ở backend (§2.1). Có chú thích cho thấy lỗ cũ đã được vá ("trước đây không kiểm", `masterData.route.js:37-39`).
- Tiền được ẩn nhất quán qua một hàm dùng chung `money.js`, kể cả trong thông báo lỗi (`deliveryController.js:852`).
- Phiên bị thu hồi ngay khi đăng xuất hoặc đổi mật khẩu; tài khoản bị khóa thì token cũ cũng hết hiệu lực (`RA:21-35`).
- Kiểm tham số `:id` là UUID trước khi chạm DB (`router.param(... uuidParam)`).

## 5. Đối chiếu với giao diện
- Web ẩn nút theo `can(app, action)`, cùng tên quyền với backend (`masterData.route.js:36`). Chưa thấy chỗ nào web cho bấm mà backend chặn ngược lại. **Cần xác nhận lại** bằng test thực tế với từng role (File 07).
- App mobile đọc danh mục máy, ca, kho mà không cần quyền riêng. Đây là lý do các route đọc danh mục để mở. Nếu đóng lại (B7) thì phải cấp quyền đọc cho role công nhân.

## 6. Việc cần chủ dự án quyết
1. Phạm vi dữ liệu (B1, B2): có cần chặn thật theo nhà máy/kho không, hay hiện tại mọi người xem chung là chấp nhận được?
2. "Xem tiền" có nên kéo theo "sửa tiền" không (B9)?
3. Báo cáo KPI, máy, nhân viên: role nào được xem (B6)?
