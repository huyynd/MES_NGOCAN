# 03 — Luồng nghiệp vụ, máy trạng thái & quy tắc

> Viết tắt đường dẫn: `PC` = `backend/src/modules/production/productionController.js`, `MG` = `backend/src/modules/production/materialGate.js`, `LIB/` = `backend/src/core/lib/`.
> LSX = Lệnh sản xuất · NVL = nguyên vật liệu · BTP = bán thành phẩm (cuộn) · TP = thành phẩm (bao bì).

## 1. Luồng nghiệp vụ cốt lõi (đầu → cuối)

```mermaid
flowchart LR
  SO[Đơn hàng<br/>sales_orders] -->|planning/generate| PO[LSX<br/>production_orders<br/>nvl_strict=TRUE]
  PO -->|Lưu phân công| T[Công đoạn Thổi / Cắt<br/>production_tasks]
  PO -->|Yêu cầu NVL| SL[Phiếu xuất NVL<br/>outbound_slips 'Đã xuất']
  SL -->|FIFO trừ kho NVL| INV[(inventory_stock<br/>+ transactions<br/>+ rolls)]
  T -->|Hoàn thành Thổi| BTP[Nhập cuộn BTP]
  T -->|Hoàn thành Cắt| CUT[Trừ cuộn BTP<br/>Nhập bao bì TP]
  BTP --> INV
  CUT --> INV
  PO -->|Phiếu trả NVL thừa| MR[material_returns]
  MR --> INV
  PO -->|đủ SL & hết NVL| DONE[LSX Hoàn thành]
  DONE --> DN[Phiếu giao<br/>delivery_notes]
  DN -->|ship: trừ kho TP| INV
  DN --> AR[Phân bổ phiếu thu FIFO<br/>delivery_payments]
  PR[Phiếu thu<br/>payment_receipts] --> AR
```

### 1.1 Đơn hàng → Kế hoạch → LSX
1. Tạo đơn hàng và các dòng hàng. Mỗi dòng mang thông số `specs`/`spec_key`, `mix_ratio`, `material_type` (`backend/src/modules/sales/salesOrderController.js:203-205`). Có thể import đơn từ Excel bằng hai bước xem trước → xác nhận (`backend/src/modules/sales/importController.js`).
2. Màn Kế hoạch lấy các dòng chưa lên kế hoạch (`planningController.js:79` `fromOrders`). `generate` tạo LSX với **`nvl_strict = TRUE`** (luồng NVL mới) và `group_key = product_id||spec_key` (`planningController.js:190-197`).
3. LSX có thể tạo tay ở `PC:469` (`create`). Mã `LSX#####` do trigger DB sinh (File 02 §3).

### 1.2 Cấp NVL (luồng mới `nvl_strict`)
- `savePlannedMaterials` (`PC:1055`) lưu danh sách NVL cần. Sau đó `requestMaterials` (`PC:1084`) lập phiếu xuất và **xuất ngay trong cùng transaction** bằng `issueSlipFIFO` (`LIB/slipIssue.js:1-5`), rồi đặt `materials_issued = TRUE, status = 'Đang sản xuất'` (`PC:1161`).
- Chặn khi còn phiếu 'Chờ xuất' (`PC:1106`). Chặn khi tổng kg NVL vượt trần (`MG:211-253`).
- Lệnh cũ (`nvl_strict = FALSE`) đi luồng phiếu xuất thủ công: tạo phiếu 'Chờ xuất' → xác nhận ở màn Kho (`inventoryController.js:425`, `:509`).

