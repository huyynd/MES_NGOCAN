# Khóa sửa lệnh sản xuất (kiểu SAP) — chủ dự án chốt 2026-12-29

**Vấn đề:** hai người cùng mở một lệnh (web–web, web–app), người lưu sau đè người lưu trước mà không ai được báo.

## Quy tắc
1. Mỗi lệnh chỉ **một người ở chế độ Sửa**. Người khác chỉ xem, thấy "Lan đang sửa lệnh này từ 10:15". Kể cả cùng tài khoản mở cửa sổ thứ hai.
2. **Máy chủ kiểm khóa khi lưu.** Lưu lệnh, bảng phân công, danh sách NVL phải đang giữ khóa. Vào Sửa thì tải lại dữ liệu mới nhất.
3. Người khác đang giữ khóa thì các thao tác lẻ cũng bị chặn (web + app): đổi người, đổi máy, xếp / dời lịch, đổi trạng thái, Hoàn thành, hủy hoàn thành, kết thúc việc / lệnh, yêu cầu / trả NVL, xóa lệnh.
4. **Ghi cuộn vẫn cho phép.** Cuộn ghi trong lúc web đang sửa được giữ khi web lưu.
5. **Tự nhả:** không thao tác 10 phút (cài đặt `edit_lock_idle_min`); đóng trình duyệt / mất mạng thì sau khoảng 2 phút. Lưu, Hủy, rời màn thì nhả ngay.
6. Hết quyền sửa: phần chưa lưu còn trên màn, bấm "Sửa tiếp" để giữ khóa lại. Nếu lệnh đã bị đổi trong lúc đó thì phải tải dữ liệu mới, không cho lưu bản cũ.
7. **Admin mở khóa** được, có ghi lại (`edit_unlock_log`).

## Thiết kế
- Từ 2026-12-29 dùng cơ chế chung cho mọi màn, xem `khoa-sua-dung-chung.md`. Bảng `edit_locks` (1 dòng / bản ghi): mã khóa (token), người giữ, `seen_at` (tín hiệu mỗi 30 giây), `active_at` (thao tác cuối).
- `POST | PUT | DELETE | GET /production-orders/:id/edit-lock`, `POST …/edit-lock/force-release` (Admin). Client gửi mã khóa ở header `X-Edit-Lock`.
- `orderLock.js`: `assertHeld` (cửa lưu), `assertFree` (thao tác lẻ) — gọi sau `FOR UPDATE` lệnh; thứ tự khóa: phiếu → lệnh → khóa sửa.
- App ghi sản lượng gộp (tài khoản công nhân riêng) phải giữ khóa trong lúc ghi, nên bị chặn khi web đang sửa.

## Không nằm trong khóa
NVL thực dùng (theo dõi tiêu hao) và Kho xác nhận phiếu xuất không bị khóa.

## Quay lại bản trước
Bỏ commit; hai bảng mới để lại không ảnh hưởng. Gỡ hẳn: `DROP TABLE edit_locks, edit_unlock_log`.
