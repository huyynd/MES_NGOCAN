# 08 — Hiệu năng

> Ngày 2026-12-02. Đo trên DB **`mes` ở localhost** (PostgreSQL 17.10), chỉ đọc: kết nối đặt `default_transaction_read_only`, chạy trong `BEGIN READ ONLY` rồi ROLLBACK, chỉ SELECT và `EXPLAIN ANALYZE`. Không nối PRD. Script nằm ngoài repo.
> **Giới hạn quan trọng:** DB máy rất nhỏ (19 MB, bảng lớn nhất 3.283 dòng). Bảng nhỏ thì PostgreSQL luôn chọn quét toàn bảng (Seq Scan), nên `EXPLAIN` ở đây **không chứng minh được index nào là cần**. Phần "thiếu index" dưới đây là dự báo khi dữ liệu lớn lên. Muốn chắc chắn, cần số dòng PRD (câu SELECT ở §6).

## 1. Kích thước dữ liệu (DB máy)

| Bảng | Số dòng | Tổng dung lượng | Trong đó index | Lượt quét toàn bảng | Lượt dùng index |
|---|---|---|---|---|---|
| `inventory_transactions` | 3.283 | 1,7 MB | 504 kB | 65 | 160 |
| `production_orders` | 509 | 928 kB | 408 kB | 281 | 17.260 |
| `inventory_stock` | 1.244 | 872 kB | 464 kB | 109 | 836 |
| `production_tasks` | 1.510 | 872 kB | 448 kB | 109 | 84.238 |
| `sales_order_items` | 544 | 400 kB | 136 kB | 52 | 20.683 |
| `products` | 32 | 176 kB | 160 kB | **16.770** | 176 |
| `delivery_notes` | 96 | 104 kB | 80 kB | 433 | 2.948 |

Nhận xét: index chiếm khoảng một nửa dung lượng ở hầu hết các bảng, một phần do index trùng (§2). `products` bị quét toàn bảng 16.770 lần: bảng chỉ có 32 dòng nên rẻ, nhưng con số này cho thấy sản phẩm bị tra lặp lại rất nhiều lần, có thể do truy vấn trong vòng lặp (§4).

## 2. Index trùng: đã xác nhận trên DB

Truy vấn `pg_index`, gom theo cùng bảng, cùng cột, cùng điều kiện. Tìm được **14 nhóm trùng** (File 02 §4.2 dự đoán 11):

| Bảng | Các index trùng nhau |
|---|---|
| `bom_lines` | `idx_bl_bom`, `idx_bomlines_bom` |
| `delivery_note_items` | `idx_dni_delivery_note`, `idx_dni_dn`, `idx_dni_note` (3 cái) |
| `delivery_notes` | `idx_dn_sales_order`, `idx_dn_so` |
| `inventory_stock` | `idx_ist_product`, `idx_stock_product` |
| `inventory_stock` | `idx_ist_location`, `idx_stock_location` |
| `inventory_transactions` | `idx_itx_product`, `idx_trx_product` |
| `inventory_transactions` | `idx_itx_ref`, `idx_trx_ref_code` |
| `outbound_slip_lines` | `idx_obsl_slip`, `idx_osl_slip` |
| `outbound_slips` | `idx_obs_po`, `idx_os_prod_order` |
| `production_order_materials` | `idx_pom_po`, `idx_pom_production_order` |
| `production_order_materials` | `idx_pom_mat`, `idx_pom_material` |
| `production_orders` | `idx_po_sales_order_item`, `idx_po_soi` |
| `production_orders` | `idx_po_sales_order`, `idx_po_so` |
| `sales_order_items` | `idx_soi_order`, `idx_soi_sales_order` |

Mỗi nhóm chỉ cần giữ 1 index. Bỏ các index trùng giúp ghi nhanh hơn một chút và giảm dung lượng. Rủi ro thấp vì không thay đổi kết quả truy vấn.

**Index chưa từng được dùng:** 40 index có `idx_scan = 0` (không tính unique, khóa chính), phần lớn chính là bản trùng ở trên. Ngoài ra có `idx_products_code_trgm` và `idx_products_name_trgm`: tên gọi là trigram nhưng thực chất là btree (File 02), nên không dùng được cho `ILIKE '%x%'`. Thống kê chưa từng reset (`stats_reset = null`). Lưu ý: DB máy không phản ánh cách dùng thật, nên **không xóa index "không dùng" dựa trên số liệu máy**, trừ các bản trùng.

## 3. EXPLAIN các truy vấn hay dùng

| Truy vấn | Kế hoạch | Thời gian | Nhận xét |
|---|---|---|---|
| Lịch sử kho 30 ngày, lọc `(created_at AT TIME ZONE ...)::date` | Seq Scan, bỏ 1.838 dòng | 4,4 ms | **Biểu thức trên cột làm mất khả năng dùng index** (`inventoryController.js:302-303`). Bảng này lớn nhanh nhất. Khi dữ liệu nhiều sẽ chậm dần |
| Lịch sử kho mới nhất 300 dòng | Seq Scan + sort | 0,8 ms | Không có index `created_at` |
| Tra dòng phân công theo mã (`task_code`, quét QR) | Seq Scan, bỏ 1.510 dòng | 1,7 ms | **Không có index trên `task_code`** (`productionController.js:891`). Được gọi mỗi lần quét tem |
| Dòng phân công theo trạng thái / ngày | Seq Scan | < 0,3 ms | Ổn ở cỡ hiện tại |
| Danh sách LSX (sắp theo `created_at`) | Seq Scan + sort | 2,9 ms | |
| Phiếu giao theo ngày, đơn theo trạng thái, phế theo ngày, cuộn theo lô, tìm sản phẩm | Seq Scan | < 0,4 ms | Bảng nhỏ, chưa cần index |

