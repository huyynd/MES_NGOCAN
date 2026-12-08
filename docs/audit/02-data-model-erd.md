# 02 — Mô hình dữ liệu & ERD

> Nguồn duy nhất: `backend/migrations/schema_consolidated.sql` (2.892 dòng), viết tắt **`S:<dòng>`** bên dưới, cùng `backend/migrations/manual/*.sql`.
> Schema gồm 2 phần: phần nền là bản dump `pg_dump` (dòng 1–2160), phần **POST-MIGRATION** (từ khoảng dòng 2170) là các bước `ALTER`/`CREATE ... IF NOT EXISTS` nối thêm dần.
> Tổng cộng **44 bảng**, không dùng ORM, không có VIEW. Có 5 hàm trigger: `gen_code_trg`, `set_updated_at`, `trg_unit_upper`, `trg_output_unit_upper`, `trg_po_status_dates`.

## 1. Danh sách bảng theo nhóm

### 1.1 Master Data (dữ liệu gốc)
| Bảng | Vai trò | Cột đáng chú ý | Vị trí |
|---|---|---|---|
| `products` | Sản phẩm / NVL / BTP / TP chung một bảng | `product_type`, `product_types` (jsonb), `tracking_type` ('Theo lô'/'Theo serial'), `is_pqc_required`, `attributes` (jsonb), `warehouse_limits` (jsonb), `min_quantity` | S:561 |
| `product_attachments` | Tệp đính kèm, **lưu thẳng nội dung trong cột `data text`** (base64) | `data`, `is_image` | S:432 |
| `boms` / `bom_lines` | Định mức NVL / công thức pha màu | `bom_type`, `output_quantity`, `ratio_percent`, `process_id` | S:112, S:96 |
| `tech_processes` / `process_steps` | Quy trình công nghệ và các bước | `machine_ids`, `input_product_ids`, `inputs` (**jsonb**), `yield_percent`, `scrap_percent`, `duration_minutes` | S:718, S:394 |
| `machines` | Máy | `factory` ('Nhà máy thổi'/'Nhà máy cắt'), `capacity_per_hour`, `expected_lifespan_hours` | S:326 |
| `customers` | Khách hàng | `customer_type` ('Khách sỉ'/'Khách lẻ') | S:147 |
| `employees` | Nhân viên xưởng | `factory`, `skill_level` | S:219 |
| `shifts` | Ca làm việc | `start_time`, `end_time` | S:700 |
| `warehouses` / `zones` / `locations` | Kho → Khu vực → Vị trí | `warehouse_type` ('NVL','BTP','TP','Phế liệu'), cờ `allow_*`, `require_qc`, `require_approval`, `outbound_method` | S:769, S:833, S:298 |
| `app_settings` | Cài đặt dạng key/value jsonb | `key`, `value` | S:2304 |

### 1.2 Bán hàng & tài chính (Sales / AR)
| Bảng | Vai trò | Vị trí |
|---|---|---|
| `sales_orders` / `sales_order_items` | Đơn hàng và dòng hàng. Dòng có `specs`/`spec_key`, `mix_ratio`, `material_type`, `unit_price`, `planned_qty`, ngày kế hoạch/thực tế; đơn có `has_vat` (S:2490) | S:666, S:623 |
| `delivery_notes` / `delivery_note_items` | Phiếu giao và dòng. Có `paid_amount`, `returned_amount`, `actual_quantity`, `returned_qty` | S:186, S:168 |
| `delivery_returns` / `delivery_return_items` | Trả hàng, mỗi dòng trả trỏ về giao dịch kho gốc (`source_trx_id`) | S:2585, S:2596 |
| `payment_receipts` | Phiếu thu theo khách. **`sales_order_ids uuid[]`** là mảng, không có khóa ngoại | S:2431 |
| `delivery_payments` | Phân bổ tiền thu vào từng phiếu giao (`receipt_id`, `from_opening`, hủy mềm) | S:2382 |
| `customer_opening_balances` / `opening_balance_payments` | Công nợ đầu kỳ và phần thu trừ vào nợ đầu kỳ | S:2661, S:2673 |