### 1.3 Thực thi → Ghi sản lượng OK/NG → Nhập kho
- Lưu phân công (`saveTasks`, `PC:1362`), cập nhật một dòng (`updateTask`, `PC:1312`), mobile và QR tra theo mã task (`PC:886`).
- Mỗi dòng có `actual_qty` (SL thực = **OK**) và `scrap_qty` (SL phế = **NG**). Hai giá trị được kiểm ≥ 0 bằng `qtyError` (`PC:102-110`).
- **Nhập kho theo sự kiện** khi dòng chuyển 'Hoàn thành' (`completeTasks`, `PC:1536-1580`, gọi `postTaskStock`, `PC:210`):
  - **Thổi:** nhập `actual_qty` kg cuộn vào kho BTP, `lot_code = order_code`, tạo một cuộn con `inventory_rolls` stage 1 (`PC:221-235`).
  - **Cắt:** khóa các lô cuộn BTP cùng `spec_key` (`FOR UPDATE`), ưu tiên lô của chính lệnh rồi theo FIFO. Trừ cuộn ('Xuất'). Phần dư của lô được đánh dấu "đã hết cuộn" thì ghi 'Điều chỉnh' (hao hụt cắt). Ghi `production_roll_usage`, sau đó nhập bao bì vào kho TP (`PC:238-315`).
  - Công đoạn khác: không ghi kho (`PC:318-319`).
- **Hủy hoàn thành** một dòng (`reopenTask`, `PC:1592-1683`): hoàn lại kho, đưa dòng về 'Đang sản xuất', đặt `posted_qty = 0`.
- **Phế phẩm theo ngày** là luồng riêng: ghi theo công nhân + ngày vào `daily_scrap_records/items` (`backend/src/modules/production/scrapController.js:98-145`). Luồng này **không trừ kho** (Cần xác nhận lại). Nó **tách biệt** với `production_tasks.scrap_qty`.

### 1.4 Trả NVL → Đóng lệnh
- Phiếu trả NVL thừa: `createMaterialReturn` (`PC:1193`), lõi ở `LIB/materialReturns.js`.
- Đóng lệnh tự động trong `recomputeOrder` (`PC:341-420`), hoặc tay bằng "Kết thúc lệnh" `finish` (`PC:1269-1301`).
- Hủy lệnh: hủy các phiếu 'Chờ xuất' và nhập lại NVL đã xuất chưa trả (`returnMaterialsOnCancel`, `PC:133-134`).

### 1.5 Giao hàng → Công nợ
- Tạo phiếu giao (`deliveryController.js:321`): trong transaction, chặn nếu khách nợ vượt hạn mức `debt_limit_amount` (`deliveryController.js:331`).
- `ship` (`deliveryController.js:616-680`): "chiếm" phiếu bằng `UPDATE ... WHERE status='Bản nháp'` (chống bấm hai lần), xuất kho TP, đặt `delivery_date` theo ngày giờ VN, rồi gọi `allocateCustomer`.
- Trả hàng: `createReturn` (`deliveryController.js:736`). Mỗi dòng trả trỏ về giao dịch xuất gốc.
- Phiếu thu phân bổ vào các phiếu giao còn nợ theo **FIFO ngày giao**. Phần dư là tiền trả trước (`LIB/receivables.js:3-6`).

### 1.6 Tái chế phế liệu
'Chờ cân' → `weigh` (cân phế nội bộ và phế lẫn, trừ tồn kho phế, sinh mã `PX-`) → 'Đang tái chế' → `receive` (ghi các cuộn PE, mã `PE-<id>-NN`) → `complete` (nhập kho, tính hao hụt) → 'Hoàn thành' (`backend/src/modules/recycling/recyclingController.js:109-300`).

## 2. Máy trạng thái

### 2.1 Lệnh sản xuất (`production_orders.status`)
**Chuyển tay qua PUT** được khai báo trong `PO_TRANSITIONS` (`PC:113-120`):