## 4. Hiệu năng ở tầng code

| # | Mức | Vấn đề | Bằng chứng | Hướng xử lý gợi ý |
|---|---|---|---|---|
| H1 | **Trung bình** | **Danh sách không phân trang:** đơn hàng, phiếu giao, phiếu thu, tồn kho, tái chế trả về toàn bộ dòng. LSX phân trang tùy chọn: không gửi `limit` thì trả hết | `exports.list` trong `salesOrderController.js`, `deliveryController.js`, `paymentReceiptController.js`, `inventoryController.js`, `recyclingController.js` (không có `LIMIT`); `productionController.js:437-438` | Phân trang mặc định (ví dụ 200 dòng) kèm lọc theo ngày |
| H2 | Trung bình | **Truy vấn trong vòng lặp (N+1):** 51 chỗ `await ...query` nằm trong `for ... of`. Nhiều nhất ở `deliveryController.js` (14) và `productionController.js` (13) | grep `for (const ... of` + `await .*query` | Phần lớn chạy trong transaction để ghi từng dòng nên chấp nhận được. Nên soát các đường **đọc** (danh sách, báo cáo) trước |
| H3 | Trung bình | **Mỗi request đọc lại toàn bộ bảng `roles`** để tính quyền kế thừa, cộng 2 truy vấn kiểm phiên và user. Ít nhất 3 truy vấn trước khi vào xử lý thật | `requireAuth.js:21-42`; `roleController.js` `calculateEffectivePermissions` (`SELECT ... FROM roles` không lọc) | Cache quyền theo `role_id` vài chục giây, xóa cache khi lưu quyền |
| H4 | Thấp | `/lookups` chạy 11 truy vấn mỗi lần gọi, trả toàn bộ sản phẩm, khách, nhân viên, kho… Web gọi khi mở app | `lookupController.js:38-70` | Cache phía client; tách lookup theo màn |
| H5 | Thấp | Pool kết nối `max: 10` | `backend/src/core/db.js:20` | Đủ cho quy mô hiện tại. Xem lại khi nhiều người dùng mobile cùng lúc |
| H6 | Thấp | Tệp đính kèm lưu base64 trong DB. Hiện có **0 tệp** trên DB máy, nên chưa ảnh hưởng | `SELECT count(*) FROM product_attachments` = 0 | Như File 04 rủi ro 10 |
| H7 | Thấp | Báo cáo tính trực tiếp trên bảng giao dịch, không có bảng tổng hợp theo kỳ | `reportController.js` | Chỉ cần khi dữ liệu vài trăm nghìn dòng |

Điểm tốt: đã có `compression` (`app.js:25`), giới hạn kích thước body, và lịch sử kho đã phân trang với tối đa 2.000 dòng (`inventoryController.js:306`).

## 5. Đề xuất index (theo thứ tự ưu tiên)

| Ưu tiên | Đề xuất | Lý do |
|---|---|---|
| 1 | Bỏ 15 index trùng ở §2 (giữ 1 trong mỗi nhóm), qua file migration | Đã xác nhận trùng trên DB, không đổi kết quả |
| 2 | Index `production_tasks(task_code)` | Quét QR tra theo mã, gọi thường xuyên. Nên là UNIQUE nếu mã là duy nhất (**Cần xác nhận lại**) |
| 3 | Index `inventory_transactions(created_at DESC)`, và sửa điều kiện lọc ngày thành dạng khoảng `created_at >= $1 AND created_at < $2` thay vì ép kiểu cột | Bảng lớn nhanh nhất; câu lọc hiện tại không dùng được index |
| 4 | Index `products` dạng trigram thật (`pg_trgm`, GIN) nếu danh mục sản phẩm vượt vài nghìn dòng | Hiện 32 dòng, chưa cần |
| 5 | `delivery_notes(delivery_date)`, `sales_orders(status)`, `daily_scrap_records(record_date)` | Chỉ khi PRD cho thấy bảng lớn |

Mọi thay đổi index phải đi qua file migration, và thử trên DB test trước.

## 6. Cần số liệu PRD (chủ dự án tự chạy)
Máy này không vào được PRD. Để chốt mục 3–5 ở §5, cần kết quả câu sau trên PRD (chỉ đọc):

```sql
SELECT relname, n_live_tup, pg_size_pretty(pg_total_relation_size(relid)) AS total,
       seq_scan, idx_scan
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15;
```

## 7. Kết luận
Ở cỡ dữ liệu hiện tại, mọi truy vấn đo được đều dưới 5 ms. **Hiệu năng chưa phải vấn đề.** Việc nên làm sớm, ít rủi ro:
1. Bỏ index trùng.
2. Thêm index `task_code`.
3. Sửa cách lọc ngày của lịch sử kho.
4. Phân trang mặc định cho các danh sách (H1). Đây là việc quan trọng nhất về lâu dài: ví dụ đơn hàng và phiếu giao tăng theo thời gian, mà hiện mỗi lần mở màn đều tải toàn bộ.