### 1.3 Production / WO (sản xuất)
| Bảng | Vai trò | Vị trí |
|---|---|---|
| `production_orders` | Lệnh sản xuất (LSX). Có `specs`, `spec_key`, `group_key`, `mix_ratio`, `finishing` (jsonb), `posted_qty`, `inventory_posted`, `materials_issued`, `nvl_strict`, `completed_at`/`cancelled_at` | S:488 |
| `production_tasks` | Công đoạn / task của LSX (`stage` 'Thổi'/'Cắt'), `actual_qty`, `scrap_qty`, `posted_qty`, `roll_code`, `output_product_id`, `posted_location_id` | S:532 |
| `production_order_materials` | NVL **kế hoạch / yêu cầu** cho LSX (`requested_initial`) | S:473 |
| `production_material_usage` | NVL **thực dùng** của LSX (unique theo LSX + vật tư) | S:459 |
| `production_roll_usage` | Cuộn BTP đã dùng cho công đoạn cắt (`qty_used`, `qty_written_off`, `roll_code` NULL = "Không rõ cuộn") | S:2325 |
| `production_roll_counters` | Bộ đếm số cuộn theo LSX + công đoạn | S:2840 |
| `material_returns` / `material_return_items` | Trả NVL thừa về kho | S:2687, S:2697 |
| `work_schedules` | Lịch làm việc của nhân viên theo ngày/ca, kèm giờ vào/ra | S:804 |

### 1.4 Quality / QC (chất lượng)
| Bảng | Vai trò | Vị trí |
|---|---|---|
| `daily_scrap_records` / `daily_scrap_items` | Phế phẩm theo **công nhân + ngày** (`finished_qty`, `scrap_qty`) | S:2179, S:2189 |
| `recycling_tickets` / `recycling_rolls` | Phiếu tái chế phế liệu (cân, nhận, hao hụt `loss_qty`) | S:2226, S:2248 |

> **Không có bảng QC riêng** (không có phiếu kiểm, tiêu chí, kết quả đo hay mã lỗi NG). Các cờ `products.is_pqc_required` và `warehouses.require_qc` có trong schema nhưng chưa có bảng nào lưu kết quả kiểm. Cần xác nhận lại hai cờ này có được code dùng không (sẽ soát ở File 03).

### 1.5 Inventory / WIP (kho / bán thành phẩm)
| Bảng | Vai trò | Vị trí |
|---|---|---|
| `inventory_stock` | Tồn hiện tại theo (SP, vị trí, `spec_key`, `lot_code`), có `prod_order_id`, `counted_qty` | S:239 |
| `inventory_transactions` | Sổ giao dịch kho (`trx_type`, `quantity`, `delta` có dấu, `ref_code` dạng text, `created_by`) | S:263 |
| `inventory_rolls` | Tồn **theo từng cuộn** (`stage` 1 = Thổi/BTP, 2 = Cắt/TP), `qty_remaining` ≥ 0 | S:2820 |
| `inventory_roll_moves` | Biến động theo cuộn, nối với giao dịch kho (`trx_id`) và với biến động gốc (`source_move_id`) | S:2853 |
| `outbound_slips` / `outbound_slip_lines` | Phiếu xuất kho (cho LSX hoặc phiếu giao), trạng thái mặc định 'Chờ xuất' | S:363, S:348 |

### 1.6 User / System
| Bảng | Vai trò | Vị trí |
|---|---|---|
| `users` | Tài khoản. Có `permissions` jsonb riêng, `team` text, `linked_worker` text, `token_version` | S:736, S:2538 |
| `roles` | Vai trò có cây cha-con (`parent_id`), `permissions` jsonb, `is_admin` | S:603 |
| `revoked_tokens` | JWT đã thu hồi (`jti`, `expires_at`) | S:2539 |

> **Không có bảng audit log** (grep `audit|history|_log` trong schema không ra kết quả). Dấu vết duy nhất còn lại là `created_by`/`created_by_name` trên một số bảng phiếu và `inventory_transactions`.

## 2. ERD (Mermaid)

Sơ đồ bỏ các cột phụ, chỉ giữ khóa và quan hệ. Đường nét đứt `..` là **quan hệ logic không có khóa ngoại** trong DB.

