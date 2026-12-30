// Bảng nhiều ô (lịch làm việc, phân ca, cài đặt): không khóa cả bảng, chỉ không ghi đè ô vừa bị người khác đổi.
// Quy tắc: docs/specs/khoa-sua-dung-chung.md, nhóm 3. Web gửi kèm `seen` = giá trị đang thấy lúc tải.
const norm = (v) => (v == null || v === '' ? null : String(v));

/** Lần lượt từng người lưu một bảng: hai người cùng thêm vào ô trống thì chưa có dòng nào để FOR UPDATE. Gọi đầu transaction. */
const lockGrid = (client, name) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`grid:${name}`]);

/** Ô đã bị đổi khác với giá trị người dùng đang thấy (và khác giá trị họ muốn lưu). Không gửi `seen` → không kiểm. */
const isStale = (seen, current, next) => seen !== undefined && norm(current) !== norm(seen) && norm(current) !== norm(next);

module.exports = { lockGrid, isStale };
