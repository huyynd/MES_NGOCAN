// Máy chung của tổ: bật chế độ công nhân, vào bằng tên + PIN, xem / ghi việc của chính mình (docs/specs/may-chung-che-do-cong-nhan.md)
const db = require('../../core/db');
const { logHr } = require('../../core/lib/hrAudit');
const { decodeToken, revokeSession } = require('../../core/requireAuth');
const { issueStation, issueWorker, bearer } = require('./stationAuth');
const { OWNS_TASK_SQL, assertTask } = require('../../core/lib/stageScope');
const { gateErrorResponse } = require('./materialGate');
const { workNote } = require('./workNote');
const production = require('./productionController');

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const WORKER_STATUSES = new Set(['Đang sản xuất', 'Dừng sản xuất']);

// POST /station/open — tổ trưởng (phiên đăng nhập thường) bật chế độ công nhân
exports.open = async (req, res) => {
  const { unit_id: id, unit_name: name } = req.teamLeader;
  const { rows: [u] } = await db.query('SELECT stage FROM org_units WHERE id = $1', [id]);
  if (!u?.stage) return res.status(400).json({ message: `${name} chưa được đặt công đoạn (Thổi / Cắt) — nhờ admin đặt trên web trước.` });
  await logHr(db, req, { action: 'station_open', entity: 'org_unit', entityId: id });
  res.json({ token: issueStation(decodeToken(bearer(req)), id), unit_name: name });
};

// POST /station/close — thu hồi phiên của máy (kèm mọi phiên công nhân đang mở trên máy)
exports.close = async (req, res) => {
  await revokeSession(req.station);
  await logHr(db, req, { action: 'station_close', entity: 'org_unit', entityId: req.stationUnit.id });
  res.json({ message: 'Đã thoát chế độ công nhân' });
};

// POST /station/identify { employee_id, pin } — chọn tên trong tổ + PIN 6 số
exports.identify = (verifyEmployeePin) => async (req, res) => {
  const { employee_id: employeeId, pin } = req.body || {};
  if (!UUID_RE.test(String(employeeId || ''))) return res.status(400).json({ message: 'Vui lòng chọn tên' });
  if (!/^\d{6}$/.test(String(pin || ''))) return res.status(400).json({ message: 'PIN gồm 6 chữ số' });
  req.body = { employee_id: employeeId, pin }; // không nhận nhập mã nhân viên tự do
  req.kiosk = { id: null, org_unit_id: req.stationUnit.id };
  req.teamLeader = { user_id: req.user.id, unit_id: req.stationUnit.id };
  const { error, e } = await verifyEmployeePin(req);
  if (error) return res.status(error[0]).json({ message: error[1] });
  await logHr(db, req, { action: 'station_enter', entity: 'employee', entityId: e.id });
  res.json({ token: issueWorker(req.station, e.id), employee: { id: e.id, name: e.name, employee_code: e.employee_code } });
};

// GET /station/tasks — việc chưa xong đang giao cho chính mình. Có tên khách, đơn hàng, thông số để biết làm cho đơn nào;
// không trả số điện thoại khách, giá và ghi chú gốc (chốt 2026-12-30)
exports.tasks = async (req, res) => {
  const { rows } = await db.query(
    `SELECT t.id, t.task_code, t.stage, t.quantity, t.actual_qty, t.status, t.shift, t.planned_date::text, t.planned_end_date::text,
            t.assigned_worker, t.assigned_worker_id, m.name AS machine_name,
            po.id AS production_order_id, po.order_code, po.due_date::text, po.unit, p.product_code, p.product_name,
            po.specs, po.note, COALESCE(po.material_type, so.material_type) AS material_type, c.name AS customer_name, so.order_code AS sales_order_code,
            EXISTS (SELECT 1 FROM production_tasks b WHERE b.production_order_id = t.production_order_id AND b.stage = 'Thổi'
                     AND b.status NOT IN ('Hoàn thành', 'Đã hủy')) AS blow_pending,
            (SELECT COALESCE(SUM(r.actual_qty), 0) FROM production_tasks r
              WHERE r.production_order_id = t.production_order_id AND r.note = 'Cuộn ghi trên mobile — việc ' || t.task_code) AS roll_qty
       FROM employees e JOIN production_tasks t ON ${OWNS_TASK_SQL}
       JOIN production_orders po ON po.id = t.production_order_id JOIN products p ON p.id = po.product_id
       LEFT JOIN machines m ON m.id = t.machine_id
       LEFT JOIN customers c ON c.id = po.customer_id LEFT JOIN sales_orders so ON so.id = po.sales_order_id
      WHERE e.id = $1 AND t.stage = ANY($2) AND t.status NOT IN ('Hoàn thành', 'Đã hủy') AND po.is_deleted = FALSE AND po.status <> 'Đã hủy'
      ORDER BY po.due_date NULLS LAST, t.planned_date NULLS LAST, t.seq LIMIT 300`, [req.stationWorker.id, req.stageScope.stages]);
  res.json({ data: rows.map(({ note, ...r }) => ({ ...r, work_note: workNote(note) })) });
};

/** Middleware: nạp việc theo :taskId, phải là việc của mình. Khi ghi, controller kiểm lại sau khi khóa dòng. */
exports.ownTask = async (req, res, next) => {
  try {
    const { taskId } = req.params;
    const { rows: [t] } = UUID_RE.test(taskId) ? await db.query(
      'SELECT id, task_code, stage, status, production_order_id, assigned_worker, assigned_worker_id FROM production_tasks WHERE id = $1', [taskId]) : { rows: [] };
    if (!t) return res.status(404).json({ message: 'Không tìm thấy việc — hãy tải lại danh sách.' });
    await assertTask(req, t);
    req.task = t;
    req.params.id = t.production_order_id;
    return next();
  } catch (err) { return gateErrorResponse(res, err) ? undefined : next(err); }
};

// PUT /station/tasks/:taskId/status { status } — chỉ bắt đầu / tạm dừng
exports.setStatus = async (req, res) => {
  const status = req.body?.status;
  if (!WORKER_STATUSES.has(status)) return res.status(400).json({ message: 'Công nhân chỉ bắt đầu hoặc tạm dừng việc — hoàn thành do tổ trưởng bấm.' });
  req.body = { status };
  await production.updateTask(req, res);
  if (res.statusCode < 400) await logHr(db, req, { action: 'station_status', entity: 'production_task', entityId: req.task.id, before: { status: req.task.status }, after: { status, employee_id: req.stationWorker.id } });
};

// GET + POST /station/tasks/:taskId/rolls — cuộn đã ghi / ghi cuộn (không nhận "kết thúc việc")
exports.rolls = (req, res) => { req.query = { task_code: req.task.task_code }; return production.listRecordedRolls(req, res); };
exports.recordRolls = (req, res) => {
  req.body = { task_code: req.task.task_code, weights: req.body?.weights };
  return production.recordRolls(req, res);
};
