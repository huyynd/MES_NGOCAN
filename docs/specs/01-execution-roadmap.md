# 01 — Lộ trình thực thi

> Trạng thái: **Bản nháp, chờ chủ dự án duyệt.** Viết ngày 2026-12-02 từ `docs/audit/01`–`09` và `00-target-architecture.md`.
> Mỗi task đủ nhỏ để giao cho một phiên Claude Code, theo quy trình trong `CLAUDE.md`: đọc spec → kế hoạch → chờ duyệt → TDD → Definition of Done.
> Task có ghi **Chờ Q…** thì chưa làm được cho tới khi câu hỏi tương ứng ở `00-target-architecture.md` §8 được chốt.
> Ký hiệu: **P0** = nguy cơ mất/lệch dữ liệu hoặc lộ dữ liệu · **P1** = quan trọng · **P2** = cải thiện.

## Quy ước chung cho mọi task

- **Rollback mặc định:** mỗi task là một nhánh `git` riêng và một commit riêng. Hoàn tác = `git revert <commit>`. Task có migration thì phải kèm file migration đảo ngược, hoặc ghi rõ "không đảo được" cùng bước sao lưu trước khi chạy.
- **Không task nào chạy trên PRD.** Phát hành lên PRD là bước riêng, theo checklist của `release-manager`.
- **Nghiệm thu chung** (cộng thêm tiêu chí riêng của từng task): bộ test backend không tăng số lỗi; `npm run build` thành công nếu chạm web.

---

## Tiến độ (cập nhật 2026-12-02)

Quyết định đã chốt: `docs/audit/00-decisions.md`.

**Nhóm 1A — xong.** `npm test` = **223/223 đạt, 0 lỗi** (trước: 48 lỗi). Đã chạy lặp lại nhiều lần cho cùng kết quả.

| ID | Trạng thái | Ghi chú |
|---|---|---|
| S1-01 | ⛔ Quyết định KHÔNG làm | Giữ test ở máy (quyết định D3). Chặn luôn task P3-09 (CI) |
| S1-02 | ✅ Xong | `npm test`, `npm run test:keep`, `npm run test:reset` |
| S1-03 | ✅ Xong | `scripts/reset-test-db.js`. Phát hiện bộ test dùng **2 DB** (`mes_test_hr`, `mes_test_rolls`), không phải 1 — audit 07 ghi thiếu. Dựng lại cả hai mới hết lỗi trùng mã |
| S1-04 | ✅ Xong | `scripts/run-tests.js` tự bỏ qua 21 file test HR khi chưa có `src/modules/hr`, tự chạy lại khi gộp nhánh. Không sửa nội dung file test HR (để gộp nhánh không xung đột) |
| S1-05 | ✅ Xong | Sửa 6 test theo quyết định D1, xóa 1 test theo D2, thêm test `R9b` khóa hành vi mới. **Không sửa code nghiệp vụ** |
| S1-06 | ✅ Xong | Xóa 6 script test lẻ ở gốc `backend/` (quyết định D4) |

**Nhóm 1B — XONG. Nhóm 1C — đang làm.** `npm test` = **327 test**. Chạy lặp 17 lần: 14 lần **0 lỗi**;
2 lần đỏ **một file** vì lỗi hạ tầng test có từ trước (xem "Lỗi test chập chờn" dưới) — không phải lỗi nghiệp vụ.

