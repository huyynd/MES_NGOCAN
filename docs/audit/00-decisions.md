# 00 — Các quyết định đã chốt

> File này là **nguồn ưu tiên cao nhất** khi có xung đột với 9 file audit hay 2 file trong `docs/specs/`.
> Mỗi quyết định ghi: ngày chốt, nội dung, lý do, và việc phải làm theo. Đã chốt thì **không đề xuất lại**.

## Đã chốt

### D1 — Câu báo lỗi khi lệnh đã Hoàn thành mà gửi dòng phân công MỚI
- **Ngày:** 2026-12-02
- **Chốt:** Giữ nguyên code hiện tại. Không đổi thứ tự các chốt chặn.
- **Nghĩa là:** chốt chặn "chưa xuất NVL nên chưa thêm dòng Thổi/Cắt được" (`productionController.js:1402-1404`) chạy **trước** chốt "lệnh đã hoàn thành". Nên lệnh đã Hoàn thành, đã trả hết NVL, nếu gửi **dòng mới** thì nhận câu "chưa xuất NVL…". Quyết định R9 trước đây (ngày 2026-11-25) **chỉ còn áp dụng cho dòng đã có sẵn**.
- **Đã làm theo:** sửa 6 test theo hành vi này; thêm test `R9b` khóa lại hành vi mới (`tests/nvl.review1.api.test.js`). Không sửa code nghiệp vụ.

### D2 — Test `M3` (migration tự đổi tên công ty)
- **Ngày:** 2026-12-02
- **Chốt:** Xóa test `M3: giá trị cũ → đổi sang giá trị mới`.
- **Lý do:** khối `M3` trong `schema_consolidated.sql` đã được cố ý làm trống ngày 2026-11-23, vì nó chạy lại mỗi lần phát hành và ghi đè tên/địa chỉ công ty mà người dùng tự sửa ở màn Cài đặt. Test đang kiểm một hành vi đã bị bỏ.
- **Đã làm theo:** xóa đúng test đó, giữ test `M3: giá trị đã chỉnh tay → giữ nguyên` (chính test này mới khóa đúng quyết định). Thông tin công ty **chỉ** sửa ở màn Cài đặt; migrate chỉ `INSERT … ON CONFLICT DO NOTHING`.

### D3 — Bộ test backend không đưa vào git
- **Ngày:** 2026-12-02
- **Chốt:** Giữ `backend/tests/` **chỉ ở máy**. Không sửa `.gitignore`.
- **Hệ quả đã biết, chấp nhận:** dọn thư mục hay mất máy là mất toàn bộ 223 test; chưa làm được CI (task P3-09 trong lộ trình bị chặn); người khác clone repo sẽ không chạy được `npm test`.
- **Đã làm theo:** `scripts/run-tests.js` báo lỗi rõ ràng khi không có thư mục `tests/`, kèm hướng dẫn. Task **S1-01 trong lộ trình coi như đã quyết là KHÔNG làm**.
- **Xem lại khi:** muốn làm CI, hoặc có người thứ hai cùng code.

### D4 — 6 script test lẻ cũ ở gốc `backend/`
- **Ngày:** 2026-12-02
- **Chốt:** Xóa hết.
- **Đã xóa:** `test_dot1.js`, `test_dot2.js`, `test_dot3_5.js`, `test_ecc.js`, `test_roll_btp.js`, `test_roll_btp_backup.js`. Đều là script kiểm thử một lần của các đợt trước, đã được `backend/tests/` thay thế. Các file này bị gitignore nên **không lấy lại được từ git**.

### D5 — Ghi TÊN người đóng lệnh / duyệt hao hụt (lỗi phát hiện khi viết test S1-10)
- **Ngày:** 2026-12-02
- **Lỗi:** `closingController.js` (3 chỗ) và `core/lib/monthClose.js` (2 chỗ) đọc `req.user.name`, nhưng `requireAuth.js:25-32` chỉ nạp `full_name`/`username`. Hệ quả: `closed_by_name`, `approved_by_name`, `created_by_name`, `decided_by_name` **luôn NULL, kể cả trên PRD** — không biết ai đã đóng lệnh hay ai duyệt hao hụt NVL.
- **Chốt:** Sửa ngay, bằng **một hàm dùng chung** `userName(user)` ở `src/core/requestContext.js` (luật 10 — một định nghĩa cho một quy tắc), thay cho việc viết lại biểu thức ở từng controller. `requireAuth.js:58` cũng chuyển sang dùng hàm này.
- **Đã làm theo:** test `closing.api.test.js` — "Đóng lệnh ghi đủ TÊN người thao tác ở cả 3 bảng" khóa lại cả 3 cột. `npm test` = 247/247 đạt.
- **Lưu ý về dữ liệu cũ:** các lệnh đã đóng **trước** bản sửa này vẫn NULL — không khôi phục được. Muốn truy được người đóng từ nay trở đi thì dùng cột `closed_by` (vẫn luôn có ID). Việc làm **nhật ký đầy đủ** vẫn là câu hỏi **Q3** và task **S1-22**.