```mermaid
erDiagram
  %% ===== Master data =====
  warehouses ||--o{ zones : "warehouse_id"
  warehouses ||--o{ locations : "warehouse_id (CASCADE)"
  zones ||--o{ locations : "zone_id"
  products ||--o{ boms : "product_id"
  boms ||--o{ bom_lines : "bom_id (CASCADE)"
  products ||--o{ bom_lines : "material_id"
  tech_processes ||--o{ boms : "process_id"
  products ||--o{ tech_processes : "product_id"
  tech_processes ||--o{ process_steps : "process_id (CASCADE)"
  products ||--o{ process_steps : "input/output_product_id"
  machines ||--o{ process_steps : "machine_id"
  products ||--o{ product_attachments : "CASCADE"
  roles ||--o{ roles : "parent_id"
  roles ||--o{ users : "role_id"
  employees ||--o{ work_schedules : "CASCADE"
  shifts ||--o{ work_schedules : "shift_id"

  %% ===== Sales =====
  customers ||--o{ sales_orders : "customer_id"
  sales_orders ||--o{ sales_order_items : "CASCADE"
  products ||--o{ sales_order_items : "product_id"
  sales_orders ||--o{ delivery_notes : "sales_order_id"
  customers ||--o{ delivery_notes : "customer_id"
  delivery_notes ||--o{ delivery_note_items : "CASCADE"
  sales_order_items ||--o{ delivery_note_items : "sales_order_item_id"
  delivery_notes ||--o{ delivery_returns : ""
  delivery_returns ||--o{ delivery_return_items : "CASCADE"
  inventory_transactions ||--o{ delivery_return_items : "source_trx_id"
  customers ||--o{ payment_receipts : "customer_id"
  payment_receipts ||--o{ delivery_payments : "receipt_id"
  delivery_notes ||--o{ delivery_payments : "delivery_note_id"
  customers ||--|| customer_opening_balances : "UNIQUE"
  payment_receipts ||--o{ opening_balance_payments : "receipt_id"
  payment_receipts }o..o{ sales_orders : "sales_order_ids uuid[] (không FK)"

  %% ===== Production =====
  sales_orders ||--o{ production_orders : "sales_order_id"
  sales_order_items ||--o{ production_orders : "SET NULL"
  products ||--o{ production_orders : "product_id"
  machines ||--o{ production_orders : "machine_id"
  production_orders ||--o{ production_tasks : "CASCADE"
  machines ||--o{ production_tasks : "machine_id"
  production_orders ||--o{ production_order_materials : "CASCADE"
  production_orders ||--o{ production_material_usage : "CASCADE"
  production_orders ||--o{ production_roll_usage : ""
  production_orders ||--o{ production_roll_counters : "CASCADE"
  production_orders ||--o{ material_returns : ""
  material_returns ||--o{ material_return_items : "CASCADE"
  production_tasks }o..o{ production_roll_usage : "task_code (không FK)"
  employees }o..o{ production_tasks : "assigned_worker (text) / assigned_worker_id (không FK)"

  %% ===== Inventory =====
  products ||--o{ inventory_stock : ""
  locations ||--o{ inventory_stock : ""
  production_orders ||--o{ inventory_stock : "prod_order_id"
  products ||--o{ inventory_transactions : ""
  locations ||--o{ inventory_transactions : ""
  products ||--o{ inventory_rolls : ""
  locations ||--o{ inventory_rolls : ""
  inventory_transactions ||--o{ inventory_roll_moves : "trx_id (CASCADE)"
  inventory_roll_moves ||--o{ inventory_roll_moves : "source_move_id"
  production_orders ||--o{ outbound_slips : "SET NULL"
  delivery_notes ||--o{ outbound_slips : "delivery_note_id"
  outbound_slips ||--o{ outbound_slip_lines : "CASCADE"
  inventory_transactions }o..o{ production_orders : "ref_code text (không FK)"

  %% ===== QC / Scrap =====
  daily_scrap_records ||--o{ daily_scrap_items : "CASCADE"
  employees ||--o{ daily_scrap_records : "employee_id"
  recycling_tickets ||--o{ recycling_rolls : "CASCADE"
  warehouses }o..o{ recycling_tickets : "scrap/import_warehouse_id (không FK)"
```