| ID | Trạng thái | Ghi chú |
|---|---|---|
| S1-10 | ✅ Xong | `tests/closing.api.test.js` (14 test qua API) + `tests/closing.window.test.js` (5 test thuần cho `closeWindow`). Tách ra 2 file vì **không thể** cấu hình "ngoài khoảng ngày" vào ngày cuối tháng (`open_day` bị kẹp về ngày cuối tháng) — biên và phép kẹp phải kiểm bằng `now` giả |
| S1-11 | ✅ Xong | `tests/closing.status.test.js` (7 test). Kiểm bằng cách **tắt tạm guard** `productionController.js:375` → 4 test đỏ, bật lại → xanh, nên test thật sự khóa được hành vi |
| S1-12 | ✅ Xong | `tests/receivables.alloc.test.js` (15 test gọi trực tiếp `core/lib/receivables.js`) + `tests/receivables.totals.api.test.js` (6 test đối chiếu Dashboard ↔ Báo cáo giám đốc). **Phát hiện lệch số → câu hỏi Q11** |
| S1-13 | ✅ Xong | `tests/money.visibility.test.js` (12 test qua API). Có hàm soi TOÀN BỘ JSON trả về, chặn cả trường tiền và con số tiền lọt ra. Kiểm bằng cách tắt tạm chốt ẩn tiền ở `deliveryController.js:99` → test đỏ |
| S1-14 | ✅ Xong | `tests/authz.routes.test.js` (6 test). **Tự đọc bảng route Express** rồi gọi hết — thêm route ghi mới mà quên chốt quyền là test đỏ ngay, không phải nhớ cập nhật test. Kết quả: **101/101 route ghi đều trả 403**, xác nhận kết luận rà tay của audit 06 |
| S1-15 | ✅ Xong | `tests/datascope.test.js` (12 test). Ghi lại **hành vi hiện tại**, kể cả các chỗ thoáng (B1, B2) — xem ghi chú dưới |
| S1-16 | ✅ Xong | `tests/deliveries.flow.test.js` (13 test qua API). Phủ: phiếu mới luôn "Bản nháp" → giao hàng trừ kho FIFO + sinh phiếu xuất `PXK` + đổi trạng thái đơn (1 phần / Hoàn thành); chặn giao lần 2, chặn khi thiếu tồn, chặn khi đơn đã đóng (`close_reason`), chặn khi vượt hạn mức nợ; khách trả hàng một phần nhập lại đúng lô + trừ công nợ + đơn rời "Hoàn thành"; chặn trả vượt, trả khi còn nháp, trả dòng của phiếu khác; xóa phiếu đã giao bị chặn. Kiểm bằng cách **tắt tạm 5 chốt chặn** (`deliveryController.js:352/650/670/783`, `deleteGuard.js:36`) → đúng 5 test tương ứng đỏ, bật lại → xanh |
| S1-17 | ✅ Xong | `tests/closing.race.test.js` (5 test). Đóng lệnh + lập phiếu trả NVL **cùng lúc** trên cùng lệnh: cả hai trả hết → đúng 1 bên thành công; mỗi bên trả một nửa → cả hai thành công, tổng nhập lại đúng; bấm Đóng hai lần → chỉ 1 lần đóng, 1 phiếu trả; hai lệnh khác nhau cùng một NVL → không deadlock; trả xong rồi đóng → bên đóng không ghi hao hụt trên số cũ. Race dựng **chắc chắn** (không dựa may rủi) bằng helper mới `tests/helpers/race.js` — test giữ khóa cấp mã `code:inventory_transactions` tới khi cả hai request đang chờ khóa. Helper tách từ `nvl.request.race.test.js` (file đó nay dùng chung, không nhân bản). Kiểm bằng cách **bỏ khóa dòng** ở `closingController.js:406-409` → 3 test đỏ (NVL trả 2 lần, đóng lệnh 2 lần, hao hụt tính trên số cũ); bỏ khóa ở `productionController.js:1197-1198` → 3 test đỏ. Kết luận: **hai API đang khóa cùng thứ tự (outbound_slips → production_orders), không deadlock, không lệch kho** |

**Ghi chú S1-15 — test này ghi HIỆN TRẠNG, không phải hành vi mong muốn.** Hai điểm audit 06 chấm,
đã được khóa lại để khi siết (câu hỏi **Q1**) thì chỗ nào đổi sẽ hiện ra ngay thành test đỏ kèm hướng dẫn:
- **B1** — phạm vi dữ liệu chỉ áp ở **6 chỗ gọi** (`productionController.js:441`, `closingController.js:68/131/256`,
  `inventoryController.js:24`, `reportController.js:883`). Danh sách LSX và danh sách chốt lệnh có lọc đúng,
  nhưng **chi tiết một lệnh thì không** — biết id là xem được lệnh nhà máy khác.
- **B2** — "mở khi thiếu cấu hình": chọn phạm vi FACTORY/WAREHOUSE mà bỏ trống giá trị, hoặc chọn CUSTOM
  (chưa làm), đều trả `1=1` (thấy tất cả) thay vì chặn.

Phần tốt đã khóa: không đăng nhập / không có quyền / scope lạ đều chặn (`1=0`); quyền hành động khác
không mở được `view`; và **dấu nháy trong tên nhà máy bị nhân đôi** nên không chèn được SQL
(`dataScope.js` nối chuỗi nên đây là chỗ cần test — đã thử câu `x' OR '1'='1`).

**Lỗi hạ tầng test đã sửa luôn trong bước này:** mã chứng từ của dữ liệu test dùng đúng tiền tố mà
trigger `gen_code_trg` của CSDL dùng để tính mã kế tiếp (PG, PTT, LSX, DH, KH, SP…). Khi phần ngẫu
nhiên tình cờ toàn chữ số, mã test thành "mã lớn nhất" → phiếu do app tạo sau đó **trùng mã**, lỗi 500,
test đỏ **chập chờn** (gặp 1 lần trong 4 lần chạy). Nay có hàm chung `testCode(prefix)` ở
`tests/helpers/fixtures.js` luôn chèn dấu `-` nên không thể khớp dạng đó nữa.