### D6 — Q11: ô "Tổng công nợ" ở Báo cáo giám đốc CÓ tính nợ đầu kỳ
- **Ngày:** 2026-12-03
- **Chốt:** **Tính cả nợ đầu kỳ**, cho khớp Dashboard và Báo cáo công nợ.
- **Lỗi đã phát hiện:** `core/lib/receivables.js` đã có hàm dùng chung `receivableTotals()`, ghi rõ trong comment là "MỘT công thức cho mọi màn". Dashboard dùng đúng, nhưng Báo cáo giám đốc chỉ **dùng một nửa**: "Phải thu / Đã thu / Trả trước" lấy từ hàm dùng chung (nên có nợ đầu kỳ), còn "Tổng công nợ", số khách, quá hạn / trong hạn, tuổi nợ và danh sách theo khách lại lấy từ **hai câu SQL viết riêng ngay trong `reportController.js`** chỉ đọc `delivery_notes`. Hệ quả: cùng một màn mà ô "Phải thu" có nợ đầu kỳ, ô "Tổng công nợ" lại không — và lệch so với Dashboard.
- **Đã làm theo:** **không sửa con số ở báo cáo**, mà **bỏ hai câu SQL trùng** và lấy tất cả từ hàm dùng chung; phần còn thiếu (tuổi nợ) được bổ sung vào chính hàm dùng chung nên mọi màn sau này dùng chung một nguồn. `reportController.js` giảm 38 dòng.
- **Hai chỗ phải tự quyết, đều theo định nghĩa ĐÃ CÓ, không đặt ra giá trị nghiệp vụ mới:**
  1. Nợ đầu kỳ xếp vào khoảng tuổi theo **tuổi của chính nó** (`CURRENT_DATE − cutoff_date`) — đúng tuổi mà `customerDebts()` đang dùng để xếp nó quá hạn hay chưa.
  2. ~~`overdue_count` đếm số khoản~~ → **chủ dự án chốt cùng ngày: đếm SỐ KHÁCH** đang có tiền quá hạn, cho thống nhất với `customer_count` (cũng đếm khách). Khách có 3 phiếu quá hạn vẫn tính là 1. Nhãn trên web đổi theo: "N khách quá X ngày" thay vì "N phiếu giao". Đã bỏ luôn phần đếm khoản trong SQL vì không còn ai dùng. Kiểm chứng: 2 test mới (khách có 2 phiếu quá hạn + khách chỉ có nợ đầu kỳ quá hạn → tăng đúng 2, không phải 3); kiểm ngược lệch 1 đơn vị → đỏ lại. `npm test` **343/343**, `npm run build` xanh.
- **Đã kiểm chứng:** 6 test mới trong `tests/receivables.totals.api.test.js` (đỏ trước, xanh sau), trong đó có test khoá "Σ 4 khoảng tuổi nợ = Tổng công nợ". Hai test cũ khoá hiện trạng sai đã bỏ đúng theo chỉ dẫn ghi trong chính chúng. `npm test` = **341/341** đạt. Kiểm ngược 2 chiều: bỏ phần nợ đầu kỳ khỏi tuổi nợ → 3 test đỏ; để "Tổng công nợ" lệch 1 đồng khỏi nguồn chung → 3 test đỏ.
- **Lưu ý:** thay đổi này đụng hàm tiền dùng chung mà **chốt chặn hạn mức nợ khi giao hàng** (`debtBlockMessage`) cũng gọi. Chỉ **THÊM** cột tuổi nợ, không sửa `debt`/`overdue_debt`/`credit` — các số cũ giữ nguyên từng đồng (cả bộ test là lưới chặn).

### D7 — Q4: công đoạn Cắt khi THIẾU cuộn — cho phép làm, nhưng ghi ngoại lệ
- **Ngày:** 2026-12-03 (làm xong 2026-12-04)
- **Chốt:** **Cho phép cắt** (xưởng phải chạy được: sai số cân, cuộn nhập sau...), nhưng **mỗi lần phải để lại vết tra được**.
- **Hiện trạng đã sửa:** `productionController.js` nhánh `task.stage === 'Cắt'` bị "TẠM BỎ CHẶN" từ trước: kho BTP chỉ có 300 kg cuộn mà nhập 500 kg bao bì thì hệ thống **vẫn nhập đủ 500 kg** và chỉ trừ 300 kg — **200 kg thành phẩm sinh ra từ không khí**, tồn kho và giá thành đều lệch. Vết duy nhất là `console.warn`, **mất khi khởi động lại máy chủ**.
- **Đã làm:** bảng mới `production_cut_exceptions` (migration mục 44) ghi mỗi lần cắt thiếu: lệnh nào, dòng công đoạn nào, cuộn gì, thông số gì, **cần / có / thiếu** bao nhiêu, ai làm, lúc nào. Ghi bằng **chính `client` của lần nhập kho** (cùng transaction) → nhập kho lỗi và rollback thì không để lại vết rác. **Hành vi nghiệp vụ không đổi một dòng nào.**
- **Ba điểm phải tự quyết** (đã hỏi, chủ dự án không chọn thêm nên lấy mặc định đã đề xuất trong plan):
  1. **Không bắt nhập lý do** — không làm chậm công nhân, không phải sửa màn Cắt trên web. Muốn thêm sau thì chỉ cần thêm cột, không đụng luồng.
  2. **Hiện ở Báo cáo giám đốc** (ngoài việc lưu CSDL): thẻ "Cắt thiếu cuộn" trong tab Sản xuất — số lần, tổng kg thiếu, 5 lần gần nhất. **Không có lần nào trong kỳ thì không hiện gì** để báo cáo không bị làm nhiễu.
  3. **Không thêm quyền mới** — ai nhập được sản lượng thì cắt được; hệ thống chỉ ghi vết.