## 3. Khóa ngoại, bảng trung gian, sinh mã

- **Bảng trung gian / phân bổ:** `delivery_payments` (phiếu thu ↔ phiếu giao), `opening_balance_payments` (phiếu thu ↔ nợ đầu kỳ), `production_roll_usage` (LSX/task ↔ cuộn), `inventory_roll_moves` (giao dịch kho ↔ cuộn), `delivery_return_items` và `material_return_items` (trỏ về `inventory_transactions` gốc).
- **Xóa dây chuyền (`ON DELETE CASCADE`):** xóa LSX sẽ xóa task, NVL kế hoạch, NVL thực dùng, bộ đếm cuộn (S:2015, 2031, 2087, 2841). Xóa kho sẽ xóa luôn các vị trí (S:1911). Thực tế code chủ yếu xóa mềm bằng `is_deleted`, nhưng nếu có lệnh `DELETE` cứng thì dây chuyền này sẽ chạy. Cần xác nhận lại ở File 03.
- **Sinh mã tự động bằng trigger** `gen_code_trg` (S:39, viết lại ở S:2353 và S:2506): KH, PG, NV, VT, MC, LSX, SP, DH, CA, QT, K, BOM, PTT (S:1624–1708, S:2454). Cách tính mã là `MAX(phần số) + 1` (S:~55). Nếu hai giao dịch chèn cùng lúc có thể tính ra cùng một mã. Ràng buộc UNIQUE sẽ chặn lại nên không sai dữ liệu, nhưng người dùng nhận lỗi. Cần xác nhận lại bản S:2506 đã có khóa chống tranh chấp chưa.
- **Trùng tiền tố mã:** `locations` và `roles` đều dùng tiền tố `'VT'` (S:1652, S:1680). Hai bảng khác nhau nên không đụng nhau, nhưng dễ gây nhầm cho người đọc.
- **Trigger nghiệp vụ trong DB:** `trg_po_status_dates` tự ghi `completed_at`/`cancelled_at` khi đổi trạng thái LSX (S:2782–2794). `unit_upper` tự viết hoa đơn vị tính trên nhiều bảng (S:2711–2751).

## 4. Cảnh báo ràng buộc dữ liệu

### 4.1 Thiếu khóa ngoại
| # | Cột | Vấn đề | Vị trí |
|---|---|---|---|
| F1 | `production_orders.assigned_worker_id`, `production_tasks.assigned_worker_id` | uuid nhưng **không có FK** tới `employees` hay `users` | S:2175-2176 |
| F2 | `production_tasks.assigned_worker`, `production_orders.assigned_worker`, `users.linked_worker`, `users.team`, `daily_scrap_records.worker_name` | Liên kết người bằng **chuỗi tên**. Unique phế phẩm còn đặt trên `(worker_name, record_date)` | S:532, S:736, S:2187 |
| F3 | `payment_receipts.sales_order_ids uuid[]` | Mảng id không có toàn vẹn tham chiếu | S:2431 |
| F4 | `inventory_transactions.ref_code` | Nối với LSX/phiếu bằng mã text, không phải FK | S:263, index S:1323 |
| F5 | `production_roll_usage.roll_product_id`, `.location_id`, `.task_code` | Không có FK (chỉ `production_order_id` có FK) | S:2325-2337 |
| F6 | `recycling_tickets.scrap_warehouse_id`, `.import_warehouse_id`, `.product_id`, `.created_by` (varchar) | Không có FK | S:2226-2246 |
| F7 | `process_steps.machine_ids`, `.input_product_ids`, `.inputs` (jsonb) | Danh sách id nằm trong JSON, song song với các cột FK `machine_id`/`input_product_id` cũ | S:394 |
| F8 | `inventory_transactions.created_by`, `delivery_returns.created_by`, `material_returns.created_by`, `delivery_payments.created_by` | uuid không có FK tới `users`, lại lưu kèm `created_by_name` | S:2556, S:2585, S:2687, S:2382 |
| F9 | `material_returns.production_order_id`, `production_roll_usage.production_order_id`, `delivery_returns.delivery_note_id` | Có FK nhưng **không có ON DELETE**: xóa cứng LSX hay phiếu giao sẽ bị chặn, trong khi các bảng con khác lại CASCADE → hành vi không nhất quán | S:2690, S:2327, S:2588 |