**Lệch số phát hiện khi viết S1-12 — ĐÃ SỬA (2026-12-03, Q11 chốt: tính cả nợ đầu kỳ):**
ô "Tổng công nợ" của Báo cáo giám đốc trước đây dùng SQL riêng chỉ đọc `delivery_notes` nên thiếu nợ
đầu kỳ, lệch với Dashboard và Báo cáo công nợ. Đã **bỏ hai câu SQL trùng** trong `reportController.js`
(giảm 38 dòng) và lấy hết từ `core/lib/receivables.js` → `receivableTotals()`; bổ sung **tuổi nợ** vào
chính hàm dùng chung nên mọi màn dùng một nguồn. Chi tiết và 2 chỗ phải tự quyết: `docs/audit/00-decisions.md` **D6**.
Kiểm chứng: 6 test mới (đỏ trước / xanh sau), `npm test` 341/341, kiểm ngược 2 chiều đều đỏ lại.

**Lỗi code phát hiện khi viết S1-10 — ĐÃ SỬA (quyết định D5):** tên người thao tác không được ghi.
5 chỗ đọc `req.user.name` (trường không tồn tại) → nay dùng chung `userName()` ở `core/requestContext.js`.

Nhóm 1B hết việc. Nhóm 1C phần lớn **chờ Q1–Q4, Q8**.

---

## Giai đoạn 0 — Kiểm nốt những gì audit chưa kiểm (trước khi sửa)

| ID | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|
| P0-00a | Chủ dự án chạy câu SELECT thống kê bảng trên PRD (`docs/audit/08` §6), lưu kết quả | `docs/audit/08-hieu-nang.md` (phụ lục) | — | Có số dòng / dung lượng PRD trong file | Không cần |
| P0-00b | Chốt Q1–Q10, ghi `docs/audit/00-decisions.md` | `docs/audit/00-decisions.md` | — | Mỗi Q có câu trả lời | Không cần |
| P0-00c | Thử từng role thật trên môi trường test: đối chiếu nút trên web với kết quả backend (200/403) | `docs/audit/06` (phụ lục) | Có DB test có dữ liệu mẫu | Bảng role × màn × kết quả | Không cần |
| P0-00d | Đọc code nhánh `mobile-hr`, xác định backend cho màn chat mobile | `docs/audit/05` (phụ lục) | — | Danh sách API mobile ↔ nhánh có code | Không cần |

---

## Giai đoạn 1 — Làm ngay: lưới an toàn (Safety Net)

Mục tiêu: **khóa hành vi hiện tại bằng test** trước khi động vào bất cứ thứ gì, và chặn các rủi ro P0.

### 1A. Đưa bộ test về trạng thái tin được

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| S1-01 | P0 | Quyết định cách lưu test: sửa `.gitignore` để commit `backend/tests/` | `.gitignore`, `backend/tests/**` | Chủ dự án đồng ý (hiện `.gitignore` cố ý bỏ `*.test.js`) | `git ls-files backend/tests` có đủ file | `git revert` |
| S1-02 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `npm test` chạy `scripts/run-tests.js` với `--test-concurrency=1`) — Thêm script `"test": "node --test --test-concurrency=1 tests/*.test.js"` | `backend/package.json` | — | `npm test` chạy được | `git revert` |
| S1-03 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `scripts/reset-test-db.js` tạo lại DB `mes_test_*` mỗi lần chạy) — DB test sạch mỗi lần chạy: tạo DB `mes_test_*` mới (hoặc drop rồi tạo lại) trong `prepareTestDb` | `backend/tests/helpers/db.js` | S1-02 | 2 lần chạy liên tiếp cho cùng kết quả; hết lỗi trùng mã (`nvl.flag`, `rolls.codes`) | `git revert` |
| S1-04 | P0 | Tách test HR khỏi `main`: chuyển sang nhánh `mobile-hr` hoặc đánh dấu `skip` có lý do | `backend/tests/hr.*`, `employees.pin-hidden.test.js` | Chờ Q5 | `main` không còn lỗi do thiếu module HR | `git revert` |
| S1-05 | P1 | ✅ **Xong** (đối chiếu 2026-12-08: cả bộ 411/411 xanh — không còn test lạc hậu) — Cập nhật 7 test lạc hậu cho khớp code hiện tại (câu báo lỗi NVL, tên công ty) | `nvl.gate.run.api.test.js`, `nvl.gate.output.api.test.js`, `nvl.review1.api.test.js`, `deliveries.notes.schema.test.js` | Chủ dự án xác nhận câu báo lỗi mới là đúng | `npm test` = **0 lỗi** trên `main` | `git revert` |
| S1-06 | P2 | ✅ **Xong** (đối chiếu 2026-12-08: đã xóa `test-sql.js`, `test-sql2.js` (không trong git, không ai gọi)) — Chuyển hoặc xóa script test lẻ `backend/test_*.js` | `backend/test_*.js` | S1-02 | Không còn script test ở gốc `backend/` | `git revert` |

### 1B. Test khóa chặt các luồng nhạy cảm

