# Chống ghi đè cho mọi màn — chủ dự án chốt 2026-12-29

**Vấn đề:** hai người cùng mở một bản ghi, người lưu sau đè người lưu trước mà không ai được báo.
Quy tắc gốc ở `khoa-sua-lenh-san-xuat.md`; file này mở rộng cho các màn còn lại.

## Quy tắc chung
1. Mỗi bản ghi chỉ **một người ở chế độ Sửa**, người khác chỉ xem và thấy ai đang sửa từ mấy giờ.
2. **Máy chủ kiểm khi lưu.** Vào Sửa thì tải lại dữ liệu mới nhất.
3. Người khác đang sửa thì không xóa, hủy, giao hàng, nhận trả hàng… trên bản ghi đó được.
4. Tự nhả: 10 phút không thao tác (`edit_lock_idle_min`), khoảng 2 phút mất mạng / đóng trình duyệt; lưu, hủy, rời màn thì nhả ngay.
5. Mất quyền sửa: phần chưa lưu còn trên màn, bấm "Sửa tiếp". Dữ liệu đã bị đổi trong lúc đó thì phải tải bản mới.
6. Admin mở khóa được, có ghi lại (`edit_unlock_log`).

## Ba nhóm màn
| Nhóm | Màn | Cách làm |
|---|---|---|
| 1. Đã có nút Sửa | Lệnh sản xuất, đơn hàng, phiếu giao, phiếu thanh toán, định mức, quy trình, sản phẩm | Bấm **Sửa** mới giữ khóa |
| 2. Mở ra là sửa | Khách, máy, kho, khu vực, vị trí, ca, nhân viên, tài khoản, vai trò và phân quyền, đơn vị/tổ, nhận cuộn tái chế | Mở ra là xem, bấm **Sửa** |
| 2. Hộp thoại nhỏ | Nợ đầu kỳ, số dư phép, loại nghỉ, ca làm (Chấm công), tổ trưởng / người quản lý, ghi chú dòng phiếu giao, quyền riêng tài khoản | Mở hộp là giữ khóa, đóng là nhả |
| 3. Bảng nhiều ô | Lịch làm việc, phân ca, cài đặt chung | Không khóa cả bảng. Ô vừa bị người khác đổi thì **không ghi đè**, báo ô nào, ai đổi; các ô khác vẫn lưu |

**Đóng / hủy đóng lệnh và đơn** (chủ dự án chốt 2026-12-29): đang có người sửa bản ghi nào thì chỉ bản ghi đó bị chặn đóng, báo tên người đang sửa; Admin mở khóa được; lệnh / đơn khác vẫn đóng bình thường. Bài kiểm: `merge.lockAndClose.api.test.js`.

**Không cần khóa:** nhập / xuất / chuyển kho, ghi cuộn (mỗi lần là một phiếu mới); kiểm kê đã tự chặn; tệp đính kèm sản phẩm (chỉ thêm / xóa từng tệp); duyệt / thu hồi tablet.

## Thiết kế
- `core/lib/editLock.js`: khai báo một lần cho mỗi loại bản ghi (`*Locks.js` ở từng nhóm). `requireHeld` cho cửa lưu, `requireFree` cho thao tác lẻ, `mount` tạo các đường `…/edit-lock`.
- Bảng chung `edit_locks`, `edit_unlock_log` (migration mục 54). Client gửi mã khóa ở header `X-Edit-Lock` (nhiều mã nối bằng dấu phẩy).
- Web: `useEditMode` + `EditLockBar` + `EditButton` cho màn chi tiết; `LockedEdit` cho hộp thoại nhỏ; `withEditLock` khi cần lưu phần con của bản ghi vừa tạo.
- Ba loại lưu có liên đới cũng được kiểm: sửa đơn làm đổi thông số lệnh đang có người sửa; quy trình ↔ định mức gắn với nhau.
- Đơn hàng và phiếu giao: web chỉ gửi trạng thái khi người dùng thật sự đổi, vì sản xuất / thanh toán có thể vừa tự cập nhật.
- Nhóm 3: web gửi kèm giá trị đang thấy lúc tải (`seen`); máy chủ (`core/lib/cellConflict.js`) xếp hàng từng lượt lưu, so với giá trị hiện tại rồi mới ghi, trả `conflicts`; web hiện ở `ConflictNotice`. Người đổi gần nhất: cột `updated_by` của `work_schedules`, `app_settings` (migration mục 55), nhật ký chấm công với phân ca.

## Tiến độ (2026-12-29)
- [x] Nhóm 1 · [x] Nhóm 2 · [x] Nhóm 3 — bài kiểm: `editLock.test.js`, `cellConflict.test.js`
- [ ] Thử trên điện thoại thật; hộp ghi chú dòng phiếu giao

## Giới hạn đã biết
- Trừ lệnh sản xuất, việc kiểm khóa chạy ngay trước khi ghi chứ không cùng một giao dịch, nên còn khe hở cỡ vài mili giây.
- Nhập Excel (import) danh mục không kiểm khóa.
- Ô ca / cài đặt đổi trước khi có migration mục 55 không biết ai đổi: báo "người khác".

## Triển khai và quay lại
Máy chủ, web, app phải lên cùng lúc: web bản cũ sẽ không lưu được các màn trên. Người đang mở web cần tải lại trang.
Quay lại: bỏ commit; bảng và cột mới để lại không ảnh hưởng.