- **Đã kiểm chứng:** 7 test mới trong `backend/tests/cut.shortage.api.test.js`, trong đó có test khoá "nhập kho lỗi thì không để lại vết rác" (cùng transaction) và test khoá ghi đủ TÊN người thao tác (lưới chặn lỗi D5). `npm test` = **350/350** đạt, chạy 2 lượt. Kiểm ngược: bỏ đoạn ghi ngoại lệ → **5 test đỏ**, phục hồi → xanh lại.
- **Lỗi bắt được nhờ test báo cáo:** câu truy vấn mới ban đầu bị đặt **giữa** mảng `Promise.all` của `reportController.js` trong khi biến nhận nó (`cutExQ`) là biến **cuối** — mọi biến sau đó lệch một bậc, số đếm vẫn đúng nên trông như chạy được, nhưng mọi cột trả về `null`. Đã chuyển câu truy vấn về cuối mảng.
- **Xem lại khi:** muốn chặn hẳn (có cấu hình `app_settings`), hoặc muốn bắt nhập lý do, hoặc muốn một màn riêng xem chung các loại ngoại lệ (cùng `production_material_losses`).

### D8 — Q3: nhật ký đóng / hủy đóng lệnh sản xuất
- **Ngày:** 2026-12-04
- **Chốt:** **Làm nhật ký**, bảng riêng **chỉ ghi thêm**; **giữ** việc `DELETE` dòng duyệt nhưng **chụp toàn bộ dòng đó vào nhật ký trước khi xóa** (chủ dự án duyệt kế hoạch 2026-12-04).
- **Lỗi đã sửa:** đóng lệnh ghi 5 cột cờ trên `production_orders` + 1 dòng `production_closing_reviews`; **hủy đóng đưa cả 5 cột về NULL và `DELETE` dòng duyệt** → một lệnh bị đóng rồi hủy đóng **không còn dấu vết nào**: không biết ai đóng, lúc nào, lý do gì, ai hủy. Mà hủy đóng **làm đổi số báo cáo sản lượng của tháng đã chốt** — chính API đã cảnh báo điều đó qua `other_month`.
- **Đã làm:** bảng `production_closing_logs` (migration mục 45), mỗi lần đóng/hủy đóng 1 dòng: lệnh nào, việc gì (`dong`/`huy_dong`), lý do, ghi chú, trạng thái trước→sau, **ai đóng + lúc nào của lần đóng bị hủy**, tháng báo cáo bị ảnh hưởng, **bản lưu dòng duyệt bị xóa** (`review_snapshot`), ai làm, lúc nào. Ghi bằng **chính `client` của transaction đóng/hủy** → việc thành công thì chắc chắn có vết, rollback thì không để lại vết rác. Hàm ghi đặt ở `core/lib/monthClose.js` (`logClosing`) — một định nghĩa cho một quy tắc (luật 10).
- **Xem ở đâu:** `GET /api/production-orders/:id/closing-log` (chỉ đọc, cùng cổng quyền `close_period`, **không** giới hạn khoảng ngày) + nút **"Nhật ký đóng"** ở màn chi tiết lệnh. Nút hiện cho mọi lệnh, **không chỉ lệnh đang đóng** — vì lệnh **đã bị hủy đóng** mới là lúc cần tra nhất, lúc đó cờ đóng đã NULL.
- **Vì sao KHÔNG giữ dòng duyệt đã hủy trong `production_closing_reviews`** (lộ trình ghi "không DELETE"): bảng đó đang được **5 câu truy vấn** của màn chốt tháng `LEFT JOIN` để biết "lệnh này trong đợt chốt đã quyết gì". Giữ lại dòng đã hủy mà không sửa cả 5 chỗ sẽ hiện lệnh **đã hủy đóng** như vẫn còn quyết định "đóng" — sai nghiệp vụ nặng hơn lỗi đang chữa. Bảng còn ràng buộc `UNIQUE (period_id, production_order_id)` nên đóng lại trong cùng tháng vẫn **ghi đè**, tức "giữ bản ghi" cũng không giữ được quá một lần. **Bảng duyệt = trạng thái hiện tại; bảng nhật ký = lịch sử.** Mỗi bảng một việc.
- **Đã kiểm chứng:** 7 test mới `backend/tests/closing.log.api.test.js`, trong đó có test khoá "đóng → hủy → đóng lại = 3 dòng, không ghi đè", test khoá dòng hủy giữ được **ai đóng + lý do đóng** dù 5 cột cờ đã NULL, test khoá **không có API nào sửa hoặc xóa** nhật ký, và test khoá việc bị chặn thì không để lại vết rác. `npm test` = **357/357** đạt, chạy 2 lượt; `npm run build` xanh. Kiểm ngược: bỏ 2 chỗ ghi nhật ký → **6 test đỏ**, phục hồi → xanh lại.
- **Thay đổi kiểu trả về:** `deleteReviewCurrentMonth()` giờ trả `{ count, rows }` thay vì số, để `reopen` chụp được dòng trước khi mất. Chỉ 1 chỗ gọi, đã sửa theo; API vẫn trả `review_removed` là số như cũ.
- ~~**CÒN LỖI GIỐNG HỆT, CHƯA SỬA:** đóng / hủy đóng **ĐƠN HÀNG** cũng xóa sạch 5 cột cờ y như vậy... dùng lại bảng này (thêm cột `sales_order_id`).~~ → **ĐOẠN NÀY GHI SAI, đã sửa ở D9 (2026-12-05).** Đơn hàng **đã có** nhật ký riêng từ trước: bảng `sales_order_close_log` (schema mục 42), ghi cả `close` và `reopen` trong cùng transaction, có cả `unshipped_snapshot`. Nó **không** xóa sạch dấu vết. Lỗi thật của nó khác hẳn và **không** chữa bằng cách gộp bảng — xem D9.
- **Xem lại khi:** làm **P3-05** (nhật ký chung `audit_log` cho tiền / quyền / trạng thái) — lúc đó cân nhắc gộp bảng này vào, hoặc giữ riêng vì nó hẹp và đúng việc.

