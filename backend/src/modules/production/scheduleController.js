// Lịch sản xuất theo máy (Gantt, màn Kế hoạch) — docs/specs/lich-san-xuat-theo-may.md
const db = require('../../core/db');
const { UUID_RE } = require('../../core/lib/hrScope');
const { isYmd } = require('../../core/lib/reportPeriod');
const { gateErrorResponse } = require('./materialGate');
const { STAGES, stageScope, canAssign, assertStage, stageError } = require('../../core/lib/stageScope');
const { machineOfStageSql } = require('./stageView');
const { loadTask } = require('./taskTransfer');
const { assertFree } = require('../../core/lib/orderLock');

const MAX_DAYS = 62;
const TODAY_SQL = `(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
const END_SQL = 'GREATEST(t.planned_date, COALESCE(t.planned_end_date, t.planned_date))'; // dữ liệu cũ có dòng ngày xong < ngày bắt đầu

const TASK_SQL = `SELECT t.id, t.task_code, t.stage, t.quantity, t.status, t.shift, t.machine_id, t.assigned_worker,
    t.planned_date::text AS start, (${END_SQL})::text AS "end",
    po.id AS production_order_id, po.order_code, po.unit, po.priority, po.due_date::text AS due_date, po.attr_color, po.attr_size, p.product_name,
    (t.stage = 'Cắt' AND EXISTS (SELECT 1 FROM production_tasks b WHERE b.production_order_id = po.id AND b.stage = 'Thổi'
       AND b.status NOT IN ('Hoàn thành', 'Đã hủy'))) AS blow_pending
  FROM production_tasks t
  JOIN production_orders po ON po.id = t.production_order_id
  JOIN products p ON p.id = po.product_id
  WHERE po.is_deleted = FALSE AND po.status <> 'Đã hủy' AND t.status <> 'Đã hủy'`;

// GET /api/planning/schedule?from=&to=
exports.list = async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!isYmd(from) || !isYmd(to) || from > to || (Date.parse(to) - Date.parse(from)) / 864e5 >= MAX_DAYS) {
      return res.status(400).json({ message: `Khoảng ngày không hợp lệ (tối đa ${MAX_DAYS} ngày)` });
    }
    const { stages } = await stageScope(req);
    const mine = (n) => (stages ? `AND t.stage = ANY($${n}::text[])` : '');
    const P = stages ? [stages] : [];
    const [tasks, pending, can_edit] = await Promise.all([
      db.query(`${TASK_SQL} AND t.machine_id IS NOT NULL AND t.planned_date <= $2::date AND ${END_SQL} >= $1::date ${mine(3)}
        ORDER BY t.planned_date, po.order_code, t.seq`, [from, to, ...P]),
      db.query(`SELECT x.*, CASE WHEN x.start IS NULL OR x.machine_id IS NULL THEN 'missing'
                                 WHEN x.status = 'Chờ' THEN 'late' ELSE 'running_late' END AS reason
          FROM (${TASK_SQL} AND po.status <> 'Hoàn thành' AND t.status <> 'Hoàn thành'
                AND (t.planned_date IS NULL OR t.machine_id IS NULL OR ${END_SQL} < ${TODAY_SQL}) ${mine(1)}) x
         ORDER BY (x.priority = 'Cao') DESC NULLS LAST, x.due_date NULLS LAST, x.order_code, x.task_code LIMIT 1000`, P),
      canAssign(req),
    ]);
    const { rows: machines } = await db.query(
      `SELECT m.id, m.name, m.factory, m.machine_type, m.status FROM machines m
        WHERE (m.is_deleted = FALSE ${stages ? `AND ${machineOfStageSql('$2')}` : ''}) OR m.id = ANY($1::uuid[])
        ORDER BY m.factory DESC NULLS LAST, m.name`, [[...new Set(tasks.rows.map((t) => t.machine_id))], ...P]);
    res.json({ stages, can_edit, machines, tasks: tasks.rows, pending: pending.rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy lịch sản xuất' }); }
};

/** Trùng máy + ngày với việc khác thì chỉ báo, không chặn. */
async function clashWarning(conn, machine, taskId, start, end) {
  if (!machine || !start) return null;
  const codes = (await conn.query(
    `SELECT DISTINCT o.order_code FROM production_tasks t JOIN production_orders o ON o.id = t.production_order_id
      WHERE t.machine_id = $1 AND t.id <> $2 AND t.status NOT IN ('Hoàn thành', 'Đã hủy') AND o.is_deleted = FALSE AND o.status NOT IN ('Hoàn thành', 'Đã hủy')
        AND t.planned_date <= $4::date AND ${END_SQL} >= $3::date ORDER BY 1`, [machine, taskId, start, end || start])).rows.map((r) => r.order_code);
  return codes.length ? `Máy này cũng có việc của ${codes.slice(0, 5).join(', ')}${codes.length > 5 ? '…' : ''} trong những ngày đó.` : null;
}
exports.clashWarning = clashWarning;

async function checkMachine(client, id, stage) {
  if (!UUID_RE.test(String(id))) throw stageError(400, 'Máy không hợp lệ.');
  const { rows: [m] } = await client.query(
    `SELECT m.name, m.status, ARRAY(SELECT s FROM unnest($2::text[]) s WHERE ${machineOfStageSql('ARRAY[s]')}) AS stages
       FROM machines m WHERE m.id = $1 AND m.is_deleted = FALSE`, [id, STAGES]);
  if (!m) throw stageError(400, 'Không tìm thấy máy.');
  if (m.stages.length && !m.stages.includes(stage)) throw stageError(400, `${m.name} là máy ${m.stages.join(', ')} — không xếp việc ${stage} được.`);
  if (m.status === 'Bảo trì') throw stageError(400, `${m.name} đang bảo trì — hãy chọn máy khác.`);
  return m.name;
}
exports.checkMachine = checkMachine;

const machineLocked = (t) => t.status !== 'Chờ' && !!t.machine_id; // đang làm / tạm dừng: đã có máy thì không đổi

// GET /api/planning/schedule/:taskId/machines — máy chọn được cho 1 việc (droplist ở màn chi tiết việc trên mobile)
exports.machines = async (req, res) => {
  try {
    const { po, t, done, remaining } = await loadTask(db, req.params.taskId, false);
    await assertStage(req, t.stage);
    const { rows } = await db.query(
      `SELECT m.id, m.name, m.status FROM machines m WHERE m.is_deleted = FALSE AND ${machineOfStageSql('$1')} ORDER BY m.name`, [[t.stage]]);
    res.json({ machine_id: t.machine_id, running: t.status !== 'Chờ', done, remaining, unit: po.unit, machines: rows });
  } catch (err) { if (gateErrorResponse(res, err)) return; console.error(err); res.status(500).json({ message: 'Lỗi khi lấy danh sách máy' }); }
};

// PUT /api/planning/schedule/:taskId { machine_id, start, end } — start = end = null: bỏ lịch; không gửi start + end: chỉ đổi máy, giữ nguyên ngày
exports.save = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const machine = req.body.machine_id || null, machineOnly = req.body.start === undefined && req.body.end === undefined;
    let start = req.body.start || null, end = req.body.end || start, machineName = null;
    if (machineOnly && !machine) throw stageError(400, 'Hãy chọn máy.');
    if (!start && end) throw stageError(400, 'Hãy chọn ngày bắt đầu.');
    if (start && (!isYmd(start) || !isYmd(end))) throw stageError(400, 'Ngày không hợp lệ.');
    if (start && end < start) throw stageError(400, 'Ngày xong phải từ ngày bắt đầu trở đi.');
    await client.query('BEGIN');
    // Khóa lệnh trước, việc sau — cùng thứ tự với sửa lệnh / lưu phân công / giao lại việc
    const { rows: [po] } = await client.query(
      `SELECT id, status FROM production_orders WHERE is_deleted = FALSE
          AND id = (SELECT production_order_id FROM production_tasks WHERE id = $1) FOR UPDATE`, [req.params.taskId]);
    const t = po && (await client.query(
      `SELECT stage, status, machine_id, planned_date::text AS start, planned_end_date::text AS "end", ${TODAY_SQL}::text AS today FROM production_tasks WHERE id = $1 FOR UPDATE`, [req.params.taskId])).rows[0];
    if (!t) throw stageError(404, 'Không tìm thấy việc — có thể vừa được sửa, hãy tải lại.');
    await assertStage(req, t.stage);
    await assertFree(client, req, po.id);
    if (['Hoàn thành', 'Đã hủy'].includes(po.status) || ['Hoàn thành', 'Đã hủy'].includes(t.status)) throw stageError(400, 'Việc này đã xong hoặc lệnh đã đóng — không xếp lịch được.');
    if (machineOnly) { start = t.start; end = t.end; }
    if ((machineLocked(t) && machine !== t.machine_id) || (t.status !== 'Chờ' && t.start && start !== t.start)) {
      throw stageError(400, 'Việc đang làm: chỉ đổi được ngày xong, không đổi máy hay ngày bắt đầu.');
    }
    if (start && start !== t.start && start < t.today) throw stageError(400, 'Ngày bắt đầu đã qua — hãy chọn từ hôm nay trở đi.');
    if (machine && machine !== t.machine_id) machineName = await checkMachine(client, machine, t.stage);
    await client.query('UPDATE production_tasks SET machine_id = $2, planned_date = $3, planned_end_date = $4 WHERE id = $1', [req.params.taskId, machine, start, end]);
    await client.query(
      `UPDATE production_orders SET planned_date = COALESCE((SELECT MIN(planned_date) FROM production_tasks WHERE production_order_id = $1), planned_date),
              status = CASE WHEN status = 'Chờ duyệt' AND $2::boolean THEN 'Đã lên kế hoạch' ELSE status END WHERE id = $1`, [po.id, !!start && !machineOnly]);
    const warning = await clashWarning(client, machine, req.params.taskId, start, end);
    await client.query('COMMIT');
    res.json({ message: machineOnly ? (machineName ? `Đã chọn ${machineName}` : 'Đã lưu') : start ? 'Đã xếp lịch' : 'Đã bỏ lịch',
      warning });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return;
    console.error(err); res.status(500).json({ message: 'Lỗi khi xếp lịch' });
  } finally { client.release(); }
};