| Từ \ Sang | Chờ duyệt | Đã lên KH | Chờ NVL | Đang SX | Hoàn thành | Đã hủy |
|---|---|---|---|---|---|---|
| Chờ duyệt | — | ✔ | ✔ | ✔ | ✔ | ✔ |
| Đã lên kế hoạch | ✔ | — | ✔ | ✔ | ✔ | ✔ |
| Chờ nguyên vật liệu | ✔ | ✔ | — | ✔ | ✔ | ✔ |
| Đang sản xuất | ✔ | ✔ | ✔ | — | ✔ | ✔ |
| Hoàn thành | | | | ✔ | — | ✘ |
| Đã hủy | ✘ | ✘ | ✘ | ✘ | ✘ | ✘ (trạng thái cuối) |

Điều kiện bổ sung:
- Lệnh đã nhập kho thì không được quay về 'Chờ duyệt', 'Đã lên kế hoạch' hay 'Đã hủy' (`PO_NO_STOCK_STATUSES`, `PC:122`, `hasPostedStock` `PC:125`).
- Lệnh mới phải xuất NVL rồi mới được vào 'Đang sản xuất' (`assertCanRun`, `MG:120`, gọi ở `PC:598`).
- Lệnh 'Hoàn thành' không hủy được (`PC:654`).

**Chuyển tự động** do `recomputeOrder` (`PC:341-370`) xử lý:
- 'Chờ nguyên vật liệu' và 'Đã hủy' là trạng thái do người dùng đặt, hàm này không ghi đè (`PC:354`).
- Một dòng đã bắt đầu → 'Đang sản xuất'. Riêng lệnh mới phải đã xuất NVL (`PC:367-368`).
- SL công đoạn cuối đạt ngưỡng (`isQtyReached`) → 'Hoàn thành'. Lệnh mới còn phải trả hết NVL (`canComplete`) mới được 'Hoàn thành' (`PC:362`, `MG:90-98`).
- Lệnh mới đã 'Hoàn thành' chỉ quay lại khi có `opts.reopen` (`PC:364`).
- Trigger DB `trg_po_status_dates` ghi `completed_at`/`cancelled_at` (File 02 §3).

> ⚠️ Bảng chuyển tay cho phép nhảy thẳng 'Chờ duyệt' → 'Hoàn thành' mà không qua sản xuất (`PC:114`). Cần xác nhận lại nhánh `b.status === 'Hoàn thành'` ở `PC:610` có chặn khi chưa đủ sản lượng không.

### 2.2 Công đoạn (`production_tasks.status`)
'Chờ' → 'Đang sản xuất' ⇄ 'Dừng sản xuất' → 'Hoàn thành'; 'Hoàn thành' → 'Đang sản xuất' qua `reopenTask` (`PC:1683`); thêm 'Đã hủy'.
- Không đặt 'Hoàn thành' trực tiếp trong `saveTasks` nếu trước đó dòng chưa hoàn thành (`illegalDone`, `PC:1402`). Phải đi qua `completeTasks`.
- Dòng đang chạy = {'Đang sản xuất', 'Dừng sản xuất'} (`MG:111`).

### 2.3 Đơn hàng (`sales_orders.status`)
Tự động trong `recomputeOrder` (`PC:400-418`): 'Mới' → 'Đang sản xuất' (có LSX đang chạy) → 'Hoàn thành sản xuất' (mọi LSX xong và không còn dòng chưa lên kế hoạch). Chỉ ghi đè khi đơn đang ở {'Mới', 'Đang sản xuất', 'Hoàn thành sản xuất'}.
Các trạng thái giao hàng/thanh toán ('Chuyển hàng 1 phần', 'Đang vận chuyển', 'Đã vận chuyển, chưa thanh toán', 'Đã thanh toán', 'Hoàn thành') có trong CHECK. **Cần xác nhận lại** hàm nào đặt các trạng thái này: không thấy trong `deliveryController` hay `receivables`.