### D9 — Nhật ký đóng / "Hủy hoàn thành" ĐƠN HÀNG: làm cho tra được, khóa bằng test
- **Ngày:** 2026-12-05
- **Chốt:** chủ dự án đồng ý làm nhật ký cho đơn hàng. Plan `docs/ai/plans/2026-12-05-nhat-ky-dong-don-hang.md` (duyệt cùng ngày).
- **D8 ghi SAI, đây là hiện trạng thật:** đơn hàng **đã có** nhật ký — `sales_order_close_log` (mục 42), ghi mỗi lần đóng / hủy hoàn thành **trong cùng transaction**, có `unshipped_snapshot` (số chưa giao từng dòng lúc đóng). **Ba lỗ thật:**
  1. **Không có API nào đọc.** Không route, không controller, `src/mesApi.js` không có hàm. Dữ liệu ghi vào CSDL suốt thời gian qua mà **app không tra được** — phải mở CSDL bằng tay.
  2. **Không test nào** chạm bảng (`grep sales_order_close_log backend/tests/` = rỗng) → xóa 2 câu `INSERT` đi cả bộ test vẫn xanh.
  3. Dòng `reopen` giữ **lý do** của lần đóng bị hủy nhưng **không giữ AI ĐÓNG và ĐÓNG LÚC NÀO** — mà `reopen` đưa `closed_by_name` / `closed_at` trên `sales_orders` về NULL, nên hai thông tin đó **mất hẳn**. Đúng thứ cần nhất khi tra.
- **Vì sao KHÔNG gộp vào `production_closing_logs`** (như D8 đề xuất): `production_order_id` là `NOT NULL` → gộp phải nới ràng buộc, mất chốt chặn; hai đối tượng khác nhau với hai bộ cột chụp khác nhau (`review_snapshot` / `unshipped_snapshot`); bảng đơn **đã có dữ liệu thật trên PRD** nên gộp là chuyển dữ liệu vô ích. Luật 10 nói một **quy tắc** một định nghĩa — quy tắc dùng chung ở đây là *cách ghi*, không phải *chỗ ghi*. Nên: **tách hàm ghi dùng chung** `logSalesOrderClosing()` đặt cạnh `logClosing()` trong `core/lib/monthClose.js`, hai bảng vẫn riêng. Phần **hiển thị** cũng tách thành `CloseLogDialogBase` dùng chung cho cả lệnh và đơn.
- **Đã làm:** migration mục 46 bù 4 cột (`closed_at_before`, `closed_by_name_before`, `status_before`, `status_after`), **tất cả cho NULL** vì dữ liệu cũ trên PRD không có (luật 12) · hai controller gọi hàm chung thay vì viết SQL rời · `GET /api/sales-orders/:id/close-log` chỉ đọc, cùng cổng quyền `production.close_period`, **không** giới hạn khoảng ngày · nút **"Nhật ký đóng"** ở màn chi tiết đơn, **hiện cho mọi đơn** (đơn đã bị hủy hoàn thành mới là lúc cần tra nhất, lúc đó cờ đóng đã NULL — cùng lý lẽ D8).
- **KHÔNG làm cột `affected_month`.** Đã dò 2026-12-05: hủy hoàn thành đơn **không làm đổi số báo cáo tháng nào**. `unshipped_amount` chỉ 4 chỗ dùng, đều trong chính `salesOrderController.js`, không báo cáo nào đọc; báo cáo đơn (`reportController.js:590`, `:672`) lọc theo `so.order_date` — ngày **ĐẶT** đơn, không đọc `closed_at` cũng không đọc trạng thái đơn; mọi chỗ đếm `status='Hoàn thành'` trong `reportController.js` và `dashboardController.js` đều trên `production_orders`/`production_tasks`, **không chỗ nào** trên `sales_orders`. Khác với lệnh sản xuất — hủy đóng lệnh **có** đổi số sản lượng tháng đã chốt (D8).
- **Đã kiểm chứng:** 10 test mới `backend/tests/salesorder.close.log.api.test.js`, trong đó có test khóa dòng `reopen` giữ **ai đóng + lúc nào** dù 5 cột cờ đã NULL, test khóa "đóng → hủy → đóng lại = 3 dòng, không ghi đè", test khóa việc bị chặn thì **không để lại vết rác**, test khóa **không có API nào sửa hoặc xóa** nhật ký, và test khóa ghi đủ **TÊN** người thao tác (lưới chặn D5). RED trước: **5 đỏ**. `npm test` = **367/367**, xanh **2 lượt liên tiếp**; `npm run build` xanh. Kiểm ngược: bỏ phần ghi nhật ký + bỏ 2 cột "ai đóng/lúc nào" → **6 test đỏ**, phục hồi → xanh lại.
- **Xem lại khi:** có báo cáo nào lọc đơn theo `closed_at` (lúc đó cần `affected_month`), hoặc khi làm **P3-05** (nhật ký chung `audit_log`) — lúc đó cân nhắc gộp cả hai bảng nhật ký.

