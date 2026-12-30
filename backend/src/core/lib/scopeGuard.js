/**
 * S1-21 — chốt chặn PHẠM VI DỮ LIỆU cho các đường đọc theo một lệnh sản xuất.
 *
 * Vì sao cần: audit 06 B1 — phạm vi dữ liệu chỉ được áp ở vài chỗ gọi (danh sách lệnh, danh sách
 * chốt, tồn kho…). Mọi đường đọc theo `:id` KHÔNG áp, nên ai biết id là xem được chi tiết lệnh,
 * phân công, NVL, cuộn của nhà máy khác. `datascope.test.js` đã khóa hiện trạng đó trước khi sửa.
 *
 * MỘT ĐỊNH NGHĨA cho một quy tắc (luật 10): mọi controller gọi đúng hàm này, không rải `if` riêng.
 *
 * TRẢ 404, KHÔNG PHẢI 403 — hai lý do:
 *   1. Nghiệm thu roadmap S1-21 ghi rõ "phạm vi A gọi id B → 404".
 *   2. 403 nói cho người gọi biết "lệnh này CÓ thật, chỉ là anh không được xem" — tự nó đã là rò
 *      rỉ thông tin. 404 với câu y hệt lệnh không tồn tại thì không đoán được gì.
 * Vì vậy câu thông báo phải GIỐNG HỆT câu khi không tìm thấy lệnh (test khóa điều này).
 *
 * Lệnh CHƯA GÁN nhà máy vẫn qua được, vì `getDataScope` đã lo (chủ dự án chốt 2026-12-05, D10).
 */
const db = require('../db');
const { getDataScope } = require('../dataScope');
const { stageScope } = require('./stageScope');

/** Câu thông báo DUY NHẤT cho "không thấy lệnh" — không tìm thấy và ngoài phạm vi dùng chung câu này. */
const KHONG_THAY_LENH = 'Không tìm thấy lệnh sản xuất';

/**
 * Lệnh này có nằm trong phạm vi dữ liệu của người gọi không?
 * @param {Object} req
 * @param {string} poId - id lệnh sản xuất
 * @param {Object} conn - db hoặc client đang trong transaction (mặc định: pool)
 * @returns {Promise<boolean>} true nếu ĐƯỢC xem (lệnh tồn tại, chưa xóa mềm, trong phạm vi)
 */
async function poInScope(req, poId, conn = db) {
  const params = [poId];
  const cond = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params });
  const { rowCount } = await conn.query(
    `SELECT 1 FROM production_orders po
      WHERE po.id = $1 AND po.is_deleted = FALSE AND (${cond}) LIMIT 1`, params);
  return rowCount > 0;
}

/**
 * Chốt chặn dùng trong controller. Trả `true` nghĩa là ĐÃ trả lời 404 — hàm gọi phải `return` ngay.
 *
 *   if (await denyOutOfScope(req, res, req.params.id)) return;
 */
async function denyOutOfScope(req, res, poId, conn = db) {
  if (await poInScope(req, poId, conn)) return false;
  res.status(404).json({ message: KHONG_THAY_LENH });
  return true;
}

/**
 * Điều kiện SQL phạm vi cho các DANH SÁCH công đoạn (Gantt, Thực thi) — nơi không có một `:id`
 * nào để kiểm, mà phải lọc ngay trong câu truy vấn. Chỗ gọi truyền mảng `params` của chính câu
 * truy vấn, y như `getDataScope` (xem ghi chú thứ tự tham số ở `dataScope.js`).
 */
function poScopeCond(req, params, factoryCol = 'po.assigned_team') {
  return getDataScope(req, 'production', 'view', { factoryCol, params });
}

/**
 * Như poScopeCond nhưng cho danh sách VIỆC (dòng phân công), chủ dự án chốt 2026-12-29:
 * không có quyền xem Lệnh sản xuất mà có quyền xem Thực thi → thấy việc thuộc công đoạn của ĐỘI MÌNH.
 * Người chưa gắn đội vẫn cần quyền xem Lệnh sản xuất. Chi tiết lệnh, danh sách lệnh, Gantt, NVL: không dùng hàm này.
 */
async function taskScopeCond(req, params, taskAlias = 't', factoryCol = 'po.assigned_team') {
  const byOrder = getDataScope(req, 'production', 'view', { factoryCol, params });
  if (byOrder !== '1=0') return byOrder;
  const { stages } = await stageScope(req);
  if (!stages) return '1=0';
  const byExecution = getDataScope(req, 'execution', 'view', { factoryCol, params });
  if (byExecution === '1=0') return '1=0';
  params.push(stages);
  return `(${byExecution} AND ${taskAlias}.stage = ANY($${params.length}::text[]))`;
}

/** Như denyOutOfScope, cho đường đọc các VIỆC của một lệnh: lệnh phải có việc mà người gọi được xem. */
async function denyTasksOutOfScope(req, res, poId, conn = db) {
  if (await poInScope(req, poId, conn)) return false;
  const params = [poId];
  const cond = await taskScopeCond(req, params);
  const { rowCount } = await conn.query(
    `SELECT 1 FROM production_tasks t JOIN production_orders po ON po.id = t.production_order_id
      WHERE po.id = $1 AND po.is_deleted = FALSE AND (${cond}) LIMIT 1`, params);
  if (rowCount) return false;
  res.status(404).json({ message: KHONG_THAY_LENH });
  return true;
}

module.exports = { poInScope, denyOutOfScope, poScopeCond, taskScopeCond, denyTasksOutOfScope, KHONG_THAY_LENH };