### 2.4 Phiếu giao (`delivery_notes.status`)
`DN_TRANSITIONS` (`deliveryController.js:48-56`):
- 'Bản nháp' → 'Đã hủy', hoặc → 'Giao hàng' (chỉ qua `ship`, bị chặn nếu đặt bằng PUT ở `:375`).
- 'Giao hàng' → 'Đã xuất hóa đơn' | 'Chờ thanh toán'. 'Đã xuất hóa đơn' ⇄ 'Chờ thanh toán'.
- 'Đã thanh toán 1 phần' và 'Đã thanh toán' **chỉ tự đặt** bởi `recomputePaid` theo tổng tiền thu (`LIB/receivables.js`).
- Sau khi giao thì không hủy được: code ghi rõ là "chưa có luồng HOÀN KHO" (`deliveryController.js:45`).
- Tiền và công nợ chỉ tính các phiếu thuộc `PAYABLE_NOTE_STATUSES` (`LIB/money.js:24-31`).
- ⚠️ Giá trị mặc định của cột là 'Đã xuất hóa đơn' (schema S:192), mâu thuẫn với luồng bắt đầu từ 'Bản nháp'. Cần xác nhận lại `create` có luôn truyền 'Bản nháp' không.

### 2.5 Phiếu xuất kho (`outbound_slips.status`)
'Chờ xuất' → 'Đã xuất' (`confirmOutboundSlip`, `inventoryController.js:525`) → 'Đã đảo' (`reverseOutboundSlip`, `:586`); 'Chờ xuất' → 'Đã hủy' (`:558`).
Phiếu NVL của lệnh mới không đảo được, phải dùng phiếu trả NVL (`MG:100-104`). Cột này không có CHECK trong DB.

### 2.6 Phiếu tái chế (`recycling_tickets.status`)
'Chờ cân' → 'Đang tái chế' → 'Hoàn thành' (`recyclingController.js:117-118`, `:196`, `:298`). Không có CHECK trong DB.

## 3. Business rules & công thức