### D10 — Q1: phạm vi dữ liệu theo nhà máy / kho — CHƯA CẤU HÌNH THÌ CHO QUA
- **Ngày:** 2026-12-05
- **Chốt:** **có** chặn theo phạm vi; **chưa cấu hình thì CHO QUA (thấy hết)**. Plan `docs/ai/plans/2026-12-05-q1-pham-vi-du-lieu.md`.
- **QUYẾT ĐỊNH NÀY NGƯỢC VỚI LỘ TRÌNH ĐÃ VIẾT.** `01-execution-roadmap.md` S1-20 ghi *"Phạm vi dữ liệu mặc định chặn: CUSTOM / giá trị rỗng → 1=0"*, spec §3 ghi *"Phạm vi mặc định chặn (chờ Q1)"*. Chủ dự án chốt ngược lại → **phần "siết mặc định thành chặn" của S1-20 BỎ**. Hành vi giữ nguyên: chọn FACTORY/WAREHOUSE mà bỏ trống giá trị → thấy hết; CUSTOM → thấy hết. **Đừng siết lại theo lộ trình mà chưa hỏi.**
- **Rủi ro chủ dự án đã biết khi chọn** (ghi để minh bạch, **không đề xuất lại** — luật 11): quên cấu hình phạm vi cho một tài khoản thì tài khoản đó thấy dữ liệu **mọi** nhà máy / kho. Chốt chặn còn lại là **quyền xem**: không có quyền thì vẫn chặn hẳn (1=0).
- **Đã làm (S1-20) — phần an toàn SQL, không liên quan tới hướng Q1:** `core/dataScope.js` trước đây **ghép giá trị vào chuỗi SQL** (`escapeSql` tự nhân đôi dấu nháy) — vi phạm luật 4, và **9 câu truy vấn** nhúng chuỗi từ **một** hàm nên sai một lần là sai cả 9 chỗ. Nay giá trị đi qua **tham số**: hàm nhận mảng `params` của chính câu truy vấn, tự `push` và trả `$n` đúng vị trí. **Không** bắt chỗ gọi tự tính offset — tính offset bằng tay là đúng loại lỗi đã mắc ở **D7**. Quên truyền `params` thì **ném lỗi ngay** thay vì lặng lẽ sinh SQL sai. Đã xóa `escapeSql` (nghiệm thu roadmap S1-20). Sửa đủ 9 chỗ gọi, trong đó 3 chỗ phải **chuyển lời gọi xuống sau** các bộ lọc và 1 chỗ (`closingController` danh sách chốt) phải **đồng bộ lại biến đếm `i = params.length + 1`**; `periodOutput()` nhận thêm `scopeParams`.
- **Hành vi nghiệp vụ không đổi một li nào** — bằng chứng: toàn bộ test phạm vi phần "áp vào API thật" giữ nguyên kỳ vọng và vẫn xanh.
- **Lỗ TEST tự bắt được, đáng ghi làm bài học:** 6 trong 9 chỗ gọi **không có test phạm vi nào** (chỉ danh sách lệnh và danh sách chốt có). Đã gài 6 test mới cho tồn kho gộp, lịch sử kho, phiếu xuất, chi tiết tồn, báo cáo sản lượng. **Và test đầu tiên viết ra là lưới RỖNG:** chỉ assert *"không thấy kho ngoài phạm vi"* — mà lệch `$n` làm truy vấn trả **rỗng**, nên kết quả rỗng cũng "thỏa" và test vẫn xanh. Phát hiện khi kiểm ngược. Đã sửa thành assert **cả hai chiều** (*phải thấy kho của mình* **và** *không thấy kho khác*); kiểm ngược lại thì bắt đúng.
- **Đã kiểm chứng:** `npm test` **380/380**, xanh **2 lượt liên tiếp**; `npm run build` xanh. Kiểm ngược 2 chiều: trả lại ghép chuỗi → **6 test đỏ**; đặt điều kiện phạm vi trước bộ lọc để lệch `$n` → test lưới mới đỏ. Hai test cũ khóa hành vi ghép chuỗi đã bỏ/thay, **ghi rõ lý do trong chính file test** để không ai khôi phục.
- **CÒN LẠI (S1-21, chưa làm) — chờ chủ dự án chốt 1 câu:** phạm vi hiện chỉ áp ở **6 chỗ**; chi tiết lệnh, công đoạn, Gantt, thực thi, `task-by-code`, phế, lịch sử kho **chưa áp** → ai biết `id` là xem được dữ liệu nhà máy khác (`datascope.test.js` đang khóa hiện trạng này). Câu cần chốt: **lệnh CHƯA gán nhà máy** (`assigned_team` để trống, cột cho NULL) thì người có phạm vi "Nhà máy A" **có thấy không**? Không tự chọn (luật 11).

