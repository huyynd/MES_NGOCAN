// backend/src/modules/production/scheduleService.js — Máy rảnh, xếp lịch / dời lịch, Gantt.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { stageScope, assertStage } = require('../../core/lib/stageScope');
const { gateErrorResponse } = require('../../core/lib/gateError');

exports.machineAvailability = async (_req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT m.id, m.name, m.factory, m.machine_type, m.status,
        (SELECT COUNT(*)::int FROM production_tasks t
           WHERE t.machine_id = m.id AND t.status NOT IN ('Hoàn thành','Đã hủy')) AS load
      FROM machines m WHERE m.is_deleted = FALSE
      ORDER BY m.factory, m.name`);
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi kiểm tra máy' }); }
};

// GET /api/machines/:id/orders — các phân công/lệnh đã chạy trên 1 máy (chỉ xem)
exports.byMachine = async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT t.id, t.stage, t.quantity, t.status, t.planned_date, t.shift,
             po.id AS production_order_id, po.order_code, p.product_code, p.product_name
      FROM production_tasks t
      JOIN production_orders po ON po.id = t.production_order_id AND po.is_deleted = FALSE
      LEFT JOIN products p ON p.id = po.product_id
      WHERE t.machine_id = $1
      ORDER BY t.planned_date DESC NULLS LAST, po.order_code`, [req.params.id]);
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy lệnh theo máy' }); }
};

// Lập lịch / phân bổ nguồn lực
// E2: máy đang "Bảo trì" → không xếp lịch được. Trả thông báo lỗi hoặc null. conn = db hoặc client.
async function machineBlockMessage(conn, machineIds) {
  const ids = [...new Set((machineIds || []).filter(Boolean))];
  if (!ids.length) return null;
  const { rows } = await conn.query(
    `SELECT machine_code, name FROM machines WHERE id = ANY($1::uuid[]) AND status = 'Bảo trì'`, [ids]);
  return rows.length
    ? `Máy ${rows.map((m) => `${m.machine_code} ${m.name}`).join(', ')} đang "Bảo trì" — không xếp lịch được. Hãy chọn máy khác hoặc đổi trạng thái máy.`
    : null;
}

// E2: trùng lịch cùng máy + cùng ngày (+ cùng ca nếu có) với LSX khác đang chạy → chỉ CẢNH BÁO (1 máy có thể chạy nhiều lệnh/ca)
async function scheduleClashWarning(conn, poId, machineId, plannedDate, shift) {
  if (!machineId || !plannedDate) return null;
  const { rows } = await conn.query(
    `SELECT order_code FROM production_orders
      WHERE id <> $1 AND machine_id = $2 AND planned_date = $3::date AND is_deleted = FALSE
        AND status NOT IN ('Hoàn thành', 'Đã hủy') AND ($4::text IS NULL OR shift IS NULL OR shift = $4)
      ORDER BY order_code`, [poId, machineId, plannedDate, shift || null]);
  return rows.length ? `Lưu ý: máy này đã có lệnh ${rows.map((r) => r.order_code).join(', ')} cùng ngày${shift ? ` / ca ${shift}` : ''}.` : null;
}

const CLOSED_PO = ['Hoàn thành', 'Đã hủy'];

