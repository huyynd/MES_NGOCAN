# Lịch sản xuất theo máy — Gantt (chủ dự án yêu cầu 2026-12-29)

Tab "Lịch sản xuất" trong màn Kế hoạch sản xuất. Ngang là ngày (tuần / tháng), dọc là máy: nhìn vào biết máy bận từ ngày nào đến ngày nào.

1. Đội nào chỉ thấy máy và việc của đội đó, lọc ở máy chủ. Admin / người không gắn đội: thấy hết.
2. Xem: quyền xem Kế hoạch. Xếp lịch: tổ trưởng (việc của đội mình), admin, người không gắn đội có quyền sửa sản xuất. Công nhân chỉ xem.
3. Khay "Cần xếp": việc chưa xong thuộc một trong ba nhóm — `late` (chưa làm mà đã quá ngày), `missing` (chưa có ngày hoặc máy),
   `running_late` (đang làm nhưng quá ngày xong dự kiến).
4. Xếp lịch = máy + từ ngày + đến ngày. Không bắt buộc chọn người làm. Ca chỉ hiện trên việc, không chia ô theo ca.
   - Trùng máy + ngày với việc khác: báo nhưng vẫn lưu (một máy chạy được nhiều lệnh).
   - Chặn: máy của công đoạn khác, máy Bảo trì, ngày bắt đầu đã qua, việc đã xong / lệnh đã đóng.
   - Việc đang làm / tạm dừng: máy và ngày bắt đầu bị khóa (chỉ điền được khi đang trống), đổi được ngày xong.

API: `GET /api/planning/schedule?from&to` (tối đa 62 ngày) · `PUT /api/planning/schedule/:taskId` `{ machine_id, start, end }`.

Chọn máy ngay ở màn chi tiết việc (mobile): `GET /api/planning/schedule/:taskId/machines` (máy của công đoạn, số đã làm / còn lại) và
`PUT` không kèm `start`, `end` = chỉ đổi máy, giữ nguyên ngày và trạng thái lệnh.
Đổi máy khi đang làm: xem mục 5 của phan-quyen-cong-doan.md.
Riêng phần đổi máy khi đang làm có thêm cột lưu vết (migration mục 53); phần còn lại không đổi cấu trúc CSDL. Gỡ: quay lại code cũ.

## Bản mobile (chủ dự án yêu cầu 2026-12-29)

Tab "Lịch SX" trong app, dùng chung API ở trên nên lọc theo đội và quyền giống hệt web. Hiện với tổ trưởng và giám đốc.
Khác web: không kéo thả; bấm vào việc → chọn máy → chọn từ ngày, đến ngày. Cột tên máy đứng yên, phần ngày vuốt ngang.