Chỉ viết test, **không đổi code**. Nếu test lộ ra bug thì ghi lại thành task riêng, không sửa ngay trong task test.

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| S1-10 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `closing.api.test.js`) — Test chốt lệnh: đóng (3 lý do), hủy đóng, chặn ngoài khung ngày, chặn khi còn dòng đang chạy, hao hụt vượt ngưỡng cần `approve_material_loss`, 403 khi thiếu `close_period` cho cả 10 API | `backend/tests/closing.*.test.js` (mới) | S1-03 | Mỗi nhánh trong `closingController.js` có ít nhất 1 test; pass | Xóa file test |
| S1-11 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `closing.status.test.js`) — Test `recomputeOrder` tôn trọng `close_reason` (lệnh/đơn đóng tay không bị tự đổi trạng thái) | `backend/tests/closing.status.test.js` | S1-03 | Pass | Xóa file |
| S1-12 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `receivables.totals.api.test.js`) — Test tiền: phân bổ FIFO, nợ đầu kỳ, trả trước tự trừ khi giao, hủy/đổi ngày phiếu thu → phân bổ lại, `receivableTotals` khớp Dashboard và Báo cáo giám đốc | `backend/tests/receivables.*.test.js` | S1-03 | Pass; có ít nhất 1 test đối chiếu 3 màn cùng một số | Xóa file |
| S1-13 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `money.visibility.test.js`) — Test ẩn tiền: user không `view_amounts` gọi đơn hàng, phiếu giao, dashboard, báo cáo giám đốc, công nợ → không có trường tiền | `backend/tests/money.visibility.test.js` | S1-03 | Pass | Xóa file |
| S1-14 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `authz.routes.test.js`) — Test phân quyền toàn bộ route ghi: duyệt danh sách route, user không quyền → 403 | `backend/tests/authz.routes.test.js` | S1-03 | Mọi route ghi trong `docs/audit/06` §2.1 được phủ | Xóa file |
| S1-15 | P0 | ✅ **Xong** (đối chiếu 2026-12-08: `datascope.test.js` (đã đổi theo S1-20/S1-21)) — Test phạm vi dữ liệu **ghi nhận hiện trạng**: user phạm vi "Nhà máy thổi" gọi chi tiết LSX của nhà máy cắt. Test ghi rõ hành vi hiện tại (đang xem được) | `backend/tests/datascope.test.js` | S1-03 | Test chạy, có chú thích "đổi khi làm S1-20" | Xóa file |
| S1-16 | P1 | ✅ **Xong** (đối chiếu 2026-12-08: `deliveries.flow.test.js`) — Test giao hàng: giao → trừ kho → trạng thái đơn; trả hàng → nhập lại kho, trừ công nợ; đơn đã đóng thì chặn giao | `backend/tests/deliveries.flow.test.js` | S1-03 | Pass | Xóa file |
| S1-17 | P1 | ✅ **Xong** (đối chiếu 2026-12-08: `closing.race.test.js` (sửa lại theo D14, chạy riêng 20 lượt 0 đỏ)) — Test chạy đồng thời cho đóng lệnh và tạo phiếu trả NVL cùng lúc (theo mẫu `nvl.request.race.test.js`) | `backend/tests/closing.race.test.js` | S1-10 | Không deadlock, không lệch kho | Xóa file |

