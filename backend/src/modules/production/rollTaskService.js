// backend/src/modules/production/rollTaskService.js — THÊM MỘT DÒNG THỔI (một cuộn) vào lệnh, dùng chung.
// Cân cuộn (spec docs/ai/specs/2026-12-16-can-cuon-thoi.md): mỗi lần bấm cân = 1 dòng Thổi, đi qua ĐÚNG các chốt
// của "Lưu phân công" (taskService.saveTasks) — không viết lại luật:
//   lệnh còn / chưa Hủy · lệnh mới đã xuất NVL + QT3 (materialGate) · cấu trúc công đoạn · trần 150% SL thực ·
//   máy không Bảo trì · mã dòng {LSX}-{n} · mã cuộn do allocRollCode cấp · recomputeOrder.
// Hàm nhận `client` ĐANG trong transaction; lỗi nghiệp vụ ném RollTaskError (status 400) hoặc GateError (QT3).
const { allocRollCode } = require('../../core/lib/rolls');
const { qtyError } = require('../../core/lib/qty');
const { isNewFlow, hasIssuedMaterials, assertCanRecordOutput } = require('./materialGate');
const { machineBlockMessage } = require('./scheduleService');
const { recomputeOrder } = require('./orderRecompute');

class RollTaskError extends Error {
  constructor(message, code = 'ROLL_TASK') { super(message); this.name = 'RollTaskError'; this.status = 400; this.code = code; }
}

const EPS = 1e-6;

/** Trần 150%: tổng SL thực mỗi công đoạn ≤ 1,5 × SL lệnh. Trả câu lỗi hoặc null. (Dùng chung với saveTasks.) */
function actualCapMessage(orderQty, actByStage) {
  const cap = Number(orderQty) * 1.5;
  const bad = Object.entries(actByStage).find(([, s]) => s > cap + EPS);
  return bad ? `SL thực cộng dồn công đoạn ${bad[0]} (${bad[1]}) vượt quá 150% SL cần sản xuất (${orderQty} → tối đa ${cap}).` : null;
}

/** Số hậu tố lớn nhất của mã dòng dạng {LSX}-{n} trong các dòng đang có. */
function maxTaskSuffix(rows) {
  let max = 0;
  for (const r of rows) { const m = /-(\d+)$/.exec(r.task_code || ''); if (m) max = Math.max(max, Number(m[1])); }
  return max;
}

// MÃ DÒNG CHỈ TĂNG (migration mục 51): số đã cấp không dùng lại, kể cả sau khi xóa dòng — nếu dùng lại, màn đang mở
// (còn giữ mã cũ) bấm Lưu sẽ xóa / ghi đè nhầm dòng mới cùng mã. Gọi khi ĐÃ khóa lệnh FOR UPDATE.
/** Số đuôi lớn nhất đã từng cấp = max(bộ đếm đã lưu, số đuôi đang có — dữ liệu trước khi có bộ đếm). */
async function lastTaskNo(client, poId, rows) {
  const saved = (await client.query(`SELECT last_task_no FROM production_orders WHERE id = $1`, [poId])).rows[0];
  return Math.max(Number(saved?.last_task_no) || 0, maxTaskSuffix(rows));
}
/** Ghi lại số đuôi lớn nhất đã cấp (không bao giờ giảm). */
async function saveLastTaskNo(client, poId, n) {
  await client.query(`UPDATE production_orders SET last_task_no = GREATEST(last_task_no, $2) WHERE id = $1`, [poId, n]);
}

/**
 * Thêm 1 dòng Thổi trạng thái "Chờ", SL kế hoạch 0, SL thực = kg.
 * fields: { actual_qty, machine_id, assigned_worker, assigned_worker_id, planned_date, source = 'manual' }.
 * Trả dòng vừa tạo { id, task_code, roll_code, actual_qty, ... }.
 */
async function appendRollTask(client, poId, fields) {
  const stage = 'Thổi';
  const po = (await client.query(
    `SELECT po.id, po.order_code, po.quantity, po.status, po.nvl_strict, p.product_type, p.product_types
       FROM production_orders po JOIN products p ON p.id = po.product_id
      WHERE po.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [poId])).rows[0];
  if (!po) throw new RollTaskError('Không tìm thấy lệnh sản xuất.', 'NOT_FOUND');
  if (po.status === 'Đã hủy') throw new RollTaskError(`Lệnh ${po.order_code} đã Hủy — không thêm cuộn được.`, 'CANCELLED');

  const qtyErr = qtyError(fields.actual_qty, { label: 'Khối lượng cân' });
  if (qtyErr || !(Number(fields.actual_qty) > 0)) throw new RollTaskError(qtyErr || 'Khối lượng cân phải lớn hơn 0.', 'BAD_QTY');
  const act = Number(fields.actual_qty);

  // Cùng thứ tự chốt với saveTasks: chưa xuất NVL → không thêm dòng mới; QT3 → không ghi SL thực.
  if (isNewFlow(po) && !(await hasIssuedMaterials(client, po))) {
    throw new RollTaskError(`Lệnh ${po.order_code} chưa xuất NVL nên chưa thêm cuộn Thổi được.`, 'NO_MATERIAL');
  }
  await assertCanRecordOutput(client, po);

  // Cấu trúc: SP chỉ là Thành phẩm (không có loại Bán thành phẩm) vẫn có Thổi — luật §3.3 chỉ chặn Cắt ở SP chỉ BTP.
  const prev = (await client.query(
    `SELECT task_code, stage, actual_qty, seq FROM production_tasks WHERE production_order_id = $1`, [poId])).rows;
  const actByStage = { [stage]: act };
  for (const r of prev) actByStage[r.stage] = (actByStage[r.stage] || 0) + (Number(r.actual_qty) || 0);
  const capErr = actualCapMessage(po.quantity, { [stage]: actByStage[stage] });
  if (capErr) throw new RollTaskError(capErr, 'OVER_CAP');

  const mBlocked = await machineBlockMessage(client, [fields.machine_id]);
  if (mBlocked) throw new RollTaskError(mBlocked, 'MACHINE_BLOCKED');

  const no = (await lastTaskNo(client, poId, prev)) + 1;
  await saveLastTaskNo(client, poId, no);
  const code = `${po.order_code}-${no}`;
  const seq = prev.reduce((m, r) => Math.max(m, Number(r.seq) || 0), 0) + 1;
  const rollCode = await allocRollCode(client, poId, stage);
  const source = fields.source === 'scale' ? 'scale' : 'manual';
  const row = (await client.query(
    `INSERT INTO production_tasks
       (production_order_id, task_code, stage, quantity, actual_qty, scrap_qty, machine_id, planned_date, planned_end_date,
        assigned_worker, assigned_worker_id, status, seq, posted_qty, roll_code, source)
     VALUES ($1, $2, $3, 0, $4, 0, $5, $6, $6, $7, $8, 'Chờ', $9, 0, $10, $11)
     RETURNING id, production_order_id, task_code, stage, actual_qty, roll_code, status, source, planned_date, machine_id, assigned_worker`,
    [poId, code, stage, act, fields.machine_id || null, fields.planned_date || null,
      fields.assigned_worker || null, fields.assigned_worker_id || null, seq, rollCode, source])).rows[0];
  await recomputeOrder(client, poId);
  return row;
}

module.exports = { appendRollTask, RollTaskError, actualCapMessage, maxTaskSuffix, lastTaskNo, saveLastTaskNo };
