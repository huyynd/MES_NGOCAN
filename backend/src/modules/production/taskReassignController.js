// Giao lại việc cho người khác / chuyển sang máy khác (docs/specs/phan-quyen-cong-doan.md): bên cũ giữ phần đã làm, bên mới nhận phần còn lại.
const db = require('../../core/db');
const { stockErrorResponse } = require('../../core/lib/stock');
const { UUID_RE } = require('../../core/lib/hrScope');
const { gateErrorResponse } = require('./materialGate');
const { stageScope, assertStage, stageError } = require('../../core/lib/stageScope');
const { loadTask, assertOpen, assertRemaining, moveRemaining } = require('./taskTransfer');
const { assertFree } = require('../../core/lib/orderLock');
const { checkMachine, clashWarning } = require('./scheduleController');

// GET /api/production/tasks/:taskId/reassign — số đã làm / còn lại + những người nhận được việc này
exports.options = async (req, res) => {
  try {
    const { po, t, done, remaining } = await loadTask(db, req.params.taskId, false);
    await assertStage(req, t.stage);
    const { leaderUnitIds } = await stageScope(req);
    const { rows } = await db.query(
      `SELECT e.id, e.name, e.employee_code, u.name AS unit_name FROM employees e JOIN org_units u ON u.id = e.org_unit_id
        WHERE e.is_deleted = FALSE AND e.status = 'Hoạt động' AND u.is_deleted = FALSE AND u.stage = $1
          AND e.id IS DISTINCT FROM $2 AND (cardinality($3::uuid[]) = 0 OR u.id = ANY($3::uuid[]))
        ORDER BY u.name, e.name`, [t.stage, t.assigned_worker_id, leaderUnitIds]);
    res.json({ task: { id: t.id, task_code: t.task_code, order_code: po.order_code, stage: t.stage, unit: po.unit,
      quantity: Number(t.quantity), assigned_worker: t.assigned_worker, status: t.status }, done, remaining, employees: rows });
  } catch (err) { if (gateErrorResponse(res, err)) return; throw err; }
};

// POST /api/production/tasks/:taskId/reassign { employee_id }
exports.reassign = async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const x = await loadTask(client, req.params.taskId, true);
    const { po, t, done, remaining } = x;
    await assertStage(req, t.stage);
    await assertFree(client, req, po.id);
    assertOpen(x);

    const empId = String(req.body?.employee_id || '');
    if (!UUID_RE.test(empId)) throw stageError(400, 'Vui lòng chọn người nhận việc.');
    const { rows: [e] } = await client.query(
      `SELECT e.id, e.name, e.factory, e.status, e.org_unit_id, u.stage FROM employees e LEFT JOIN org_units u ON u.id = e.org_unit_id
        WHERE e.id = $1 AND e.is_deleted = FALSE FOR SHARE OF e`, [empId]);
    if (!e || e.status !== 'Hoạt động') throw stageError(400, 'Người nhận không tồn tại hoặc đang ngừng hoạt động.');
    const { leaderUnitIds } = await stageScope(req);
    if (leaderUnitIds.length && !leaderUnitIds.includes(e.org_unit_id)) throw stageError(403, 'Tổ trưởng chỉ giao việc cho người trong tổ của mình.');
    if (e.stage !== t.stage) throw stageError(400, `${e.name} không thuộc tổ ${t.stage} — không nhận việc ${t.stage} được.`);
    if (t.assigned_worker_id === e.id) throw stageError(400, `Việc này đang giao cho ${e.name} rồi.`);
    assertRemaining(x, t.assigned_worker || 'Người cũ');
    const { code } = await moveRemaining(client, req, x, { worker: e });
    await client.query('COMMIT');
    res.json({ message: done > 0 ? `${t.assigned_worker} giữ ${done}, ${e.name} nhận ${remaining} ${po.unit || ''}`.trim() : `Đã giao việc cho ${e.name}`,
      task_code: code, kept: done, remaining });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (gateErrorResponse(res, err)) return;
    console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi giao lại việc' });
  } finally { client.release(); }
};

// POST /api/production/tasks/:taskId/change-machine { machine_id } — đổi máy khi đang làm (máy hỏng giữa chừng…)
exports.changeMachine = async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const x = await loadTask(client, req.params.taskId, true);
    const { po, t, done, remaining } = x;
    await assertStage(req, t.stage);
    await assertFree(client, req, po.id);
    assertOpen(x);
    if (!t.machine_id) throw stageError(400, 'Việc này chưa có máy — hãy tải lại rồi chọn máy.');
    const id = String(req.body?.machine_id || '');
    if (id === t.machine_id) throw stageError(400, 'Việc này đang ở máy đó rồi.');
    const name = await checkMachine(client, id, t.stage);
    const fromName = (await client.query('SELECT name FROM machines WHERE id = $1', [t.machine_id])).rows[0]?.name;
    assertRemaining(x, fromName || 'Máy cũ');
    const { task_id, code } = await moveRemaining(client, req, x, { machine: { id, name, fromName } });
    const warning = await clashWarning(client, id, task_id, t.planned_date, t.planned_end_date);
    await client.query('COMMIT');
    res.json({ message: done > 0 ? `${fromName} giữ ${done}, ${name} nhận ${remaining} ${po.unit || ''}`.trim() : `Đã chuyển sang ${name}`,
      warning, task_code: code, kept: done, remaining });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (gateErrorResponse(res, err)) return;
    console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi đổi máy' });
  } finally { client.release(); }
};