### 1C. Xử lý rủi ro P0 (sau khi đã có test ở 1B)

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| S1-20 | P0 | Phạm vi dữ liệu mặc định chặn: CUSTOM / giá trị rỗng → `1=0`; trả `{sql, params}` thay vì ghép chuỗi | `backend/src/core/dataScope.js`, 4 nơi gọi | **Xong phần an toàn SQL** 2026-12-05 — Q1 chốt: CHƯA CẤU HÌNH thì CHO QUA, nên phần "siết mặc định thành chặn" BỎ (xem D10); S1-15 | S1-15 đổi sang kỳ vọng mới và pass; không còn `escapeSql` | `git revert` |
| S1-21 | P0 | Áp phạm vi dữ liệu cho các đường đọc còn thiếu: chi tiết LSX, phân công, Gantt, thực thi, `task-by-code`, báo cáo KPI/máy/nhân viên, phế, lịch sử kho | `core/lib/scopeGuard.js` (mới), `productionController.js`, `scrapController.js` | **Xong** 2026-12-05 — xem D12. Các đường phế theo ngày+nhân viên KHÔNG áp được (không có cột nhà máy, thiết kế §9) | 13 test `datascope.test.js`; kiểm ngược 7 đỏ | `git revert` |
| S1-22 | P0 | Nhật ký đóng/hủy đóng LSX (bảng chỉ-ghi-thêm); bản ghi duyệt được **chụp vào nhật ký** trước khi xóa | `production_closing_logs`, `closingController.js`, `monthClose.js`, `closing.jsx` | **Xong** 2026-12-04 — Q3 chốt (xem D8) | 7 test `closing.log.api.test.js`; đóng→hủy→đóng lại = 3 dòng; kiểm ngược 6 đỏ | `git revert` + `DROP TABLE production_closing_logs` |
| S1-23 | P0 | ✅ **Xong** — gom `PUT /production-orders/:id` và xóa LSX vào transaction + `FOR UPDATE`, kiểm trạng thái sau khi khóa | `productionController.js` (`update`, `remove`), `core/lib/deleteGuard.js` (thêm tham số `conn`) | — | `tests/production.race.test.js` (4 test) đỏ trước / xanh sau; bỏ khóa → đỏ lại | `git revert` |
| S1-24 | P0 | Quyết định chặn tạm ở công đoạn Cắt: chặn, hoặc cho phép + ghi ngoại lệ | `productionController.js`, `production_cut_exceptions`, `reportController.js`, `DirectorReport.jsx` | **Xong** 2026-12-04 — Q4 chốt: **cho phép, ghi ngoại lệ** (xem D7) | 7 test `cut.shortage.api.test.js`; kiểm ngược 5 đỏ | `git revert` + `DROP TABLE production_cut_exceptions` |
| S1-25 | P0 | Quyền báo cáo KPI, máy, nhân viên (`requireAnyPerm`) | `backend/src/modules/production/report.route.js` | **Xong** 2026-12-05 — Q8 chốt (xem D11) | 12 test `report.perm.api.test.js`; kiểm ngược 3 đỏ. Còn: chủ dự án cấp `reports.view` / `rep_employee.view` cho vai trò quản lý trên PRD | `git revert` |
| S1-26 | P1 | ✅ **Xong phần code** — bắt đổi mật khẩu lần đầu cho admin khởi tạo: cột `must_change_password`, `POST /auth/change-password`, chốt chặn 403 `PASSWORD_CHANGE_REQUIRED` ở `requireAuth`, màn đổi mật khẩu bắt buộc trên web. Mật khẩu mới ≥ 8 ký tự + có chữ và số. ⏳ **Còn: chủ dự án tự đổi mật khẩu admin trên PRD** | migration mục 43, `authController.js`, `auth.route.js`, `core/requireAuth.js`, `src/ChangePasswordRequired.jsx`, `MesApp.jsx`, `src/mesApi.js` | — | `tests/auth.changePassword.test.js` (10 test) đỏ trước / xanh sau; tắt chốt chặn → đỏ lại; thử tay end-to-end trên DB test mới: `admin/admin123` vào được nhưng mọi API 403 tới khi đổi | Migration đảo (`DROP COLUMN must_change_password`); `git revert` |

---

