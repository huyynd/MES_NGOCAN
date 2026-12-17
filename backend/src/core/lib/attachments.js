/**
 * LOẠI TỆP ĐÍNH KÈM — một định nghĩa (luật 10). P2-17 (2026-12-08).
 *
 * Tài liệu sản phẩm lưu dạng chuỗi `data:<loại>;base64,…`, web mở trong iframe. Trước P2-17 nhận MỌI
 * loại → tệp HTML / SVG (có thể chứa script) được lưu và mở ra trong app.
 *
 * Danh sách trắng dưới đây là MẶC ĐỊNH AN TOÀN do người làm chọn (ảnh, PDF, văn bản thuần, Word /
 * Excel / PowerPoint) — chủ dự án cần loại khác thì thêm vào ALLOWED. KHÔNG thêm: text/html,
 * image/svg+xml, application/xhtml+xml, text/xml, application/javascript… (trình duyệt chạy được script).
 *
 * Kiểm CẢ HAI chỗ khai loại: trường content_type VÀ loại nằm trong chuỗi data: — đều do phía gửi điền.
 */
const ALLOWED = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/pdf',
  'text/plain', 'text/csv',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/** Loại được XEM TRỰC TIẾP trong trình duyệt (không chạy được script). Còn lại → tải về. */
const INLINE_OK = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain']);

const norm = (t) => String(t || '').trim().toLowerCase();

/** Loại tệp nằm TRONG chuỗi data:<loại>;base64,… — không đúng dạng thì null. */
function dataUrlType(data) {
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,/i.exec(String(data || ''));
  return m ? norm(m[1]) : null;
}

/** Kiểm tệp tải lên. Trả câu lỗi (để trả 400) hoặc null nếu hợp lệ. */
function attachmentError(contentType, data) {
  const ruot = dataUrlType(data);
  if (!ruot) return 'Nội dung tệp không hợp lệ (phải là chuỗi data:<loại>;base64,…).';
  if (contentType && norm(contentType) !== ruot) return 'Loại tệp khai báo không khớp nội dung tệp.';
  if (!ALLOWED.has(ruot)) return `Không nhận loại tệp "${ruot}". Chỉ nhận ảnh (PNG, JPEG, GIF, WEBP), PDF, văn bản thuần, Word, Excel, PowerPoint.`;
  return null;
}

/** Tệp đã lưu có được mở trực tiếp không — xét theo RUỘT chuỗi data:, không tin cột content_type. */
const inlineOk = (data) => INLINE_OK.has(dataUrlType(data));

module.exports = { ALLOWED, INLINE_OK, dataUrlType, attachmentError, inlineOk };