| # | Quy tắc / Công thức | Định nghĩa | Vị trí |
|---|---|---|---|
| R1 | **Công đoạn cuối:** SP chỉ là 'Thành phẩm' → 'Cắt'. Lệnh có dòng Cắt → 'Cắt'. Còn lại → 'Thổi' | Bản SQL `finalStageSql` và bản JS `finalStageOf` | `LIB/finalStage.js` |
| R2 | **SL đã SX** = Σ (`actual_qty`, nếu null thì `quantity`) của các dòng công đoạn cuối đã 'Hoàn thành' | `producedFromTasks` | `LIB/finalStage.js` |
| R3 | **Ngưỡng đủ SL:** lệnh mới `produced ≥ qty × (100 − nvl_shortfall_percent)/100 − 0.001`, mặc định thiếu tối đa 2%. Lệnh cũ `produced ≥ qty` | `isQtyReached` | `MG:79-85`, `LIB/settings.js:12` |
| R4 | **Tiêu hao NVL (backflush định mức):** `consumed = requested_initial / SL lệnh × SL đã SX`; `remaining = issued − returned − consumed` (âm thì báo `over`) | `computeConsumption` | `MG:29-40` |
| R5 | **Trần NVL đầu vào:** Σ max(qty, requested_initial) quy ra kg (KG = 1, GRAM = 0.001, đơn vị khác bị bỏ qua) ≤ SL lệnh × `nvl_max_input_percent`% (mặc định 105%). Lệnh đã vượt từ trước chỉ bị chặn khi tổng tăng | `inputCapMessage` | `MG:197-253`, `LIB/settings.js:14` |
| R6 | Danh sách NVL chỉ nhận SP loại 'Nguyên vật liệu' | `nonMaterialError` | `MG:178-195` |
| R7 | **Cấu trúc lệnh:** SP chỉ là BTP thì không được có Cắt. SP thành phẩm thiếu Cắt vẫn lưu được nhưng lệnh không Hoàn thành | `orderStructureError` | `PC:324-338` |
| R8 | **Tồn kho không bao giờ âm:** mọi thay đổi tồn đi qua một cửa `applyStock`, trừ bằng UPDATE có điều kiện, thiếu thì ném lỗi `StockShortageError`. DB có CHECK `quantity >= 0` làm lưới an toàn | `applyStock` | `LIB/stock.js:1-7`, `:91`, `:186-197` |
| R9 | Quy tắc cấu hình kho (`allow_inbound/outbound/transfer`, kho 'Ngừng hoạt động') | `checkWarehouseRule`, `whOutboundOkSql` | `LIB/stock.js:37-64` |
| R10 | Làm tròn số lượng theo `numeric(14,2)` | — | `LIB/stock.js:65` |
| R11 | **Cắt trừ cuộn:** FIFO theo lô, ưu tiên lô của chính lệnh, khớp đúng 100% `spec_key` | — | `PC:247-256` |
| R12 | **Công nợ:** phiếu thu phân bổ FIFO theo ngày giao; `paid ≥ total` → 'Đã thanh toán', 0 < paid < total → '1 phần' | `allocateCustomer`, `recomputePaid` | `LIB/receivables.js` |
| R13 | **Tuổi nợ** = CURRENT_DATE − COALESCE(delivery_date, created_at). Nợ xấu khi quá `debt_bad_days` (mặc định 30) | `debtAgeSql` | `LIB/receivables.js:10`, `LIB/settings.js:17` |
| R14 | **Hạn mức nợ** chặn lập phiếu giao, mặc định 300.000.000đ | `debtBlockMessage` | `deliveryController.js:331`, `LIB/settings.js:18` |
| R15 | Ngày giao không được sau hôm nay (giờ VN) | `checkDeliveryDate` | `deliveryController.js:60-66` |
| R16 | **Hao hụt tái chế** `loss_qty = expected_qty − total_received_qty`. Có kiểm dung sai (L63) | — | `recyclingController.js:204`, `:280` |
| R17 | **Tỷ lệ phế** = scrap / (finished + scrap) × 100, làm tròn 1 chữ số. Cảnh báo đỏ khi > `scrap_alert_percent` (mặc định 5%) | — | `reportController.js:780`, `LIB/settings.js:10` |
| R18 | **Chất lượng dashboard** = Σ `actual_qty` (passed) và Σ `scrap_qty` (failed) trên `production_tasks`, **không lọc theo kỳ** | — | `reportController.js:91` |
| R19 | **Năng suất NV** = actual / work_hours, với `work_hours = số ngày có task × 8` (8 giờ gõ cứng) | — | `reportController.js:417-418`, `:741` |
| R20 | **Sản lượng dự kiến máy** = `capacity_per_hour × 8` mỗi ngày (8 giờ gõ cứng) | — | `reportController.js:283` |
| R21 | Tồn dưới định mức: so với `warehouse_limits[].min_quantity` trong JSON. "Gần định mức" < 120% | — | `reportController.js:80-90`, `LIB/settings.js:16` |
| R22 | Lịch làm việc khóa sửa sau `schedule_lock_days` (mặc định 3 ngày) | — | `LIB/settings.js:11` |
| R23 | Máy 'Bảo trì' không được xếp lịch; có cảnh báo trùng lịch máy/ngày/ca | `machineBlockMessage`, `scheduleClashWarning` | `PC:691-713` |
| R24 | Lệnh đã xuất NVL thì không xóa được; xóa phải qua `guardDelete` | — | `PC:789-807` |

**OEE:** **không có** công thức OEE (Availability × Performance × Quality). Hệ thống không ghi thời gian dừng máy, chu kỳ chuẩn hay downtime. Chỉ có các chỉ số rời R17–R20.

## 4. Logic ngoại lệ / vá lỗi / bỏ chặn tạm đang tồn tại