## Giai đoạn 2 — Gần: dọn nợ, hiệu năng, giao diện, bắt đầu tách Custom

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| P2-01 | P1 | ✅ **Xong** 2026-12-08 (D15) — Bỏ 15 index trùng (giữ 1 mỗi nhóm) | migration mới | P0-00a | `pg_index` không còn nhóm trùng; test pass | Migration đảo (tạo lại index) |
| P2-02 | P1 | ✅ **Xong** 2026-12-08 — ~~Index `production_tasks(task_code)`~~ **bỏ, không làm barcode (D16)**; `inventory_transactions(created_at)` làm cùng P2-03 (D17) | migration mới | P0-00a | `EXPLAIN` dùng index trên dữ liệu đủ lớn | Migration đảo |
| P2-03 | P1 | ✅ **Xong** 2026-12-08 (D17) — Lọc ngày lịch sử kho dạng khoảng, không ép kiểu cột | `inventoryController.js:302-303` | S1-03 | Test kết quả giống trước (múi giờ VN) | `git revert` |
| P2-04 | P1 | ⏸ **Tạm hoãn** 2026-12-08 (D26 — chờ số liệu PRD; mặc định 200 sẽ làm lọc/tìm ở web và 3 chỗ cần toàn bộ dữ liệu sai âm thầm) — Phân trang server cho đơn hàng, phiếu giao, phiếu thu, tồn kho, tái chế (mặc định 200) + web đọc trang | 5 controller + màn web tương ứng | Test danh sách | Có `limit/offset/has_more`; web vẫn lọc/tìm đúng | `git revert` |
| P2-05 | P1 | ✅ **Xong** 2026-12-08 (D18) — Test luật phụ thuộc (`modules/` không `require` `extensions/`…); 5 vi phạm hiện có ghi thành nợ đã biết, nặng nhất là `core/requireAuth.js` → `modules/auth` | `backend/tests/architecture.test.js` | — | Pass trên code hiện tại | Xóa file |
| P2-06 | P1 | Một nguồn thông số: xóa `buildSpecKey` ở `src/specs.js`; web lấy định nghĩa thông số từ API | `src/specs.js`, API mới | — | grep không còn `SPEC_NAMES` gõ cứng ở web | `git revert` |
| P2-07 | P1 | ✅ **Xong** 2026-12-08 (D19) — Tách `productionController.js` thành `orderService` / `taskService` / `materialService` / `stockPostingService`, **giữ nguyên hành vi** | `backend/src/modules/production/*` | Giai đoạn 1 xong (bộ test 0 lỗi) | Mỗi file ≤ 350 dòng; toàn bộ test pass, không sửa test | `git revert` |
| P2-08 | P1 | ✅ **Xong** 2026-12-08 (D20) — Đưa `postTaskStock` (Thổi/Cắt) ra hook `production.stepCompleted`, đặt hành vi hiện tại vào `extensions/film-bag/` | `productionController.js:210-320`, `extensions/film-bag/` (mới) | P2-07 | Test kho Thổi/Cắt pass; lõi không còn chuỗi 'Thổi'/'Cắt' trong luồng ghi kho | `git revert` |
| P2-09 | P1 | ✅ **Xong** 2026-12-08 (D21) — Chuyển `recycling` thành `extensions/plastic-recycling/` | `backend/src/modules/recycling/`, `src/modules/production/RecyclingModule.jsx` | P2-05 | Bật/tắt bằng cấu hình; tắt thì route trả 404, menu ẩn | `git revert` |
| P2-10 | P1 | ✅ **Xong** 2026-12-08 (D25) — Thông tin công ty, VAT, CORS: bỏ giá trị riêng khách khỏi code, lấy từ `app_settings` / biến môi trường | `core/lib/settings.js`, `backend/app.js:26` | — | grep không còn tên công ty trong `backend/src` | `git revert` |
| P2-11 | P2 | `ConfirmDialog` dùng chung, thay 46 chỗ `window.confirm`/`alert` (ưu tiên xóa, hủy, đảo phiếu) | `src/components.jsx`, các màn | — | grep `window.confirm\|alert(` = 0 | `git revert` |
| P2-12 | P2 | Chia bundle bằng `React.lazy`; nạp `xlsx` khi cần | `MesApp.jsx`, `src/modules/**` | — | File JS đầu < 600 KB | `git revert` |
| P2-13 | P2 | Tách `MesApp.jsx` (màn Sản phẩm ra file riêng, chuyển vào `src/`) và `Production.jsx` | `MesApp.jsx`, `src/main.jsx`, `src/modules/production/Production.jsx` | P2-12 | Mỗi file ≤ 350 dòng; build OK; kiểm tay các màn | `git revert` |
| P2-14 | P2 | Modal tự viết ở 15 file chuyển sang `Modal`/`useDialog` | các màn ở `docs/audit/09` G2 | P2-11 | Esc đóng được, cảnh báo khi có thay đổi chưa lưu | `git revert` |
| P2-15 | P2 | ✅ **Xong** 2026-12-08 (D24) — Cache quyền theo `role_id` trong `requireAuth`, xóa cache khi lưu quyền | `core/requireAuth.js`, `roleController.js` | S1-14 | Test quyền pass; đổi quyền có hiệu lực ngay | `git revert` |
| P2-16 | P2 | ✅ **Xong** 2026-12-08 (D22) — Ẩn số điện thoại nhân viên khi không có `md_employees:view` | `masterData.route.js` | S1-14 | Test pass | `git revert` |
| P2-17 | P2 | ✅ **Xong** 2026-12-08 (D23) — Whitelist loại tệp đính kèm, tải về dạng attachment | `productController.js:309-331` | — | Gửi `text/html` → 400 | `git revert` |

---