### 4.2 Thiếu hoặc trùng index
- **Index bị trùng** (cùng cột, khác tên) do hai lớp schema chồng nhau: `idx_bl_bom` và `idx_bomlines_bom` (S:1218, 1232); `idx_dni_dn`, `idx_dni_note` và `idx_dni_delivery_note` (S:1267, 1274, 2265); `idx_dn_so` và `idx_dn_sales_order`; `idx_po_so` và `idx_po_sales_order`; `idx_po_soi` và `idx_po_sales_order_item`; `idx_pt_po` và `idx_tasks_po`; `idx_ist_product`, `idx_stock_product` và `idx_stock_speckey` (tiền tố product_id); `idx_itx_ref` và `idx_trx_ref_code`; `idx_obsl_slip` và `idx_osl_slip`; `idx_obs_po` và `idx_os_prod_order`; `idx_pom_po` và `idx_pom_production_order`. Các index thừa làm chậm thao tác ghi.
- **Tên gây hiểu nhầm:** `idx_products_code_trgm` và `idx_products_name_trgm` thực chất là btree trên `lower(...)`, không phải trigram (S:1477, 1484). Tìm kiếm kiểu `ILIKE '%x%'` sẽ không dùng được hai index này.
- **Có thể thiếu index:** `inventory_transactions.created_at` (báo cáo theo kỳ), `production_tasks.planned_date`, `production_tasks.status`, `production_tasks.task_code` (route `task-by-code` tra theo mã), `delivery_notes.delivery_date`, `sales_orders.status`, `daily_scrap_records.record_date`, `inventory_roll_moves.lot_code`. Cần xác nhận lại bằng `EXPLAIN` trên dữ liệu thật.

### 4.3 Enum gõ cứng (CHECK chuỗi tiếng Việt)
Toàn bộ trạng thái và loại được lưu dưới dạng **chuỗi tiếng Việt có dấu** và khóa bằng CHECK. Muốn thêm trạng thái hay đổi tên hiển thị đều phải viết migration và sửa code:

| Cột | Giá trị | Vị trí |
|---|---|---|
| `production_orders.status` | Chờ duyệt, Đã lên kế hoạch, Chờ nguyên vật liệu, Đang sản xuất, Hoàn thành, Đã hủy | S:524 |
| `production_orders.shift` | **'Ca 1','Ca 2','Ca 3'**. Gõ cứng, trong khi hệ thống đã có bảng `shifts` | S:523 |
| `production_tasks.stage` | **'Thổi','Cắt'**. Gõ cứng theo công nghệ bao bì nhựa của khách hiện tại | S:552 |
| `inventory_rolls.stage` | `1`/`2` (1 = Thổi, 2 = Cắt). Cùng một khái niệm nhưng kiểu khác với `production_tasks.stage` | S:2827 |
| `production_tasks.status` | Chờ, Đang sản xuất, Dừng sản xuất, Hoàn thành, Đã hủy | S:553 |
| `sales_orders.status` | Mới, Đang sản xuất, Hoàn thành sản xuất, Chuyển hàng 1 phần, Đang vận chuyển, Đã vận chuyển chưa thanh toán, Đã thanh toán, Hoàn thành, Đã hủy | S:680 |
| `delivery_notes.status` | Bản nháp, Giao hàng, Đã xuất hóa đơn, Chờ thanh toán, Đã thanh toán 1 phần, Đã thanh toán, Đã hủy. Mặc định 'Đã xuất hóa đơn' | S:192, S:199, S:2222 |
| `machines.factory` | **'Nhà máy thổi','Nhà máy cắt'** | S:339 |
| `warehouses.warehouse_type` | NVL, BTP, TP, Phế liệu | S:2201 |
| `inventory_transactions.trx_type` | Nhập, Xuất, Điều chỉnh, Chuyển kho | S:2562 |
| `customers.customer_type`, `boms.bom_type`, `products.tracking_type` | Khách sỉ/lẻ; Định mức NVL/Công thức pha màu; Theo lô/Theo serial | S:159, 126, 583 |