| # | Mô tả | Vị trí | Mức độ |
|---|---|---|---|
| E1 | **"TẠM BỎ CHẶN": thiếu cuộn BTP vẫn cho Cắt.** Code chỉ trừ phần cuộn đang có, vẫn nhập đủ bao bì TP, rồi `console.warn`. Hệ quả: tạo ra thành phẩm không có NVL tương ứng, sổ kho BTP→TP lệch | `PC:257-261` | **Cao** |
| E2 | Hai luồng NVL chạy song song: lệnh cũ `nvl_strict = FALSE` thoát sớm khỏi mọi quy tắc QT1–QT5 (`isNewFlow`) | `MG:13-15`, khắp `MG` | Trung bình |
| E3 | `dataScope` kiểu CUSTOM chưa làm xong → **fallback `1=1` (cho xem tất cả)** | `backend/src/core/dataScope.js:49-51` | Cao (phân quyền) |
| E4 | `dataScope` ghép giá trị vào SQL bằng `escapeSql` thay vì tham số `$n` | `backend/src/core/dataScope.js:46` | Trung bình (bảo mật) |
| E5 | Dòng cũ chưa có mã cuộn → cấp mã ngay lúc nhập kho (bù dữ liệu cũ) | `PC:214-218` | Thấp |
| E6 | Trả hàng vào lô không xác định được LSX → để "Không rõ cuộn" | `LIB/rolls.js:226` | Thấp |
| E7 | `PUT /production-orders/:id` có nhánh chạy `UPDATE` **ngoài transaction** (`db.query(updateSql)`). Các kiểm tra trạng thái được đọc trước khi mở transaction (`PC:519`, `:591`) → có khả năng đua (TOCTOU) | `PC:680` | Trung bình |
| E8 | Phiếu giao đã giao không hủy được vì "chưa có luồng HOÀN KHO" (nay đã có trả hàng, nhưng vẫn chưa có hủy) | `deliveryController.js:45` | Thấp |
| E9 | Phế phẩm ghi ở 2 nơi (`production_tasks.scrap_qty` và `daily_scrap_items`). Báo cáo dùng lẫn cả hai (`reportController.js:91` và `:394`). Code còn ghi chú "product_scrap_qty no longer applies" và trả cứng 0 | `scrapController.js:281-282` | Trung bình |
| E10 | Kiểm migration đăng nhập: chưa có `token_version`/`revoked_tokens` thì chỉ cảnh báo, việc thu hồi phiên không hiệu lực | `authController.js:171` | Thấp |
| E11 | Các bản vá dữ liệu PRD bằng SQL tay (đồng bộ `spec_key` LSX theo đơn, khôi phục `updated_at`) | `backend/migrations/manual/*.sql` | — |
| E12 | Tài khoản `admin` với mật khẩu mặc định được tạo khi khởi động | `authController.js:197-206` | Cao (deploy) |
| E13 | Số liệu Dashboard "chất lượng" cộng dồn mọi thời điểm, không lọc kỳ | `reportController.js:91` | Thấp |

## 5. Transaction ở luồng nhạy cảm

Số lần gọi `BEGIN` theo file: production 12, inventory 7, delivery 5, payment 5, recycling 4, bom 2, process 2, salesOrder 2, planning 1, scrap 1, workSchedule 1, settings 1, import 1, genericCrud 1.
- **Có transaction và khóa dòng (`FOR UPDATE`):** cắt cuộn (`PC:247-256`), ship (`deliveryController.js:640-680`), xác nhận/hủy/đảo phiếu xuất (`inventoryController.js:509-590`), yêu cầu NVL, trả NVL, finish, completeTasks, reopenTask (`PC:1093`, `:1203`, `:1274`, `:1544`, `:1597`), tái chế (`recyclingController.js:194`, `:252`).
- **Cần xác nhận lại:** `PC:680` (UPDATE LSX không transaction, xem E7). `remove` LSX (`PC:789-807`) đọc rồi xóa bằng `db.query` rời rạc. `scrapController` chỉ có 1 BEGIN cho nhiều handler ghi.
- Pool đã có cơ chế ROLLBACK an toàn và hủy kết nối lỗi (`backend/src/core/db.js:27-40`).