## Giai đoạn 3 — Trung hạn: chuẩn hóa để nhiều khách dùng được

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| P3-01 | P1 | Công cụ migration có đánh số + bảng `schema_migrations`; tách `schema_consolidated.sql` thành baseline | `backend/migrations/`, `scripts/migrate.js` | Sao lưu DB | DB mới dựng từ đầu = DB hiện tại (so `pg_dump --schema-only`) | Giữ `migrate.js` cũ song song tới khi xong |
| P3-02 | P1 | Bảng `routing_steps` + hành vi kho theo bước; sinh công đoạn từ routing | migration, `planningController.js`, `production/` | P2-08 | Seed routing Thổi→Cắt cho khách hiện tại cho kết quả như cũ | Migration đảo |
| P3-03 | P1 | Bảng `factories`, dùng `shifts` cho ca; bỏ CHECK chuỗi | migration, `dataScope`, web | P3-02 | Dữ liệu cũ chuyển đúng; test pass | Migration đảo (giữ cột cũ tới khi xác nhận) |
| P3-04 | P1 | `spec_definitions`; bỏ cột `attr_*` sau khi đối soát | migration, `core/lib/specs.js`, web | P2-06 | Job đối soát `spec_key` = 0 lệch trước khi drop cột | Không drop cột trong cùng đợt |
| P3-05 | P1 | Bảng `audit_log` chung, ghi tại `requestContext` cho tiền, trạng thái, quyền | migration, `core/requestContext.js` | S1-22 | Mỗi thao tác nhạy cảm có 1 dòng log | Migration đảo |
| P3-06 | P2 | Mã trạng thái tiếng Anh + bảng nhãn; web/mobile hiển thị theo nhãn | migration, toàn bộ nơi so chuỗi trạng thái | P3-01 | Không còn so sánh chuỗi tiếng Việt trong code | Rất rộng: làm theo từng bảng, mỗi bảng một task con |
| P3-07 | P2 | Tệp đính kèm sang object storage | `productController.js`, migration | P2-17 | DB không còn cột base64 | Giữ cột cũ tới khi chuyển xong |
| P3-08 | P2 | Job đối soát tồn: stock ↔ rolls ↔ transactions; công nợ: `paid_amount` ↔ `delivery_payments` | `backend/scripts/` hoặc job định kỳ | P3-01 | Báo cáo lệch = 0 trên DB test | Tắt job |
| P3-09 | P2 | CI: chạy `npm test` + build web trên Postgres service khi tạo PR | `.github/workflows/` | S1-05 | PR hiện kết quả test | Xóa workflow |
| P3-10 | P1 | Gộp hoặc tách hẳn module HR (nhánh `mobile-hr`) | `backend/src/modules/hr/`, test HR | **Chờ Q5** | Mobile build từ `main` không có API 404 | `git revert` merge |

---

## Giai đoạn 4 — Dài hạn: đóng gói thương mại

| ID | Mức | Task | File bị tác động | Tiên quyết | Nghiệm thu | Rollback |
|---|---|---|---|---|---|---|
| P4-01 | P1 | Mô hình triển khai theo Q10 (mặc định: mỗi khách một DB) + script cài khách mới (DB, seed cấu hình, admin) | `ops/install/` (mới) | **Chờ Q10**; P3 xong | Dựng khách mới trên máy test dưới 1 giờ, không sửa code | Xóa môi trường test |
| P4-02 | P1 | Bộ seed trung tính (không dữ liệu khách hiện tại) + seed riêng `film-bag` | `backend/seeds/` | P3-02 → P3-04 | Khách mới không thấy Thổi/Cắt nếu không bật extension | Xóa seed |
| P4-03 | P1 | Cổng tích hợp ERP: API xuất đơn, giao hàng, tồn; nhận khách, SP, công nợ | `modules/integration/` (mới) | **Chờ Q7** | Tài liệu API + test hợp đồng | Tắt module |
| P4-04 | P1 | Module QC tối thiểu (kiểm công đoạn, ghi lỗi, giữ hàng) | `modules/quality/` (mới), web | **Chờ Q6**; spec riêng | Theo spec QC | Tắt module |
| P4-05 | P1 | Module OEE (thời gian chạy/dừng, lý do dừng, tốc độ, chất lượng) | `modules/oee/` (mới) | **Chờ Q6**; P4-04 | Theo spec OEE | Tắt module |
| P4-06 | P2 | Dọn repo: `Backup_supabase.zip`, file Excel đơn hàng, `fix_planning.cjs`, `schema_dump.cjs`, dependency thừa (`@supabase/*`, `pdf-parse`), nâng `xlsx` web | gốc repo, `package.json` | Chủ dự án xác nhận không cần | Repo không còn dữ liệu khách | `git revert` (dữ liệu khách đã xóa khỏi git thì phải xử lý lịch sử riêng) |
| P4-07 | P2 | Đa ngôn ngữ cho nhãn (dựa trên P3-06) | web, mobile | P3-06 | Đổi ngôn ngữ không sửa code | `git revert` |
| P4-08 | P2 | Tài liệu triển khai + vận hành cho khách | `docs/ops/` | P4-01 | Người ngoài làm theo được | Không cần |

---

## Thứ tự gợi ý cho 10 phiên đầu

1. P0-00b (chốt Q1–Q10).
2. S1-01 → S1-03.
3. S1-04, S1-05 (bộ test về 0 lỗi).
4. S1-10, S1-11 (chốt lệnh).
5. S1-12, S1-13 (tiền).
6. S1-14, S1-15 (phân quyền).
7. S1-20, S1-21.
8. S1-22, S1-23.
9. P2-01 → P2-03.
10. P2-07.

---

## Lỗi test chập chờn — ĐÃ BIẾT TIẾN TRÌNH CHẾT THẾ NÀO; đã gài bẫy tự chụp (2026-12-03)

Khoảng **1/11 lượt** chạy `npm test`, **một file bất kỳ** bị đánh dấu đỏ với đúng hai chữ
`'test failed'`, **không kèm thông báo gì**, trong khi **không test nào trong file đó thất bại** —
chúng chưa kịp chạy. Chạy lại file đó riêng thì luôn xanh.

