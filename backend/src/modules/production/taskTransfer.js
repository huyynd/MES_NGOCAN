// Chuyển phần còn lại của một việc sang người khác / máy khác — dùng chung cho đổi người và đổi máy.
// Người cũ, máy cũ giữ phần đã làm; phần còn lại sang dòng mới (chưa làm gì thì chỉ đổi trên dòng cũ).
const { allocRollCode, ROLL_NOTE_PREFIX } = require('../../core/lib/rolls');
const { roundQty } = require('../../core/lib/qty');
const { assertCanRecordOutput } = require('./materialGate');
const { lastTaskNo, saveLastTaskNo } = require('./rollTaskService');
const { stageError } = require('../../core/lib/stageScope');
const production = require('./productionController');

const rollNote = (code) => ROLL_NOTE_PREFIX + code;

/** Việc + lệnh + số đã làm (SL trên dòng + các cuộn đã ghi) + còn lại. lock = khóa lệnh trước, việc sau. */
async function loadTask(conn, taskId, lock) {
  const { rows: [po] } = await conn.query(
    `SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, po.status, po.quantity, po.nvl_strict, p.product_type, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id
      WHERE po.is_deleted = FALSE AND po.id = (SELECT production_order_id FROM production_tasks WHERE id = $1)
      ${lock ? 'FOR UPDATE OF po' : ''}`, [taskId]);
  const t = po && (await conn.query(`SELECT * FROM production_tasks WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [taskId])).rows[0];
  if (!t) throw stageError(404, 'Không tìm thấy việc — có thể vừa được sửa, hãy tải lại.');
  const { rows: [r] } = await conn.query(
    'SELECT COALESCE(SUM(actual_qty), 0) AS s FROM production_tasks WHERE production_order_id = $1 AND note = $2', [po.id, rollNote(t.task_code)]);
  const actual = Number(t.actual_qty) || 0;
  const done = roundQty(actual + Number(r.s));
  return { po, t, actual, done, remaining: Math.max(roundQty(Number(t.quantity) - done), 0) };
}

function assertOpen({ po, t }) {
  if (['Hoàn thành', 'Đã hủy'].includes(po.status)) throw stageError(400, `Lệnh ${po.order_code} đang "${po.status}" — không chuyển việc được.`);
  if (['Hoàn thành', 'Đã hủy'].includes(t.status)) throw stageError(400, `Việc này đã "${t.status}" — không chuyển được. Hãy tải lại danh sách.`);
}
function assertRemaining({ t, done, remaining }, who) {
  if (done > 0 && !(remaining > 0)) {
    throw stageError(400, `${who} đã làm đủ ${done}/${Number(t.quantity)} — không còn phần để chuyển. Hãy kết thúc (Hoàn thành) việc này.`);
  }
}

/**
 * to = { worker: { id, name, factory } } hoặc { machine: { id, name, fromName } }. Gọi trong transaction, sau loadTask(lock) + assertOpen + assertRemaining.
 * Trả { task_id, code } của dòng giữ phần còn lại.
 */
async function moveRemaining(client, req, { po, t, actual, done, remaining }, { worker, machine }) {
  const e = worker || { id: t.assigned_worker_id, name: t.assigned_worker, factory: t.assigned_team };
  const machineId = machine ? machine.id : t.machine_id;
  let code = t.task_code, taskId = t.id;
  if (done > 0) {
    const { rows: [mx] } = await client.query(
      'SELECT COALESCE(MAX(seq), 0)::int AS seq, array_agg(task_code) AS codes FROM production_tasks WHERE production_order_id = $1', [po.id]);
    const no = (await lastTaskNo(client, po.id, mx.codes.map((task_code) => ({ task_code })))) + 1; // mã dòng chỉ tăng
    await saveLastTaskNo(client, po.id, no);
    code = `${po.order_code}-${no}`;
    if (actual > 0) {
      // SL ghi trên chính dòng việc: chốt dòng này cho người cũ / máy cũ (Hoàn thành + nhập kho), tạo dòng mới cho phần còn lại
      if (!t.machine_id || !t.assigned_worker) throw stageError(400, 'Việc này đã có sản lượng nhưng chưa gán máy / công nhân — nhờ quản lý bổ sung trên web trước.');
      await assertCanRecordOutput(client, po);
      const outQty = await production._postTaskStock(client, po, t, []);
      await client.query(
        `UPDATE production_tasks SET status = 'Hoàn thành', quantity = $2, posted_qty = $3, updated_at = now() WHERE id = $1`, [t.id, actual, outQty]);
      const from = worker ? t.assigned_worker : `${machine.fromName || 'máy cũ'}`;
      taskId = (await client.query(
        `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, scrap_qty, machine_id, shift, planned_date, planned_end_date,
           assigned_team, assigned_worker, assigned_worker_id, status, seq, note, posted_qty, output_product_id, roll_code)
         VALUES ($1,$2,$3,$4,0,$5,$6,$7,$8,$9,$10,$11,'Chờ',$12,$13,0,$14,$15) RETURNING id`,
        [po.id, code, t.stage, remaining, machineId, t.shift, t.planned_date, t.planned_end_date, e.factory || t.assigned_team,
          e.name, e.id, mx.seq + 1, `Nhận tiếp từ ${from} (${t.task_code})`, t.output_product_id, await allocRollCode(client, po.id, t.stage)])).rows[0].id;
    }
  }
  if (!(actual > 0)) {
    // Chưa có SL trên dòng việc. Đã ghi cuộn thì đổi mã dòng: các cuộn cũ (gắn theo mã cũ) ở lại với người cũ / máy cũ, phần sau tính từ 0.
    // Chỉ đổi máy mà chưa làm gì: giữ nguyên trạng thái đang làm
    await client.query(
      `UPDATE production_tasks SET assigned_worker = $2, assigned_worker_id = $3, assigned_team = COALESCE($4, assigned_team),
              task_code = $5, quantity = $6, machine_id = $7, status = $8, updated_at = now() WHERE id = $1`,
      [t.id, e.name, e.id, e.factory, code, remaining, machineId, worker || done > 0 ? 'Chờ' : t.status]);
  }
  await client.query(
    `INSERT INTO production_task_transfers (production_order_id, stage, from_task_code, to_task_code, from_worker_id, from_worker,
       to_worker_id, to_worker, kept_qty, moved_qty, created_by, created_by_name, from_machine_id, to_machine_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [po.id, t.stage, t.task_code, code, t.assigned_worker_id, t.assigned_worker, e.id, e.name, done, remaining,
      req.user.id, req.user.full_name || req.user.username, t.machine_id, machineId]);
  await production._recomputeOrder(client, po.id);
  return { task_id: taskId, code };
}

module.exports = { loadTask, assertOpen, assertRemaining, moveRemaining };