**Không có CHECK** cho `outbound_slips.status` (mặc định 'Chờ xuất', S:370) và `recycling_tickets.status` (mặc định 'Chờ cân', S:2229). Tập giá trị hợp lệ của hai cột này chỉ nằm trong code.

### 4.4 Cột lưu dữ liệu lẫn lộn / trùng nguồn sự thật
- **Thông số sản phẩm lưu 2 kiểu song song:** các cột cũ `attr_size`, `attr_thickness`, `attr_color` và cặp mới `specs jsonb` + `spec_key text`, cùng có trên `inventory_stock`, `inventory_transactions`, `production_orders`, `sales_order_items` (S:239, 263, 488, 623). File `manual/2026-10-21_2_chay-sua.sql` sinh ra chính để sửa việc `spec_key` của LSX lệch với dòng đơn hàng. Đây là bằng chứng rủi ro này đã từng xảy ra.
- **Tồn kho lưu 3 nơi:** `inventory_stock.quantity` (tổng), `inventory_rolls.qty_remaining` (theo cuộn), và sổ `inventory_transactions` (`quantity` cộng `delta`). Phải giữ cho ba nơi khớp nhau bằng code. Trong repo có script `backend/scripts/verify_stock.js` để đối chiếu, chứng tỏ từng có lệch.
- **Số lượng giao dịch kho có 2 cột:** `quantity` và `delta` có dấu (S:2409). Cần xác nhận lại báo cáo đang dùng cột nào.
- **Tiền phiếu giao lưu dư (denormalized):** `delivery_notes.paid_amount` và `returned_amount` là số tổng hợp từ `delivery_payments` và `delivery_returns`. Có nguy cơ lệch nếu một luồng quên cập nhật.
- **Danh sách id trong JSON:** `process_steps.inputs/machine_ids`, `products.product_types`, `products.warehouse_limits` (chứa `warehouse_id` trong JSON, không có FK).
- **Hai bảng NVL cho LSX:** `production_order_materials` (kế hoạch/yêu cầu) và `production_material_usage` (thực dùng). Có thêm cờ `production_orders.materials_issued` và `nvl_strict`. Ranh giới giữa chúng xử lý ở `materialGate.js` (File 03).
- **Tệp nhị phân trong DB:** `product_attachments.data text` lưu base64 → DB phình to, sao lưu nặng.
- **Kiểu ngày không thống nhất:** bảng nền dùng `timestamp` không múi giờ, bảng POST-MIGRATION dùng `timestamptz`. Riêng cột `DATE` thì `db.js:5` ép trả về chuỗi để tránh lệch ngày.

## 5. Ghi chú về quản lý migration
- Không có bảng lưu phiên bản migration. `migrate.js` kiểm "DB đã dựng chưa" bằng cách xem `products` có tồn tại không. Nếu đã có, chỉ chạy phần sau dấu `-- POST-MIGRATION`, nên mọi câu lệnh trong phần đó phải chạy lại được nhiều lần (`backend/scripts/migrate.js:24-30`).
- Có SQL sửa tay chạy trực tiếp trên Supabase SQL Editor (`manual/*.sql`). Một file tạm **tắt trigger** `trg_production_orders_updated` để khôi phục `updated_at` (`manual/2026-11-13_2_chay-sua.sql:4-12`), và giới hạn theo một mốc giờ cụ thể `2026-11-13 11:09:43+07`. Đây là bản vá dữ liệu một lần, gắn với dữ liệu của khách hiện tại.
- POST-MIGRATION có câu `UPDATE` đổi dữ liệu cũ (ví dụ chuyển giao dịch "Chuyển kho" cũ sang loại mới, S:2558-2563) và ràng buộc thêm với `NOT VALID` (S:2885). Dữ liệu cũ chưa được kiểm theo ràng buộc mới.