### Đã đo được (2026-12-03)

| Câu hỏi | Trả lời |
|---|---|
| Tiến trình thoát mã mấy? | **3221226505 = `0xC0000409`** — mã Windows cho **chính Node tự abort ở tầng native** |
| Bị giết từ ngoài không? | **Không.** Bẫy mọi tín hiệu (SIGTERM/SIGINT/SIGBREAK/SIGHUP) — không nhận tín hiệu nào |
| Chết ở bước nào? | Đang **nạp module** (bước cuối ghi được: `materialGate`), mốc **~261ms**, trước khi chạy test nào |
| Vì sao không in gì? | Chết cứng: **không bẫy JS nào kịp chạy**, kể cả `process.on('exit')`. Không có lỗi JS nào được ném |

**Vì sao trước đây "không thấy gì":** bẫy cũ in ra `console.error`. Tiến trình con của node:test ghi
stderr qua ống dẫn, mà **ống này mất chữ khi tiến trình chết ngay sau khi ghi**. Bẫy phải ghi
`appendFileSync` thẳng ra file mới thấy được.

**Lưu ý khi đọc log kiểu này:** Windows **tái dùng PID**, nên hai tiến trình khác nhau có thể ghi
chung một file log đặt tên theo pid. Đã suýt kết luận sai vì chuyện này — phải tách theo dòng
`BẮT ĐẦU` trước khi quy kết.

### Đã loại trừ

| Nghi can | Cách loại trừ |
|---|---|
| Cạn kết nối CSDL | Đo thật trong lúc chạy: đỉnh **18/100** kết nối |
| `migrate.js` lỗi | Đã in output của migrate khi lỗi — không nổ lần nào |
| Lỗi lúc nạp module (vd tên DB test sai) | Dựng file giả gây lỗi nạp → node **in đầy đủ stack**, chữ ký khác hẳn |
| Lỗi JS chưa bắt | Bẫy `uncaughtException`/`unhandledRejection` ghi ra file — không nổ |
| Code tự gọi `process.exit` | `grep` toàn bộ `src/`, `app.js`, `tests/` — **không có chỗ nào gọi** |
| Chết cứng kiểu segfault | Windows Event Log không có sự kiện crash nào của node |
| Thư viện mã máy (segfault) | `node_modules` không có file `.node` nào — toàn JS |
| Compile cache của Node | Không bật ở đâu (`.env`, `package.json`, `.npmrc`) |
| Mất mạng | Bộ test chỉ nói chuyện với PostgreSQL trên chính máy này và `127.0.0.1` |

### Còn lại

Chưa biết **vì sao** Node abort. Cần stack gốc tầng native của đúng lần xảy ra. Đã chạy **16 lượt**
ở môi trường sạch (có bật báo cáo chẩn đoán) nhưng **không tái hiện** — tần suất quá thấp để ngồi chờ.

### Đã gài bẫy TỰ CHỤP, không cần ai ngồi dò (`scripts/run-tests.js`)

Lần xảy ra tiếp theo sẽ tự được ghi lại vào `backend/.test-reports/` và `npm test` in ra một khung
chữ to báo "ĐÃ CHỤP ĐƯỢC". Hai lưới độc lập:

1. **`--report-on-fatalerror` của Node** → file `report.*.json` có **stack gốc tầng native + lý do
   abort**. Phải truyền qua `NODE_OPTIONS`, **không phải dòng lệnh**: node:test chạy mỗi file test
   trong một tiến trình con và cờ dòng lệnh **không lan xuống đó** (đã thử: không ghi được gì).
   Lưới này phụ thuộc việc Node kịp chạy trình xử lý lỗi của nó.
2. **Reporter phụ `scripts/test-crash-reporter.mjs`** → `crash.log` ghi **file nào + mã thoát**.
   Chạy ở tiến trình **cha** nên **luôn** ghi được, kể cả khi tiến trình con chết không kịp dọn gì.

Đã kiểm chứng cả hai bằng lỗi fatal thật (hết bộ nhớ): `crash.log` ghi đúng file + mã thoát,
`report.*.json` ghi đúng lý do (`Allocation failed - JavaScript heap out of memory`) + native stack.
Chạy bình thường thì không in gì thêm và **không để lại thư mục rác** (đã thử 2 lượt, 337/337).

**Việc cần làm khi thấy khung chữ đó:** gửi `backend/.test-reports/` cho người sửa. Lúc đó sẽ có
đủ dữ kiện để kết luận, thay vì phải ngồi dò hàng chục lượt như hai ngày nay.

**Vì sao vẫn nên truy nốt:** không ảnh hưởng dữ liệu, nhưng làm bộ test mất tin cậy. Quen bỏ qua
màu đỏ thì hôm nào có lỗi thật sẽ lọt — mà cả giai đoạn 1 vừa rồi chính là dựng lưới an toàn bằng test.