### D11 — Q8 / S1-25: quyền xem báo cáo KPI, máy, nhân viên
- **Ngày:** 2026-12-05
- **Chốt:** **giám đốc + quản lý xem hết; nhân viên chỉ xem số của CHÍNH MÌNH.** Plan `docs/ai/plans/2026-12-05-q8-quyen-bao-cao.md`.
- **Lỗ đã sửa:** trong 7 route báo cáo chỉ 2 route có chốt quyền (`/reports/director`, `/reports/output`). **Năm route còn lại ai đăng nhập cũng gọi được**: `/reports/kpi`, `/reports/detailed`, `/reports/machines` không chốt gì; `/reports/employees` có lọc "tự xem mình" **nhưng chỉ khi** tài khoản gắn công nhân (`linked_worker`) — tài khoản **không gắn** và **không quyền** vẫn xem **HẾT** hiệu suất mọi người; `/reports/employees/:worker/tasks` chỉ chặn khi tài khoản gắn công nhân đòi xem người khác.
- **Quy tắc áp:** KPI / chi tiết / máy cần `reports.view` **hoặc** `rep_director.view` (chốt ở **route** bằng `requireAnyPerm`). Hai báo cáo nhân viên cần `rep_employee.view` **hoặc** `rep_director.view`, **hoặc** là tài khoản gắn công nhân (chốt ở **controller** — `denyEmployeeReport()` — vì điều kiện có nhánh, route không biết chuyện `linked_worker`). Nhân viên xưởng **không** vào được KPI / máy: số của cả xưởng không phải "số của mình".
- **Không thêm module quyền mới** — dùng `reports`, `rep_employee`, `rep_director` đã có. **"Quản lý" = ai được cấp quyền module đó**; hệ thống không có vai trò cứng, `rep_director` đã làm đúng cách này.
- **LỆCH GIỮA WEB VÀ BACKEND, phát hiện khi rà màn — đã sửa luôn, đây là phần đáng giá nhất của đợt này:**
  1. `EmployeeReport.jsx` chặn màn theo `reports.view` ("Báo cáo KPI") — **sai hai đường**: người được cấp đúng quyền `rep_employee.view` vẫn **bị màn chặn**; và nhân viên xưởng bị chặn ở màn nên **nhánh "tự xem mình" mà backend làm sẵn không dùng được trên web**. Sửa thành: admin / `rep_employee.view` / `rep_director.view` / có `linked_worker`.
  2. `EmployeeReport.jsx` dùng `can('reports', 'view_all')` để quyết "là quản lý" — hành động **`view_all` KHÔNG TỒN TẠI** trong danh sách quyền của module `reports` (chỉ có `view`, `export`), nên `isManager` **luôn false** với mọi tài khoản không phải admin: **quản lý có quyền vẫn bị mất** bộ lọc khoảng ngày và bộ lọc đội/nhà máy. Sửa theo đúng quyền Q8.
  3. `Reports.jsx` chỉ nhận `reports.view` nên người chỉ có "Báo cáo giám đốc" **bị màn chặn dù API cho qua**. Sửa cho khớp backend.
- **Đã kiểm chứng:** 12 test mới `backend/tests/report.perm.api.test.js`, trong đó có test khóa **"tự xem mình" không bị vỡ** (nhân viên gắn công nhân, không quyền → 200 và **đúng 1 dòng của mình**; xem chi tiết người khác → 403), test khóa **`rep_employee` không mở được KPI/máy** (quyền tách riêng), và test khóa nhân viên **được cấp quyền thì xem được hết** (không khóa cứng theo `linked_worker`). RED trước: **3 đỏ**. `npm test` **392/392**, xanh **2 lượt**; `npm run build` xanh. Kiểm ngược: bỏ chốt quyền ở route + ở controller → **3 test đỏ**, phục hồi → xanh.
- **VIỆC CỦA CHỦ DỰ ÁN sau khi triển khai:** siết quyền thì tài khoản **đang** xem báo cáo mà vai trò **chưa** được cấp `reports.view` / `rep_employee.view` sẽ **bị 403**. Vào **Phân quyền** cấp quyền cho các vai trò quản lý. Tôi **không** tự cấp quyền cho vai trò nào — đó là dữ liệu thật và là quyết định của chủ dự án.
- **Xem lại khi:** muốn tách `export` khỏi `view` (xuất Excel báo cáo), hoặc muốn module quyền riêng cho báo cáo máy.

