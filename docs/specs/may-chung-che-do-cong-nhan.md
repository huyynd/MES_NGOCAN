# Máy chung của tổ — chế độ công nhân: bấm tên + PIN (chủ dự án duyệt 2026-12-29)

## Vì sao
Công nhân không có tài khoản riêng. Máy tính bảng đang mở bằng tài khoản tổ trưởng nên ai cầm máy cũng đổi được người làm / máy.

## Quy tắc
1. Tổ trưởng bật "Chế độ công nhân": phiên tổ trưởng trên máy bị đóng, thay bằng **phiên máy** chỉ xem được tên trong tổ, chấm công và kiểm PIN.
2. Công nhân bấm tên → PIN chấm công 6 số → **phiên công nhân**: chỉ thấy, chỉ ghi việc đang giao cho chính mình.
   Được: bắt đầu, tạm dừng, ghi cuộn. Người làm, máy, ngày: chỉ xem.
   Thấy tên khách, mã đơn hàng, hạn giao, thông số, loại nguyên liệu và lưu ý để biết làm cho đơn nào. **Không** thấy số điện thoại khách và giá:
   máy chủ bỏ câu nói về giá khỏi ghi chú (`production/workNote.js`), app chỉ dùng `work_note`, không dùng ghi chú gốc (chốt 2026-12-30).
3. Sai PIN: dùng chung bộ đếm và cách khóa với chấm công. Chưa có PIN thì không vào được (admin đặt trên web).
4. Chỉ tổ trưởng (hoặc admin, người có quyền sửa sản xuất không gắn đội) bấm Hoàn thành / Kết thúc việc — áp cho cả tài khoản công nhân riêng.
   Lưu ý: mỗi cuộn vẫn nhập kho ngay khi ghi (đã chốt 2026-11-23); "Hoàn thành" ở đây là đóng dòng việc.
5. Để yên 3 phút hoặc bấm "Xong" → về danh sách tên. Thoát chế độ công nhân: đăng nhập bằng tài khoản + mật khẩu.
   Tổ trưởng phải tự gõ mật khẩu mỗi lần: ô mật khẩu không nhớ, không cho trình duyệt / máy điền sẵn (chốt 2026-12-29).
6. Ghi vết: sổ kho ghi tên công nhân đã nhập PIN; dòng cuộn mang tên người được giao; bật chế độ, vào bằng PIN, đổi trạng thái ghi `hr_audit_logs`.

## Kỹ thuật
- Không đổi CSDL. Mã phiên có `scope` (`station` / `worker`); `decodeToken` từ chối mọi mã có scope → API thường không nhận hai loại phiên này.
- Phiên máy 30 ngày, phiên công nhân 2 giờ. Hết hiệu lực ngay khi: tổ trưởng thoát chế độ, đổi mật khẩu, bị khóa, thôi quản lý tổ;
  công nhân nghỉ hoặc chuyển tổ (kiểm ở mọi yêu cầu).
- API (`backend/src/modules/production/station*.js`): `POST /station/open` (tổ trưởng), `POST /station/close`, `POST /station/identify`,
  `/station/hr/team/*` (chấm công), `GET /station/tasks`, `PUT /station/tasks/:id/status`, `GET|POST /station/tasks/:id/rolls`.

## Gỡ
Quay lại code cũ là đủ.
