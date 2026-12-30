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

### D15 — P2-01: bỏ 15 index trùng
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-01-bo-index-trung.md` (chủ dự án duyệt).
- **Đã làm:** 14 nhóm / 15 index thừa (audit 08 §2), mỗi bản thừa **giống hệt** bản giữ (cùng bảng, cùng một cột, btree, không WHERE, không UNIQUE) → không đổi kết quả truy vấn nào. Giữ bản ở schema nền.
- **Cái bẫy đã tránh:** trên DB đã có, `migrate.js` chạy lại khối POST-MIGRATION **mỗi lần deploy**. Nếu chỉ thêm DROP mà để nguyên dòng `CREATE INDEX IF NOT EXISTS` của bản thừa ở mục 8 thì mỗi lần deploy sẽ **dựng lại rồi xóa** index — vô ích, khóa bảng. Nên: gỡ 16 dòng CREATE (thay bằng ghi chú, theo đúng tiền lệ mục 37 / `idx_pt_production_order`) + mục **47** mới.
- **Mục 47 CREATE bản giữ TRƯỚC rồi mới DROP bản thừa** — phòng DB dựng từ lịch sử khác mà thiếu bản giữ: xóa mù sẽ làm bảng mất hẳn index trên cột đó. Idempotent.
- **Đã kiểm chứng:** 6 test `backend/tests/schema.indexes.test.js` (DB riêng `mes_test_schema_idx`): truy vấn `pg_index` **tổng quát** (bắt cả trùng phát sinh sau này) trên DB dựng mới; đủ 14 bản giữ; áp POST-MIGRATION 2 lần; DB cũ còn bản trùng → dọn sạch; DB cũ thiếu bản giữ → tạo lại bản giữ; và kiểm tĩnh schema không còn dòng CREATE của bản thừa. `npm test` **417/417** xanh 2 lượt. Kiểm ngược 2 chiều: thêm lại dòng CREATE thừa → đỏ; bỏ một DROP → đỏ.
- **Hai lỗi tự bắt được khi kiểm ngược:**
  1. Test tĩnh viết bằng template literal → `s` thành chữ "s", `` thành ký tự backspace → regex **không bao giờ khớp**, test xanh vô nghĩa. Lại đúng họ "lưới rỗng" (D12, D14). Kiểm ngược lộ ra; đã sửa.
  2. **`scripts/reset-test-db.js` gõ cứng 2 DB** (`mes_test_hr`, `mes_test_rolls`) → 3 DB test của các phiên trước (`mes_test_so_closelog`, `mes_test_report_perm`) và DB mới **không bao giờ được dựng lại sạch**, mang dữ liệu/cấu trúc từ lượt trước. Đã đổi sang **tự quét** `tests/*.test.js` — thêm file test dùng DB riêng là tự được dựng lại.
- **Rollback:** `CREATE INDEX IF NOT EXISTS` lại 15 bản thừa theo cặp bảng/cột ở mục 47; hoặc `git revert` rồi deploy.

### D16 — Không làm nhãn barcode / QR → bỏ phần index `task_code` của P2-02
- **Ngày:** 2026-12-08. **Chốt:** phần barcode dán nhãn **không làm**.
- **Hệ quả:** P2-02 có hai phần. Phần index `production_tasks(task_code)` được đề xuất với lý do *"quét QR tra lô theo mã, gọi thường xuyên"* → **không còn lý do, BỎ**. Câu kiểm mã lô trùng trên PRD không cần chạy nữa. Phần `inventory_transactions(created_at)` **vẫn làm**, đi cùng P2-03 (lọc ngày lịch sử kho), không liên quan barcode.
- **Không xóa code** tra lô theo mã (`/production/task-by-code/:code`) — vẫn nằm đó, đã áp phạm vi dữ liệu ở S1-21, để sau này làm nhãn thì dùng lại.

### D17 — P2-03: lọc ngày lịch sử kho dạng khoảng + index `created_at`
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-03-loc-ngay-lich-su-kho.md`. Gộp luôn phần còn lại của P2-02.
- **Hiện trạng đã sửa:** `inventoryController.js` lọc `(tr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $n::date` — **ép kiểu cột** trước khi so nên Postgres không dùng được index, quét toàn bảng `inventory_transactions` (bảng lớn nhanh nhất). Là chỗ duy nhất trong code lọc kiểu này.
- **Đã làm:** so **dạng khoảng** trên chính cột: `created_at >= 00:00 giờ VN ngày đầu` và `< 00:00 giờ VN ngày SAU ngày cuối`. Hai mốc là hàm dùng chung `vnDayStart` / `vnDayEnd` ở `core/lib/dates.js` (luật 10). Mục **48**: `idx_itx_created_at (created_at DESC)` — phục vụ cả lọc ngày lẫn `ORDER BY created_at DESC`.
- **Kết quả giống hệt cũ** — có test khóa đúng các mốc sát nửa đêm giờ VN (23:59 hôm trước, 00:00, 23:30, 00:30 hôm sau = 17:30 UTC hôm trước).
- **PHÁT HIỆN QUAN TRỌNG: Postgres ở máy dev đặt `TimeZone = Asia/Bangkok`** (cũng UTC+7). Nên code **quên** đổi giờ VN vẫn ra đúng trên máy này, và test qua API **không bắt được** — đã kiểm ngược: bỏ đổi giờ mà test API vẫn xanh. PRD có thể đặt UTC → lệch 7 tiếng. Đã thêm test chạy chính điều kiện lọc dưới `SET LOCAL TimeZone` = UTC / +07 / New York, kết quả phải y hệt; kiểm ngược lại thì bắt được.
  **Hệ quả rộng hơn (chưa làm, để chủ dự án biết):** mọi test liên quan ngày giờ ở máy này đều có thể đang "xanh nhờ máy chủ cũng +07". Chỗ nào trong code dựa vào múi giờ máy chủ thay vì ghi rõ `'Asia/Ho_Chi_Minh'` thì trên PRD đặt UTC sẽ lệch, mà test không báo.
- **Đã kiểm chứng:** 7 test `backend/tests/inventory.dateRange.test.js` (gồm EXPLAIN chứng minh điều kiện mới **dùng được index**, có đối chứng cách cũ không dùng được). `npm test` **424/424** xanh 2 lượt. Kiểm ngược: bỏ đổi giờ VN → đỏ; quên cộng 1 ngày ở mốc cuối → 4 đỏ.
- **Rollback:** `git revert`; `DROP INDEX IF EXISTS idx_itx_created_at`.

### D18 — P2-05: test luật phụ thuộc giữa các tầng
- **Ngày:** 2026-12-08. Test `backend/tests/architecture.test.js` — chỉ đọc mã nguồn, không cần DB. Quét `require` / `import` / `import()` ở cả backend (`backend/src`) và web (`src`).
- **Luật kiểm** (đúng nguyên văn `docs/specs/00-target-architecture.md` §2, không đặt thêm): `core/` không gọi `modules/` / `extensions/`; `modules/` không `require` `extensions/`; `modules/` không gọi thẳng module khác. File gốc (`routes.js`, màn khung web) là nơi lắp ráp, được gọi module.
- **Code hiện tại vi phạm 5 chỗ — ghi thành "NỢ ĐÃ BIẾT" kèm lý do, KHÔNG sửa vội trong P2-05** (nghiệm thu là "pass trên code hiện tại"):
  1–2. **`core/requireAuth.js` → `modules/auth`** (authController, roleController): cửa xác thực của **mọi API** dùng `decodeToken` / `isSessionActive` / `calculateEffectivePermissions` nằm trong controller của auth. **Đây là vi phạm luật cứng duy nhất** (core gọi lên). Sửa = dời các hàm đó xuống `core/` — **chạm bảo mật, cần plan riêng.**
  3. `modules/inventory` → `modules/production/materialGate` — nên dời `materialGate` xuống `core/lib`.
  4. `modules/masterData/masterData.route.js` → `productionController` — xem lại khi tách ở P2-07.
  5. Web: `modules/sales/Orders.jsx` → `modules/production/closing.jsx` — `closing.jsx` là phần dùng chung Sản xuất + Kinh doanh, nên dời ra chỗ dùng chung.
- **Test đỏ khi:** (a) có vi phạm MỚI ngoài danh sách nợ; (b) một mục nợ đã được sửa mà chưa xóa khỏi danh sách — để danh sách luôn đúng sự thật (sẽ nhắc khi tách code ở P2-07). Câu báo lỗi dặn **đừng thêm vào danh sách nợ trừ khi đã hỏi chủ dự án**.
- **Có test riêng cho CHÍNH BỘ QUÉT** (đủ kiểu import, thấy được >50 cạnh modules→core thật) — vì kiểm ngược đã chứng minh: khi bộ quét hỏng, test "không có vi phạm mới" **vẫn XANH** (không thấy gì thì không thấy vi phạm) — đúng họ "lưới rỗng", lần thứ 5. Chỉ test tự kiểm bộ quét bắt được.
- **Đã kiểm chứng:** 5 test; `npm test` **429/429** xanh 2 lượt. Kiểm ngược 3 kiểu: thêm vi phạm mới (core → sales) → đỏ; "sửa" một mục nợ → đỏ (danh sách sai sự thật); làm hỏng bộ quét → 3 test đỏ.
- **LƯU Ý:** file test nằm trong `backend/tests/` nên theo D3 / `.gitignore` **chỉ ở máy này, không lên GitHub** — lưới chặn cho P2-07 chỉ chạy trên máy này.

### D19 — P2-07: tách `productionController.js` (1.762 dòng) thành 9 file, giữ nguyên hành vi
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-07-tach-production-controller.md`.
- **Đã làm:** dời **nguyên văn** từng hàm sang 9 file cùng thư mục, mỗi file ≤ 350 dòng:
  `orderReadService` (112) · `orderService` (326) · `orderRecompute` (85) · `scheduleService` (146) · `taskService` (310) · `taskCompletionService` (220) · `stockPostingService` (239) · `materialPlanService` (202) · `materialIssueService` (220).
  `productionController.js` còn **45 dòng**, làm **mặt tiền** xuất lại đúng 30 tên cũ → 4 file đang gọi vào nó và 2 file test **không sửa gì**. Lộ trình gợi ý 4 file (`orderService` / `taskService` / `materialService` / `stockPostingService`) nhưng với giới hạn 350 dòng thì phải chia nhỏ hơn.
- **Chỉ DỜI, không SỬA — bằng chứng:** tách bằng script cắt theo ranh giới hàm (không chép tay 1.700 dòng); script tự so toàn bộ dòng trước/sau và dừng nếu có dòng rơi hay nhân đôi. Mặt tiền xuất ra **giống hệt trước**: 30 tên, cùng kiểu, cùng số tham số, `SELECT_JOIN` cùng độ dài.
- **Kiểm thiếu `require`** (lỗi chỉ lộ khi đúng nhánh đó chạy — test có thể không đi qua): quét mọi tên cấp cao nhất của file gốc xuất hiện ở đâu trong file mới mà không khai báo → chỉ 2 chỗ, đều nằm trong **chú thích**. Đồ thị require giữa các file mới **không có vòng** (vòng trong CommonJS làm hàm nạp ra `undefined` âm thầm). Có một `require('./closingController')` nằm **trong thân hàm** `reopenTask` — y như bản gốc, chạy lúc gọi, không tạo vòng lúc nạp.
- **Đã kiểm chứng:** `npm test` **429/429** xanh 2 lượt (lượt 1 và 3). Lượt 2 có `nvl.review1.api.test.js` đỏ **ở cấp file** — đã xác minh bằng `crash.log`: mã thoát `0xC0000409` (Node tự abort trước khi test nào chạy) = lỗi hạ tầng đã chốt để nguyên; chạy riêng file đó 5/5 lần xanh. Test kiến trúc (P2-05) vẫn xanh.
- **Thêm hàm mới:** viết vào file `*Service.js` phù hợp rồi xuất lại ở mặt tiền.

### D20 — P2-08: ghi kho Thổi/Cắt ra extension `film-bag` qua điểm mở rộng
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-08-film-bag-extension.md`.
- **Đã làm:** `core/hooks.js` (mới) — điểm mở rộng, **tên hook cố định**; lõi chỉ gọi vào đây, không `require` extensions/. `extensions/registry.js` (mới) — extension đang bật, **gõ cứng `['film-bag']`** (bật/tắt theo cấu hình là P2-09). `extensions/film-bag/` (mới) — nhánh Thổi/Cắt **dời nguyên văn** bằng script có kiểm không rơi dòng; chỉ đổi vỏ `return bail(400, X)` → `return { block: X }` để lõi tự ROLLBACK + trả 400 như cũ. Nạp registry ở `src/routes.js` (nơi lắp ráp).
- **Lõi không còn rẽ nhánh 'Thổi'/'Cắt' trong luồng ghi kho** (nghiệm thu lộ trình): `postTaskStock` chỉ gọi hook; không extension nào nhận → trả 0 — **đúng y** nhánh "công đoạn khác" có sẵn (hành vi trung tính spec §4).
- **Quyết định kỹ thuật tự chốt — dời CẢ chiều ngược** (hoàn kho khi "Hủy hoàn thành" dòng trong `reopenTask`), không chỉ `postTaskStock` như lộ trình ghi. Lý do: chỉ dời chiều xuôi thì khi tắt extension (P2-09), lõi không ghi kho nhưng **vẫn đảo kho Thổi/Cắt khi hủy hoàn thành** → trừ số hàng chưa từng nhập. → thêm hook thứ hai `production.stepReopened` (đã ghi vào spec §4).
- **Chốt an toàn:** chưa nạp registry mà gọi hook → **báo lỗi**, không lặng lẽ chạy trung tính (lặng lẽ = không ghi kho mà không ai biết). Tên hook lạ khi đăng ký → báo lỗi ngay.
- Hàm trợ giúp cuộn/vị trí (`locOf`, `resolveBlowOutput`, `resolveCutRollProduct`, `getRollProductId`) **để nguyên** ở `stockPostingService`, extension gọi xuống (`extensions → modules` hợp lệ) — dời khi làm routing (P3-02). Dọn 27 import không còn dùng ở 2 file lõi.
- **Ngoài phạm vi** (còn chuỗi Thổi/Cắt nhưng không thuộc luồng ghi kho): thứ tự xếp dòng `stageRank`, `orderReadService`, `taskService`, `planningController`, `rollAvailability` → P3-02.
- **Đã kiểm chứng:** 7 test mới `backend/tests/extensions.hooks.test.js` (RED trước 7 đỏ; test trung tính có đối chứng: có film-bag thì cùng dòng Thổi nhập đủ 50 kg). **61 test kho có sẵn KHÔNG sửa dòng nào vẫn xanh** (rolls.*, cut.shortage) — gồm đường hoàn kho + các câu chặn + kiểm tồn sau khi bị chặn. Test kiến trúc xanh. `npm test` **436/436** xanh 2 lượt; build xanh. Kiểm ngược: lõi bỏ qua câu chặn của extension → 6 đỏ; extension không nhận ghi kho → 14 đỏ.
- **Không đổi CSDL — không cần migrate.**
- **Khi làm P2-09:** nếu chuyển registry sang đọc cấu hình, **film-bag không được tắt mặc định** — tắt nó thì Thổi/Cắt không ghi kho.

### D21 — P2-09: module Tái chế thành extension `plastic-recycling`, bật/tắt bằng cấu hình
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-09-plastic-recycling-extension.md`.
- **Đã làm:** backend `modules/recycling/` → `extensions/plastic-recycling/`; web `src/modules/production/RecyclingModule.jsx` → `src/extensions/plastic-recycling/` (cả hai bằng `git mv`, giữ lịch sử; cùng độ sâu nên đường dẫn import không đổi). Module vốn **khép kín** (chỉ dùng `core/`, không ai dùng ngược) nên dời không kéo theo gì.
- **Công tắc:** khóa `ext_plastic_recycling` trong `DEFS` (`core/lib/settings.js`) — kiểu `int` 0/1 (màn "Cài đặt hệ thống" đã hỗ trợ `int`, tự hiện ô ở nhóm "Module mở rộng", tự kiểm khoảng 0–1), **mặc định 1 = BẬT** → chưa ai chỉnh thì như cũ. Web nhận qua `/lookups` sẵn có.
- **Backend:** `extensions/registry.js` gắn route extension (đúng chỗ cũ, **sau** `requireAuth`) qua một cổng: đường dẫn không phải `/recycling…` → bỏ qua ngay, **không truy vấn DB**; đúng `/recycling…` mà đang tắt → bỏ qua cả router → **404**. Đọc cấu hình **mỗi request** (dùng `getAppSettings` sẵn có) → **đổi có hiệu lực ngay, không cần khởi động lại**.
- **Web:** `src/extensions/registry.jsx` khai báo menu + route của extension; `MesApp.jsx` **không import thẳng** màn extension (spec §2), lấy từ registry. Tắt → mục menu không có mặt (ẩn với **cả admin** — tắt module = không ai thấy), route không được dựng.
- **Quyết định kỹ thuật tự chốt:** `film-bag` **KHÔNG có công tắc** (luôn bật) — tắt nó thì Thổi/Cắt không ghi kho (D20). Muốn cho bật/tắt film-bag là quyết định riêng, phải hỏi chủ dự án. Quyền `recycling` của vai trò giữ nguyên: cấu hình quyết định module CÓ hay KHÔNG; quyền quyết định AI được dùng.
- **Tắt không xóa dữ liệu:** bảng `recycling_*` giữ nguyên, bật lại là thấy đủ.
- **Đã kiểm chứng:** 8 test `backend/tests/extensions.recycling.test.js` (DB riêng): mặc định 200; tắt → GET/POST/GET theo id đều 404; bật lại → 200 ngay; tắt không ảnh hưởng route lõi; chưa đăng nhập vẫn 401; film-bag không có công tắc; code đã rời lõi; MesApp không import thẳng. Test kiến trúc xanh. `npm run build` xanh. Kiểm ngược: cổng luôn coi là bật → test tắt-404 đỏ.
- **KHÔNG kiểm được bằng máy:** chạy thử giao diện thật (app nối CSDL thật). Phần ẩn menu chỉ kiểm qua build + test tĩnh. **Chủ dự án nên thử:** Cài đặt hệ thống → "Bật module Tái chế nhựa" đặt 0 → tải lại trang → menu "Quản lý tái chế" biến mất; đặt 1 → hiện lại.
- **Không đổi CSDL** (khóa chưa có dòng thì lấy mặc định 1) — không cần migrate.

### D22 — P2-16: ẩn số điện thoại nhân viên khi không có quyền xem danh mục Nhân viên
- **Ngày:** 2026-12-08. Làm thẳng (việc nhỏ, rõ, theo đúng lộ trình).
- **Hiện trạng đã sửa:** danh mục nhân viên **đọc để mở** (dropdown phân công, app mobile) nên ai đăng nhập cũng lấy được danh sách **kèm số điện thoại**.
- **HAI đường lộ, bịt cả hai:**
  1. **Trường trả về** — `hideEmployeePhone` (`core/lib/visibility.js`, cùng kiểu `hideCustomerContact` sẵn có) đặt `phone = null` khi không có `md_employees:view` (admin luôn được).
  2. **Tìm kiếm** — `phone` nằm trong cột tìm kiếm: chỉ ẩn trường trả về thì vẫn **dò ra số máy** bằng `?q=0909…` hay `?phone=0909…` rồi xem ai hiện ra. Thêm tùy chọn `hiddenSearchCols(req)` vào `core/genericCrud.js` (mặc định không ẩn gì → danh mục khác không đổi) để bỏ `phone` khỏi cả `?q` lẫn `?phone` với người không có quyền.
- Danh sách nhân viên **vẫn đọc được** với mọi người (không chặn oan dropdown); tìm theo tên vẫn được; người có quyền tìm theo SĐT vẫn như cũ.
- **Đã kiểm chứng:** 5 test `backend/tests/employees.phone-hidden.test.js` (RED trước 3 đỏ), gồm test **không có tín hiệu để dò**: `?phone=<số đúng>` và `?phone=<số bịa>` phải cho cùng kết quả. Kiểm ngược từng lớp: bỏ chặn tìm kiếm → 2 đỏ; bỏ ẩn trường → 1 đỏ.
- **Lỗ CÙNG LOẠI ở KHÁCH HÀNG — đã sửa luôn (chủ dự án bảo 2026-12-08):** khách đã ẩn trường liên hệ khi trả về (`hideCustomerContact`) nhưng `phone` vẫn nằm trong cột tìm kiếm khách → người xem đơn mà không có quyền liên hệ **dò được SĐT khách** bằng `?q=` / `?phone=`. Sửa bằng đúng cơ chế `hiddenSearchCols` (`customerHiddenSearchCols` bỏ mọi trường liên hệ khỏi tìm kiếm). 4 test `backend/tests/customers.phone-search.test.js` (RED trước 2 đỏ, xác nhận lỗ có thật); kiểm ngược bỏ phần chặn → 2 đỏ.

### D23 — P2-17: chỉ nhận loại tệp đính kèm an toàn; loại không xem trực tiếp được thì tải về
- **Ngày:** 2026-12-08. Làm thẳng (việc nhỏ, rõ, theo lộ trình).
- **Hiện trạng đã sửa:** tài liệu sản phẩm lưu dạng chuỗi `data:<loại>;base64,…`, web mở trong iframe; trước đây nhận **mọi** loại → tệp HTML / SVG (có thể chứa script) được lưu và mở ra trong app.
- **Đã làm — một định nghĩa `core/lib/attachments.js`:**
  1. **Danh sách trắng** khi tải lên: ảnh PNG/JPEG/GIF/WEBP, PDF, văn bản thuần/CSV, Word, Excel, PowerPoint. **Không** nhận HTML, SVG, XML, JS… Đây là **mặc định an toàn do người làm chọn** — chủ dự án cần loại khác thì thêm vào `ALLOWED`.
  2. Kiểm **CẢ HAI** chỗ khai loại tệp — trường `content_type` VÀ loại **trong** chuỗi `data:` — đều do phía gửi điền; phải khớp nhau. Lưu loại **thật** (ruột chuỗi data:), không lưu lời khai.
  3. Khi lấy tệp, máy chủ trả `inline_ok` (xét theo **ruột** chuỗi data:, không tin cột `content_type`): ảnh / PDF / văn bản thuần → web **mở trực tiếp**; còn lại — kể cả **dữ liệu CŨ đã lỡ lưu HTML** trước bản này — web **tải về** (`<a download>`), không bao giờ mở ra trong app.
  4. Web: ô chọn tệp thu hẹp cho khớp danh sách trắng (trước cho chọn `image/*` gồm cả SVG).
- **Đã kiểm chứng:** 8 test `backend/tests/attachments.whitelist.test.js` (RED trước 7 đỏ): HTML → 400 và không lưu (nghiệm thu lộ trình); SVG → 400; khai ảnh mà ruột HTML → 400; chuỗi không đúng dạng → 400; loại hợp lệ vẫn tải lên; `inline_ok` đúng cho ảnh / Excel / dữ liệu cũ HTML / dữ liệu cũ khai ảnh mà ruột HTML. Kiểm ngược: bỏ chặn tải lên → 4 đỏ; `inline_ok` luôn true → 3 đỏ.
- **Không đổi CSDL — không cần migrate.** Dữ liệu cũ không bị sửa; chỉ cách mở thay đổi.
- **Chưa chạy thử giao diện thật** (app nối CSDL thật). Chủ dự án nên thử: mở một tệp ảnh/PDF (phải xem được như cũ) và một tệp Excel (giờ sẽ tải về thay vì mở).

### D24 — P2-15: cache quyền theo vai trò, đổi quyền có hiệu lực NGAY ở mọi tiến trình
- **Ngày:** 2026-12-08. Plan `docs/ai/plans/2026-12-08-p2-15-cache-quyen.md`.
- **Hiện trạng đã sửa:** `requireAuth` chạy cho MỌI request đọc **toàn bộ** bảng `roles` (kèm jsonb quyền) rồi tính quyền kế thừa.
- **Đã làm:** cache `role_id → quyền hiệu lực` trong `core/requireAuth.js`, gắn với **"dấu phiên bản" của bảng roles** = md5 trên (id, updated_at, is_deleted) mọi dòng, lấy **kèm câu truy vấn user sẵn có** → cache trúng thì bớt hẳn một lượt gọi CSDL. Dấu đổi → bỏ hết cache (vai trò kế thừa nhau).
- **KHÔNG làm kiểu "xóa cache khi lưu quyền" như lộ trình ghi** — quyết định kỹ thuật tự chốt: cache nằm trong bộ nhớ **từng tiến trình**; repo chạy 1 tiến trình nhưng PRD do người khác deploy, **không biết chắc** có chạy nhiều tiến trình. Nếu có: thu hồi quyền ở tiến trình này, tiến trình khác vẫn cho dùng quyền cũ → lỗ bảo mật. Dấu phiên bản đúng trong mọi trường hợp, kể cả sửa thẳng CSDL.
- **Không dùng `max(updated_at)` làm dấu:** hai giao dịch chồng nhau có thể commit lệch thứ tự thời gian → dấu không đổi dù dữ liệu đã đổi. md5 trên mọi dòng thì mọi thay đổi đã commit đều đổi dấu.
- Quyền **riêng** của user (`users.permissions`) vẫn đọc mỗi request — không cache. Dấu phiên bản bị xóa khỏi `req.user` sau khi dùng.
- **Đã kiểm chứng:** 6 test `backend/tests/auth.permCache.test.js`: cache trúng (5 request → tính 1 lần); thu hồi qua API → 403 ngay; **sửa thẳng CSDL (giả lập tiến trình khác lưu) → hiệu lực ngay**, cấp lại cũng ngay; sửa vai trò cha → con đổi theo ngay; xóa mềm vai trò cha → con mất quyền ngay; quyền riêng user hiệu lực ngay. Toàn bộ test quyền có sẵn không sửa vẫn xanh. `npm test` **467/467** sạch 2 lượt; build xanh.
- **Kiểm ngược — suýt lại "lưới rỗng":** lần phá đầu (bỏ dòng làm mới cache) thì các test chống dữ liệu cũ **vẫn xanh** — vì phá kiểu đó vô tình **tắt hẳn cache** chứ không làm cache **giữ dữ liệu cũ**. Phá lại đúng kiểu (vẫn lưu, không bao giờ làm mới) → **4 test đỏ**. Bài học: phép phá phải tạo ra **đúng lỗi** cần bắt, không chỉ "làm khác đi".
- **Không đổi CSDL — không cần migrate.**

### D25 — P2-10: bỏ thông tin công ty / tên miền riêng khách khỏi code
- **Ngày:** 2026-12-08. Làm thẳng theo lộ trình (chủ dự án bảo "làm tiếp P2-10").
- **Nghiệm thu đạt:** `backend/src` và `backend/app.js` không còn tên công ty, MST, địa chỉ, SĐT, tài khoản ngân hàng, email, tên miền của khách (có test quét).
- **Đã làm:**
  1. `core/lib/settings.js`: mặc định 6 ô thông tin công ty → **rỗng** (điền ở "Cài đặt hệ thống" khi triển khai). Web `src/appSettings.js` cũng rỗng.
  2. `backend/app.js` CORS: mặc định **chỉ còn localhost** (máy dev); bỏ `procject-mes.vercel.app`. Môi trường thật lấy từ biến `CORS_ORIGINS` — `render.yaml` đã khai báo; hướng dẫn máy chủ ghi PRD dùng `mes.ngocanthu.vn` vốn **không có** trong mặc định cũ → PRD chắc chắn đã đặt biến này.
  3. Migration mục 25 (chạy mỗi lần deploy từ 2026-10-21) **gỡ 4 dòng ghi sẵn** company_name/tax/address/phone — trước đây chúng ghi thông tin của khách hiện tại vào **mọi** CSDL, kể cả CSDL mới của khách khác. CSDL đã chạy mục 25 **vẫn giữ** các dòng đã ghi.
  4. Migration **mục 49** (mới): chép giá trị mặc định cũ của code vào `app_settings` — **chỉ khi CSDL đã có dữ liệu nghiệp vụ** (đơn hàng / lệnh SX), **không ghi đè** giá trị đã có. Trên PRD thực chất chỉ bổ sung `company_bank`, `company_email` (2 ô mục 25 chưa từng ghi) → phiếu in **không đổi**. Dữ liệu riêng khách cố ý để ở migration, không ở `backend/src`.
- **PHÁT HIỆN — CẦN CHỦ DỰ ÁN KIỂM:** mục 25 từng ghi sẵn **MST `0316748578` và địa chỉ "Số 8F3, Đường DD6, … Quận 12"** — **KHÁC** mặc định trong code (`0318115683`, "119/1 Đường Đỗ Mười … Thới An"). Vì mục 25 không ghi đè và chạy từ 2026-10-21, **PRD nhiều khả năng đang IN MST và địa chỉ CŨ (Quận 12) trên phiếu**, trừ khi admin đã tự sửa ở "Cài đặt hệ thống". Mặc định trong code (bản mới) chưa từng được dùng cho 4 ô đó trên PRD. Bản này **không đổi** giá trị nào trên PRD — chỉ chủ dự án biết bản nào đúng: mở "Cài đặt hệ thống" → nhóm "Công ty (in trên phiếu)" để xem và sửa.
- **Ngoài phạm vi (web, chưa làm):** logo `/logo.svg` + chữ "Ngọc An Thư" ở `src/components.jsx`, "Bao Bì Ngọc An Thư" ở `src/Login.jsx` — đổi thương hiệu theo khách là việc riêng (giai đoạn 4).
- **Đã kiểm chứng:** 6 test `backend/tests/settings.neutral.test.js` (DB riêng): quét mã nguồn; DEFS rỗng; CSDL mới → ô trống; CSDL đã có dữ liệu → mục 49 chép giá trị (phiếu không mất tên); admin đã sửa → không ghi đè; CORS mặc định không tin tên miền khách. Kiểm ngược: bỏ điều kiện "đã có dữ liệu" → CSDL mới bị gán thông tin khách → đỏ. `npm test` **473/473** sạch 2 lượt; build xanh.
- **Có thay đổi CSDL (mục 49, chỉ thêm dòng thiếu, không ghi đè) → khi deploy chạy `npm run migrate`.**

### D27 — Quyền Thực thi xem được việc của đội mình (bổ sung D12)
- **Ngày:** 2026-12-29. **Chủ dự án chốt** khi gộp nhánh chấm công: D12 đòi quyền xem Lệnh sản xuất cho cả danh sách việc, nên vai trò "Công nhân" (tổ trưởng cũng dùng) thấy trống.
- **Quy tắc:** có quyền xem Thực thi + gắn đội → thấy việc thuộc công đoạn của đội. Lệnh sản xuất, Gantt, NVL giữ nguyên D12. Chi tiết: `docs/specs/phan-quyen-cong-doan.md` mục 2.

### D26 — P2-04 (phân trang server): TẠM HOÃN, chờ số liệu PRD
- **Ngày:** 2026-12-08. **Chủ dự án chốt: tạm hoãn**, chờ số dòng thật trên PRD (câu thống kê P0-00a, `docs/audit/08-hieu-nang.md` §6) rồi mới quyết.
- **Vì sao không làm theo đúng chữ lộ trình ("mặc định 200 dòng") — khảo sát 2026-12-08:**
  1. `DataTable` dùng chung (`src/components.jsx`) **lọc + tìm + chia trang ở trình duyệt trên TOÀN BỘ dòng**: lọc theo cột (text không dấu / select / date), ô lọc "select" dựng lựa chọn từ toàn bộ dòng. Máy chủ chỉ trả 200 → tìm đơn cũ báo **không thấy** dù có, ô lọc **thiếu lựa chọn** — **không có lỗi nào hiện ra**.
  2. **Ba chỗ cần TOÀN BỘ dữ liệu**, sẽ sai âm thầm nếu bị cắt: `Deliveries.jsx:266` (`inventory.list()` lấy cột tồn — SP thứ 201 trở đi hiện tồn trống); `Receivables.jsx:291` (`paymentReceipts.list()` xuất Excel thanh toán — thiếu dòng); màn tồn kho `Inventory.jsx` (gom nhóm, cộng tổng theo lô — tổng sai).
  3. **Hiệu năng hiện chưa phải vấn đề**: audit 08 đo mọi truy vấn < 5 ms; phiếu giao ở máy dev 96 dòng. 5 API (đơn hàng, phiếu giao, phiếu thu, tồn kho, tái chế) đều **chưa** phân trang; chỉ lịch sử kho có sẵn `limit/offset/has_more`.
- **Khi làm lại, hai hướng đã cân nhắc:** (a) chỉ làm phần nền — máy chủ hỗ trợ `limit/offset/has_more` khi được hỏi, MẶC ĐỊNH vẫn trả hết (không màn nào đổi); (b) làm đầy đủ — chuyển lọc từng cột của 5 màn (kể cả tìm không dấu) sang máy chủ, sửa 3 chỗ cần toàn bộ dữ liệu, rồi mới bật mặc định 200 — lớn, rủi ro cao, cần plan riêng.

## Chưa chốt

Q1, Q2, Q5–Q10 ở `docs/specs/00-target-architecture.md` §8 **vẫn đang mở** (Q11 — D6; Q4 — D7; Q3 — D8). Các task trong `docs/specs/01-execution-roadmap.md` có ghi "Chờ Q…" chưa làm được.

Nhắc lại ngắn: Q1 phạm vi dữ liệu theo nhà máy · Q2 tách quyền xem/sửa tiền · ~~Q3 nhật ký đóng/hủy đóng lệnh~~ (đã chốt, D8) · ~~Q4 chặn tạm công đoạn Cắt~~ (đã chốt, D7) · Q5 nhánh `mobile-hr` · Q6 QC và OEE · Q7 phiếu giao/công nợ thuộc MES hay ERP · Q8 role xem báo cáo · Q9 trạng thái "Đang vận chuyển" · Q10 mỗi khách một DB hay dùng chung.