### D12 — S1-21: áp phạm vi dữ liệu cho các đường đọc còn thiếu
- **Ngày:** 2026-12-05. Tiếp D10 (Q1). Plan: `docs/ai/plans/2026-12-05-q1-pham-vi-du-lieu.md` giai đoạn 2.
- **Chủ dự án chốt thêm:** **lệnh CHƯA GÁN nhà máy thì VẪN THẤY** — để lệnh mới tạo không "mất tích" khỏi mọi màn, xưởng vẫn thấy để làm. Rủi ro đã biết: lệnh để trống nhà máy thành kẽ hở ai có phạm vi cũng xem được.
- **LỖI ĐANG CHẠY mà quyết định này làm lộ ra:** `getDataScope` trả `cột = $n` trần, nên **danh sách lệnh và danh sách chốt đang ẨN lệnh chưa gán nhà máy** khỏi người có phạm vi — tức xưởng không thấy lệnh mới tạo. Đã sửa: điều kiện thành `(cột = $n OR NULLIF(cột, '') IS NULL)`; dùng `NULLIF` vì dữ liệu cũ có thể lưu **chuỗi rỗng** thay vì NULL, rỗng cũng là chưa gán.
- **Audit 06 B1 đã siết:** phạm vi trước đây chỉ áp ở 6 chỗ; **mọi đường đọc theo `:id` không áp** → ai biết id là xem được chi tiết lệnh, phân công, NVL, NVL kế hoạch, phiếu trả NVL, cuộn của nhà máy khác. Nay áp đủ qua **một** hàm dùng chung `core/lib/scopeGuard.js` (luật 10), không rải `if` ở từng controller.
- **Trả 404, KHÔNG phải 403:** nghiệm thu roadmap S1-21 ghi vậy, và 403 tự nó đã rò rỉ ("lệnh này CÓ thật, chỉ là anh không được xem"). Câu thông báo **giống hệt** câu khi lệnh không tồn tại — có test khóa riêng điều này.
- **Đã áp cho:** 6 đường đọc theo `:id` · **Gantt** và **màn Thực thi** (lọc ngay trong truy vấn, không có `:id` nào để kiểm) · **tra lô theo mã** (`task-by-code` — lô của lệnh ngoài phạm vi trả cùng câu với lô không tồn tại) · **2 đường phế** có nối tới lệnh (`daily-wos`, `daily-details`). Lịch sử kho đã có phạm vi từ trước (K-08).
- **KHÔNG áp được cho các đường phế còn lại** (`records`, `all-records`, `statistics`, `summary`, `workers`): phế ghi theo **NGÀY + NHÂN VIÊN**, không gắn lệnh cũng không gắn nhà máy (thiết kế §9) → **không có cột nào để lọc**. Đây là giới hạn thiết kế, không phải việc bỏ sót. Muốn lọc thì phải gắn phế với nhà máy/đơn vị trước — **chưa hỏi chủ dự án, không tự quyết.**
- **CHƯA CHỐT — phạm vi theo KHO:** dòng tồn chưa có vị trí (`location_id` NULL → `w.name` NULL) hiện **đang BỊ ẨN** khỏi người có phạm vi kho. Câu hỏi song song với lệnh chưa gán nhà máy nhưng cho **kho**; chủ dự án chưa trả lời nên **giữ nguyên hành vi**, không tự quyết (luật 11). Đã ghi chú ngay trong `dataScope.js` và có test khóa để ai đổi thì phải cố ý.
- **Đã kiểm chứng:** 13 test mới/đổi trong `datascope.test.js`. Test cũ *"HIỆN TRẠNG (B1): chi tiết lệnh KHÔNG áp phạm vi"* đã **đảo kỳ vọng** sang 404, ghi rõ lý do trong chính file để không ai khôi phục. `npm test` **404/404**. Kiểm ngược: bỏ chốt chặn + mở điều kiện danh sách → **7 test đỏ**, phục hồi → xanh.
- **BÀI HỌC — "lưới rỗng", gặp hai lần trong cùng đợt:** test Gantt và màn Thực thi viết ra ban đầu **xanh ngay** mà không cần sửa code — vì hai lệnh dùng trong test **chưa có công đoạn nào**, nên danh sách rỗng và *"không lọt lệnh nhà máy khác"* thỏa một cách vô nghĩa. Lần trước (S1-20) cũng y vậy ở test tồn kho. **Quy tắc rút ra: test lọc/phạm vi phải kiểm CẢ HAI CHIỀU — thấy cái của mình VÀ không thấy cái của người khác — và phải có dữ liệu thật ở cả hai phía.** Chỉ kiểm một chiều thì truy vấn trả rỗng cũng xanh.
- **Xem lại khi:** chốt phạm vi cho KHO; hoặc muốn gắn phế với nhà máy để lọc được các đường phế còn lại.

### D13 — Phạm vi theo KHO với dòng tồn chưa có vị trí: KHÔNG xử lý
- **Ngày:** 2026-12-08. Khép lại câu hỏi để mở ở D12.
- **Chốt:** **không cần xử lý.** Dòng tồn chưa có vị trí (`location_id` NULL → `w.name` NULL) là **dữ liệu cũ mà chủ dự án sẽ bỏ đi**, nên cứ để chúng bị ẩn khỏi người có phạm vi kho. **Khác** với lệnh chưa gán nhà máy (S1-21 cho thấy) — đừng "làm cho nhất quán".
- **Vì sao an toàn để bỏ qua:** chốt chặn **M14** (`inventoryController.js:378` — *"Vui lòng chọn kho / vị trí."*) đã **không cho tạo dòng mới nào thiếu vị trí**, nên số dòng này chỉ giảm, không tăng. Những dòng đó cũng vốn đã không hiện ở cây kho và không chuyển / xuất / giao được.
- **Đã làm:** chỉ ghi chú lại trong `core/dataScope.js` (nhánh WAREHOUSE) cho người sau khỏi hỏi lại. **Không đổi một dòng code chạy nào**, test giữ nguyên (test khóa `w.name = $1` không có nhánh "chưa gán" vẫn đúng).

### D14 — Lệnh đã ĐÓNG thì không trả NVL được nữa (chặn một chiều)
- **Ngày:** 2026-12-08. Plan: `docs/ai/plans/2026-12-08-chan-tra-nvl-sau-khi-dong-lenh.md`.
- **Chốt:** **chặn một chiều** — "đóng rồi mới trả" thì chặn; **"trả rồi mới đóng" VẪN CHO QUA**.
- **Tìm ra thế nào:** lỗi test chập chờn `closing.race.test.js:161`, tái hiện **2 lần trong 170 lượt** đo ngày 2026-12-08. **Đây là lỗi nghiệp vụ thật, không phải lỗi test, cũng không phải lỗi thao tác của người dùng.**
- **Câu báo lỗi cũ trong test ĐOÁN SAI nguyên nhân** ("bên đóng đọc số cũ"). Hai luồng khóa **cùng thứ tự** (`outbound_slips FOR UPDATE` → `production_orders FOR UPDATE`) nên chạy tuần tự, không ai đọc số bẩn.
- **Lỗ thật:** `createMaterialReturn` (`productionController.js:1248`) chỉ chặn `status === 'Đã hủy'`, **không kiểm cờ đã đóng** (`close_reason`). Hệ quả:
  ```
  Đóng lệnh trước: khai hao hụt 100, không trả gì → NVL vẫn "còn trả được 100"
  Rồi ai trả 100  → kho +100, mà hao hụt 100 vẫn nằm đó → SỔ THỪA 100
  ```
  Thứ tự nào thắng là ngẫu nhiên → lỗi chỉ hiện ~1/10 lượt chạy cả bộ.
