# Phân quyền theo công đoạn + giao lại việc (chủ dự án duyệt 2026-12-29)

## Quy tắc
1. Mỗi tổ có một công đoạn (`org_units.stage`: Thổi / Cắt / trống). Tổ trưởng và người thuộc tổ chỉ thấy, chỉ ghi
   việc của công đoạn đó. Admin và tài khoản không gắn tổ nào có công đoạn: không bị giới hạn.
2. Kiểm ở máy chủ (danh sách việc, Gantt, tra mã, đổi trạng thái, ghi cuộn, hoàn thành, lưu phân công) → sai công đoạn: 403.
   - **Quyền xem việc** (chủ dự án chốt 2026-12-29): có quyền xem Thực thi và gắn đội thì thấy việc của đội mình, không cần quyền xem Lệnh sản xuất.
     Áp cho 5 đường: danh sách Thực thi, việc của một lệnh, tra mã việc, hai danh sách việc ở màn ghi phế. Không mở chi tiết lệnh, danh sách lệnh, Gantt, NVL.
     Chưa gắn đội thì vẫn cần quyền xem Lệnh sản xuất. Ngoài phạm vi → như không tồn tại (404 / danh sách trống).
     Một định nghĩa: `taskScopeCond` / `denyTasksOutOfScope` trong `core/lib/scopeGuard.js`.
3. Không giao việc công đoạn này cho người của tổ công đoạn khác → 400. Người chưa xếp tổ có công đoạn: chưa chặn.
   Dòng cũ đang giao chéo mà không đổi người thì vẫn lưu được lệnh.
4. Chuyển người sang tổ khác công đoạn (hoặc bỏ khỏi tổ): phải hết việc. "Còn việc" = mọi dòng chưa Hoàn thành / Đã hủy
   (kể cả "Chờ") của lệnh chưa Hoàn thành / Đã hủy. Chuyển giữa hai tổ cùng công đoạn: không chặn.
5. Giao lại việc: tổ trưởng của công đoạn (chỉ giao cho người trong tổ mình), admin, hoặc người có quyền sửa sản xuất mà không gắn đội nào.
   Công nhân trong đội không được (chủ dự án chốt 2026-12-29), áp cho mọi cửa: giao lại, đổi máy, xếp / dời lịch, bảng phân công của lệnh
   (chỉ ghi được sản lượng, phế, trạng thái, ghi chú). Một định nghĩa: `canAssign` / `requireAssign` trong `stageScope.js`.
   - Người cũ giữ phần đã làm. SL ghi trên dòng việc → dòng đó Hoàn thành + nhập kho; cuộn đã ghi trên mobile giữ nguyên.
   - Người mới nhận phần còn lại (SL kế hoạch − đã làm). Chưa làm gì → chỉ đổi người.
   - Đã làm đủ → không giao lại, bấm kết thúc việc.
   - **Đổi máy khi đang làm** (chủ dự án duyệt 2026-12-29) theo đúng cách trên: máy cũ giữ phần đã làm, máy mới nhận phần còn lại,
     người làm không đổi. Chỉ tổ trưởng / người có quyền sửa sản xuất. API: `POST /api/production/tasks/:taskId/change-machine`.
6. Lưu vết: `production_task_transfers` (giao lại việc, đổi máy), `hr_audit_logs` (đổi tổ, đổi công đoạn của tổ).

7. Màn xem lệnh trên web — Lệnh theo trạng thái, Kế hoạch sản xuất, Báo cáo KPI, Hiệu suất nhân viên (duyệt 2026-12-29), lọc ở máy chủ:
   - Chỉ hiện lệnh có việc của đội, và lệnh chưa chia công đoạn nào. Máy, ngày, ca, tiến độ, sản lượng, phế: chỉ phần của đội.
     Trạng thái lệnh vẫn là trạng thái chung của cả lệnh.
   - Kéo lịch: tổ trưởng chỉ dời ngày việc của đội mình; lệnh không có việc của đội → 403.
   - Đơn hàng cần SX: đội Cắt không thấy hàng chỉ là Bán thành phẩm (cuộn).
   - Hiệu suất nhân viên: người của đội và ai từng làm công đoạn đó (chỉ phần làm ở công đoạn đó). Công nhân tự xem mình: đủ mọi công đoạn.
   - Tồn kho trong Báo cáo KPI: của cả nhà máy, không lọc.
   Định nghĩa dùng chung: `backend/src/modules/production/stageView.js`.

## API
- `GET  /api/production/tasks/:taskId/reassign` → `{ task, done, remaining, employees }`
- `POST /api/production/tasks/:taskId/reassign` `{ employee_id }`
- `GET  /api/production/execution`: thêm `needs_worker` (chưa giao, hoặc người đang giao không thuộc tổ công đoạn này).
- `PUT  /api/hr/org-units/:id`: nhận thêm `stage`.

## Gỡ
Quay lại code cũ là đủ (cột / bảng mới không ảnh hưởng code cũ). Câu gỡ hẳn ghi ở migration mục 52.