exports.schedule = async (req, res) => {
  try {
    const { machine_id, planned_date, shift, assigned_team, assigned_worker } = req.body;
    const cur = (await db.query(`SELECT status FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    if (CLOSED_PO.includes(cur.status)) return res.status(400).json({ message: `Lệnh đang "${cur.status}" — không xếp lịch được.` });
    const blocked = await machineBlockMessage(db, [machine_id]);
    if (blocked) return res.status(400).json({ message: blocked });
    const warning = await scheduleClashWarning(db, req.params.id, machine_id, planned_date, shift);
    const { rows } = await db.query(
      `UPDATE production_orders
         SET machine_id=$1, planned_date=$2, shift=$3, assigned_team=$4, assigned_worker=$5,
             status = CASE WHEN status='Chờ duyệt' THEN 'Đã lên kế hoạch' ELSE status END
       WHERE id=$6 AND is_deleted=FALSE RETURNING *`,
      [machine_id || null, planned_date || null, shift || null, assigned_team || null, assigned_worker || null, req.params.id]);
    if (!rows.length) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    res.json({ ...rows[0], warning });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lập lịch' }); }
};

// PUT /api/production-orders/:id/reschedule — kéo-thả lịch: dời CẢ lệnh + phân công (giữ khoảng cách giữa các bước)
exports.reschedule = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const id = req.params.id;
    const date = req.body.date || null; // 'YYYY-MM-DD' hoặc rỗng = bỏ lịch
    await client.query('BEGIN');
    const hdr = (await client.query(`SELECT planned_date, status FROM production_orders WHERE id=$1 AND is_deleted=FALSE`, [id])).rows[0];
    if (!hdr) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh' }); }
    if (CLOSED_PO.includes(hdr.status)) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Lệnh đang "${hdr.status}" — không dời lịch được.` }); }
    const all = (await client.query(`SELECT id, stage, planned_date, planned_end_date FROM production_tasks WHERE production_order_id=$1`, [id])).rows;
    // Tổ trưởng chỉ dời việc của đội mình; ngày của lệnh chỉ đổi khi đội khác chưa xếp ngày
    const { stages } = await stageScope(req);
    const tasks = stages ? all.filter((t) => stages.includes(t.stage)) : all;
    if (all.length && !tasks.length) await assertStage(req, all[0].stage);
    const keepHdr = all.some((t) => t.planned_date && !tasks.includes(t));
    let oldStart = null;
    tasks.forEach((t) => { if (t.planned_date && (!oldStart || t.planned_date < oldStart)) oldStart = t.planned_date; });
    if (!oldStart) oldStart = hdr.planned_date;

    if (!date) {
      if (!keepHdr) await client.query(`UPDATE production_orders SET planned_date = NULL WHERE id=$1`, [id]);
      await client.query(`UPDATE production_tasks SET planned_date = NULL, planned_end_date = NULL WHERE production_order_id=$1 AND id = ANY($2::uuid[])`, [id, tasks.map((t) => t.id)]);
    } else {
      const dayMs = 86400000;
      const toDate = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00');
      const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const delta = oldStart ? Math.round((toDate(date) - toDate(oldStart)) / dayMs) : 0;
      const shift = (val) => (val ? ymd(new Date(toDate(val).getTime() + delta * dayMs)) : null);
      await client.query(
        `UPDATE production_orders SET planned_date = CASE WHEN $3::boolean THEN planned_date ELSE $1::date END, status = CASE WHEN status='Chờ duyệt' THEN 'Đã lên kế hoạch' ELSE status END WHERE id=$2`,
        [date, id, keepHdr]);
      for (const t of tasks) {
        const np = t.planned_date ? shift(t.planned_date) : date;
        const ne = t.planned_end_date ? shift(t.planned_end_date) : null;
        await client.query(`UPDATE production_tasks SET planned_date=$1, planned_end_date=$2 WHERE id=$3`, [np, ne, t.id]);
      }
    }
    await client.query('COMMIT');
    res.json({ message: 'Đã xếp lịch' });
  } catch (err) { await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); res.status(500).json({ message: 'Lỗi khi xếp lịch' }); }
  finally { client.release(); }
};

// GET /api/production/gantt?from=&to=  — dữ liệu vẽ biểu đồ Gantt phân công
exports.gantt = async (req, res) => {
  try {
    const { from, to } = req.query;
    const where = ['t.planned_date IS NOT NULL'];
    const params = []; let i = 1;
    if (to) { where.push(`t.planned_date <= $${i++}`); params.push(to); }
    if (from) { where.push(`COALESCE(t.planned_end_date, t.planned_date) >= $${i++}`); params.push(from); }
    const { stages } = await stageScope(req);
    if (stages) { where.push(`t.stage = ANY($${i++})`); params.push(stages); }
    // S1-21: lọc phạm vi NGAY TRONG truy vấn (danh sách, không có :id nào để kiểm). Gọi SAU khi
    // mọi tham số bộ lọc đã push để $n không lệch.
    const ganttScope = poScopeCond(req, params);
    const { rows } = await db.query(`
      SELECT t.id, t.task_code, t.stage, t.quantity, t.status, t.shift, t.assigned_team,
             t.planned_date AS start_date, COALESCE(t.planned_end_date, t.planned_date) AS end_date,
             t.machine_id, m.name AS machine_name, m.factory AS machine_factory,
             po.id AS production_order_id, po.order_code, po.attr_color, po.attr_size, p.product_name
      FROM production_tasks t
      LEFT JOIN machines m ON m.id = t.machine_id
      JOIN production_orders po ON po.id = t.production_order_id
      JOIN products p ON p.id = po.product_id
      WHERE ${where.join(' AND ')} AND (${ganttScope})
      ORDER BY m.factory NULLS LAST, m.name NULLS LAST, t.planned_date`, params);
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy dữ liệu Gantt' }); }
};

// Dùng chung với các file khác của module production.
Object.assign(exports, { machineBlockMessage });