- **Con số hao hụt KHÔNG sai** (lúc ghi thật sự chưa ai trả gì). Cái sai là **cho trả sau khi đã chốt sổ** → chỉ cần chặn, **không sửa số nào**.
- **Vì sao không chọn "trả xong thì tự giảm hao hụt đã ghi":** bản ghi hao hụt có thể **đã được duyệt** (`approved_by`, `approved_at`); sửa số đã duyệt là phá kỷ luật sổ sách, nguy hiểm hơn lỗi đang chữa.
- **Vì sao chặn gần như không làm phiền ai:** màn đóng lệnh **đã tự điền sẵn** số NVL cần trả theo tỉ lệ sản lượng thực tế (`close-preview` → `suggested_items`, điền ở `closing.jsx:111`). Để nguyên là trả hết phần chưa dùng → hao hụt 0 → **cả hai thứ tự đều đúng sổ**. Lỗ chỉ mở khi người đóng **sửa số trả xuống thấp hơn** số điền sẵn (khai hao hụt thật). Sau khi chặn, chỉ người đó mới gặp, và bấm **"Hủy hoàn thành"** là làm lại được.
- **ĐÃ DÒ hai luồng cùng loại — KHÔNG có lỗ:** lệnh đã đóng thì **xuất NVL** (`request-materials`) và **nhập sản lượng** (`PUT /production/tasks/:id`) **đều đã bị chặn sẵn**. Hiện trạng này được **khóa bằng test** (`closing.guard.api.test.js`, test "DÒ (không siết)") để hôm nào đổi là đỏ ngay.
- **Hai test race cũ đang CHE lỗi, đã sửa cả hai:**
  1. Test ở `:161` kỳ vọng `okCount === 2` + hao hụt 0, tức mặc định bên trả **luôn** thắng → chập chờn.
  2. Test *"mỗi bên trả một nửa"* chỉ kiểm **tổng đã trả**, **không kiểm hao hụt bao giờ** — nên khi bên đóng thắng (trả 50 + hao hụt 50, rồi bên kia trả thêm 50 = **sổ thừa 50**) nó **vẫn XANH**.
  Nay cả hai khóa đúng **đẳng thức sổ**: `đã trả + hao hụt == số đề xuất`, cộng kho khớp số đã trả. Kỳ vọng **không phụ thuộc thứ tự thắng** → hết chập chờn mà vẫn bắt được lỗi.
- **Đã kiểm chứng:** 7 test mới `backend/tests/closing.guard.api.test.js` (RED trước: 3 đỏ) + sửa 2 test trong `closing.race.test.js`. Kiểm ngược: bỏ chốt chặn → guard test đỏ ngay, và test race bắt được sổ lệch ở lượt thứ 6/6.
- **Test race thứ BA cũng chập chờn vì cùng một lý do, phát hiện muộn ở cổng kiểm chứng:** test *"đóng + trả cùng lúc, cả hai trả hết"* khóa cứng vào **câu chữ** của thông báo chặn (`/chỉ còn trả được/`). Sau khi thêm chốt chặn, bên thua có thể bị chặn vì *"đã đóng"* thay vì *"chỉ còn trả được"* — tùy bên nào thắng → **6/20 lượt đỏ**. Đã sửa thành nhận **cả hai lý do hợp lệ**. Sau sửa: **0/20 lượt đỏ**.
- **BÀI HỌC (ba lần trong hai phiên, cùng một họ):** kỳ vọng của test **không được phụ thuộc vào thứ tự thắng** hay vào **câu chữ** của thông báo. Ba kiểu đã gặp:
  1. **Lưới rỗng** (D12): chỉ kiểm "không thấy của người khác" → kết quả rỗng cũng xanh.
  2. **Một phía của đẳng thức** (D14): chỉ kiểm tổng đã trả, không kiểm hao hụt → sổ lệch vẫn xanh.
  3. **Khóa vào câu chữ** (D14): chặn đúng nhưng câu khác → đỏ oan, và đỏ ngẫu nhiên.
  Cách làm đúng: khóa **bất biến nghiệp vụ** (ở đây là `đã trả + hao hụt == đề xuất`, và kho khớp số đã trả), rồi **chạy lại nhiều lượt** (≥20) để chứng minh hết chập chờn — chạy một lượt xanh **không phải bằng chứng**.
- **Cổng kiểm chứng đã làm đúng việc của nó:** cả bộ xanh 411/411 hai lượt mà race riêng vẫn 6/20 đỏ. Nếu chỉ chạy cả bộ rồi báo xong thì đã giao một test chập chờn mới. **Test chập chờn phải đo bằng nhiều lượt chạy RIÊNG file đó.**
- **Một test chập chờn có thể là lỗi nghiệp vụ thật đang bị che**, không phải "test hay đỏ" — đó là bài học gốc của cả đợt này.

## Chưa chốt

Q1, Q2, Q5–Q10 ở `docs/specs/00-target-architecture.md` §8 **vẫn đang mở** (Q11 — D6; Q4 — D7; Q3 — D8). Các task trong `docs/specs/01-execution-roadmap.md` có ghi "Chờ Q…" chưa làm được.

Nhắc lại ngắn: Q1 phạm vi dữ liệu theo nhà máy · Q2 tách quyền xem/sửa tiền · ~~Q3 nhật ký đóng/hủy đóng lệnh~~ (đã chốt, D8) · ~~Q4 chặn tạm công đoạn Cắt~~ (đã chốt, D7) · Q5 nhánh `mobile-hr` · Q6 QC và OEE · Q7 phiếu giao/công nợ thuộc MES hay ERP · Q8 role xem báo cáo · Q9 trạng thái "Đang vận chuyển" · Q10 mỗi khách một DB hay dùng chung.
