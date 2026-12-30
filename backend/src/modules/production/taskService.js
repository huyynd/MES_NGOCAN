// backend/src/modules/production/taskService.js — Đọc / sửa / lưu dòng phân công (công đoạn).
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { taskScopeCond, denyTasksOutOfScope } = require('../../core/lib/scopeGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const rollsLib = require('../../core/lib/rolls');
const { allocRollCode } = rollsLib;
const { isNewFlow, assertNotClosed, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { qtyError, roundQty } = require('../../core/lib/qty');
const { clientMessage } = require('../../core/lib/validate'); // 500: câu chung, không lộ chi tiết CSDL
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));
const { recomputeOrder } = require('./orderRecompute');
const { stageScope, canAssign, assertTask, assertStage, assertStageChanges, NEEDS_WORKER_SQL } = require('../../core/lib/stageScope');
const { assertHeld, assertFree, keepNewRolls } = require('../../core/lib/orderLock');
const { workNote } = require('./workNote');
const { machineBlockMessage } = require('./scheduleService');
const { actualCapMessage, lastTaskNo, saveLastTaskNo } = require('./rollTaskService'); // dùng chung với cân cuộn (luật 10)

// L59: SL thực / SL phế của một lần phải là số ≥ 0 (rỗng/null = chưa nhập → bỏ qua).
// Số âm làm backflush trừ kho (delta âm), lách được trần 150% và làm sai báo cáo phế/KPI.
// Trả về thông báo lỗi, hoặc null nếu hợp lệ.
function invalidTaskQty(t, prefix = '') {
  for (const [k, label] of [['actual_qty', 'SL thực'], ['scrap_qty', 'SL phế']]) {
    const v = t[k];
    if (v === undefined || v === null || v === '') continue;
    const e = qtyError(v, { label, allowZero: true });
    if (e) return `${prefix}${e}`;
  }
  return null;
}

// Ràng buộc cấu trúc lệnh (§3.3), xét CẢ danh sách loại của SP (1 SP có thể vừa TP vừa BTP):
//  - SP chỉ là Bán thành phẩm (không có loại TP) → không được có Cắt.
//  - SP chỉ là Thành phẩm (không có loại BTP)   → có Thổi thì phải có Cắt (không được chỉ Thổi).
//  - SP vừa TP vừa BTP → cho phép cả "chỉ Thổi" (bán cuộn) lẫn "Thổi + Cắt" (bao bì).
// Mặc định tạo Thổi + Cắt; thừa công đoạn nào người dùng xóa. Trả về thông báo lỗi, hoặc null nếu hợp lệ.
function orderStructureError(productType, stages, productTypes) {
  const types = (Array.isArray(productTypes) && productTypes.length) ? productTypes : (productType ? [productType] : []);
  const isTP = types.includes('Thành phẩm');
  const isBTP = types.includes('Bán thành phẩm');
  const hasCut = stages.includes('Cắt');
  const hasBlow = stages.includes('Thổi');
  if (isBTP && !isTP && hasCut) return 'Sản phẩm này chỉ là Bán thành phẩm (cuộn) — hãy xóa công đoạn Cắt (chỉ cần Thổi).';
  // Thành phẩm chưa có Cắt: KHÔNG chặn khi lưu (thổi hôm nay, mai mới thêm lần cắt) —
  // recomputeOrder giữ lệnh ở "Đang sản xuất" cho tới khi Cắt đủ (xem finalStageOf).
  return null;
}


// GET /api/production-orders/:id/tasks
exports.getTasks = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyTasksOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const { rows } = await db.query(`
      SELECT t.*, m.name AS machine_name, m.factory AS machine_factory
      FROM production_tasks t LEFT JOIN machines m ON m.id = t.machine_id
      WHERE t.production_order_id = $1 ORDER BY t.seq`, [req.params.id]);
    const { stages } = await stageScope(req); // other_stage: việc của đội khác — màn hình ẩn, vẫn gửi để lưu phân công không mất dòng
    res.json({ data: rows.map((r) => ({ ...r, other_stage: !!stages && !stages.includes(r.stage) })) });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy phân công' }); }
};

// GET /api/production/execution — danh sách công việc cho công nhân/đội thực thi
exports.executionTasks = async (req, res) => {
  try {
    // M05: không liệt kê lô của lệnh đã Hủy ở màn Thực thi (cập nhật lô của lệnh hủy cũng bị chặn ở updateTask)
    const where = ['po.is_deleted = FALSE', `po.status <> 'Đã hủy'`]; const params = []; let i = 1;
    const { team, worker, status, q } = req.query;
    if (team)   { where.push(`t.assigned_team = $${i++}`); params.push(team); }
    if (worker) { where.push(`t.assigned_worker = $${i++}`); params.push(worker); }
    if (status) { where.push(`t.status = $${i++}`); params.push(status); }
    const { stages } = await stageScope(req);
    if (stages) { where.push(`t.stage = ANY($${i++})`); params.push(stages); }
    if (q)      { where.push(`(po.order_code ILIKE $${i} OR p.product_name ILIKE $${i} OR p.product_code ILIKE $${i})`); params.push(`%${q}%`); i++; }
    // S1-21: lọc phạm vi nhà máy. Gọi SAU khi mọi bộ lọc đã push để $n không lệch.
    where.push(`(${await taskScopeCond(req, params)})`);
    const { rows } = await db.query(`
      SELECT t.id, t.task_code, t.stage, t.quantity, t.actual_qty, t.scrap_qty, t.status, t.shift,
             t.planned_date, t.planned_end_date, t.assigned_team, t.assigned_worker, t.assigned_worker_id, -- blow_pending: còn dòng Thổi chưa xong → tablet khóa việc Cắt (chốt 2026-12-17)
             EXISTS (SELECT 1 FROM production_tasks b WHERE b.production_order_id = t.production_order_id AND b.stage = 'Thổi' AND b.status NOT IN ('Hoàn thành','Đã hủy')) AS blow_pending, -- roll_qty: tổng kg cuộn đã ghi từ dòng việc này
             (SELECT COALESCE(SUM(r.actual_qty), 0) FROM production_tasks r
               WHERE r.production_order_id = t.production_order_id AND r.note = 'Cuộn ghi trên mobile — việc ' || t.task_code) AS roll_qty,
             ${NEEDS_WORKER_SQL} AS needs_worker, m.name AS machine_name,
             po.id AS production_order_id, po.order_code, po.due_date, po.unit,
             po.attr_color, po.attr_size, po.attr_thickness, po.specs, po.priority,
             p.product_code, p.product_name,
             c.name AS customer_name, c.phone AS customer_phone,
             so.order_code AS sales_order_code, po.note AS order_note,
             COALESCE(po.material_type, so.material_type) AS material_type,
             so.note AS sales_order_note,
             COALESCE(po.mix_ratio, so.mix_ratio) AS mix_ratio
      FROM production_tasks t
      JOIN production_orders po ON po.id = t.production_order_id
      JOIN products p ON p.id = po.product_id
      LEFT JOIN machines m ON m.id = t.machine_id
      LEFT JOIN customers c ON c.id = po.customer_id
      LEFT JOIN sales_orders so ON so.id = po.sales_order_id
      WHERE ${where.join(' AND ')}
      ORDER BY (t.status IN ('Hoàn thành','Đã hủy')) ASC, CASE WHEN po.priority = 'Cao' THEN 1 WHEN po.priority = 'Trung bình' THEN 2 ELSE 3 END, po.due_date NULLS LAST, t.planned_date NULLS LAST`, params);
    const can_reassign = await canAssign(req);
    res.json({ data: rows.map((r) => ({ ...r, can_reassign, work_note: workNote(r.order_note) })) }); // work_note: app hiện cho người thực thi
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy công việc sản xuất' }); }
};

// GET /api/production/task-by-code/:code — tra lô theo mã (cho quét QR)
exports.getTaskByCode = async (req, res) => {
  try {
    const codeParams = [req.params.code];
    const codeScope = await taskScopeCond(req, codeParams);   // S1-21
    const { rows } = await db.query(`
      SELECT t.*, m.name AS machine_name,
             po.order_code, po.quantity AS order_quantity, po.attr_color, po.attr_size, po.attr_thickness, po.unit,
             p.product_name, c.name AS customer_name, so.order_code AS sales_order_code
      FROM production_tasks t
      JOIN production_orders po ON po.id = t.production_order_id
      JOIN products p ON p.id = po.product_id
      LEFT JOIN machines m ON m.id = t.machine_id
      LEFT JOIN customers c ON c.id = po.customer_id
      LEFT JOIN sales_orders so ON so.id = po.sales_order_id
      WHERE t.task_code = $1 AND (${codeScope}) LIMIT 1`, codeParams);
    // Lô của lệnh NGOÀI phạm vi trả CÙNG câu với lô không tồn tại — không tiết lộ lô đó có thật.
    if (!rows.length) return res.status(404).json({ message: 'Không tìm thấy lô: ' + req.params.code });
    await assertStage(req, rows[0].stage);
    res.json(rows[0]);
  } catch (err) { if (gateErrorResponse(res, err)) return; console.error(err); res.status(500).json({ message: 'Lỗi khi tra lô' }); }
};

// PUT /api/production/tasks/:taskId — cập nhật 1 lô (trạng thái/sản lượng thực/phế) + tính lại lệnh
exports.updateTask = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const b = req.body;
    const taskId = req.params.taskId;
    const badQty = invalidTaskQty(b);
    if (badQty) return res.status(400).json({ message: badQty });
    // 8c: CHỈ màn chi tiết lệnh (completeTasks/saveTasks) mới ghi SL thực & hoàn thành.
    // Đường này chỉ cho đổi trạng thái vận hành (Đang sản xuất / Dừng sản xuất / Chờ).
    if (b.status === 'Hoàn thành') {
      return res.status(400).json({ message: 'Hãy hoàn thành dòng phân công ở màn chi tiết lệnh (nút "Hoàn thành"), không qua màn này.' });
    }
    if (b.actual_qty !== undefined) {
      return res.status(400).json({ message: 'SL thực chỉ được ghi ở màn chi tiết lệnh.' });
    }
    const cols = [], vals = []; let i = 1;
    const add = (c, v) => { cols.push(`${c} = $${i++}`); vals.push(v); };
    if (b.status !== undefined) add('status', b.status);
    if (b.scrap_qty !== undefined) add('scrap_qty', b.scrap_qty || 0);
    if (!cols.length) return res.status(400).json({ message: 'Không có trường để cập nhật' });
    await client.query('BEGIN');
    // Khoá dòng lệnh để không chạy song song với sửa lệnh / lưu phân công.
    const own = (await client.query(
      `SELECT po.id, po.order_code, po.nvl_strict, po.status AS po_status, po.close_reason, t.status AS task_status, t.stage, t.assigned_worker, t.assigned_worker_id
       FROM production_tasks t JOIN production_orders po ON po.id = t.production_order_id
       WHERE t.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [taskId])).rows[0];
    if (!own) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lô' }); }
    await assertTask(req, own);
    await assertFree(client, req, own.id);
    if (own.po_status === 'Đã hủy') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Lệnh sản xuất đã Hủy — không cập nhật lô được.' });
    }
    // Dòng ĐÃ Hoàn thành thì bất biến (khóa toàn bộ) — không đổi trạng thái qua đường này.
    if (own.task_status === 'Hoàn thành') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Dòng đã Hoàn thành — đã khóa. Admin có thể "Hủy hoàn thành" ở màn chi tiết lệnh nếu cần sửa.' });
    }
    if (RUN_TASK_STATUSES.has(b.status)) assertNotClosed(own);
    if (RUN_TASK_STATUSES.has(b.status) && b.status !== own.task_status) await assertCanRun(client, { ...own, status: own.po_status }); // QT2 + spec 10.11 (web + mobile)
    const r = await client.query(`UPDATE production_tasks SET ${cols.join(', ')} WHERE id = $${i} RETURNING production_order_id`, [...vals, req.params.taskId]);
    if (!r.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lô' }); }
    const result = await recomputeOrder(client, r.rows[0].production_order_id);
    await client.query('COMMIT');
    res.json({ message: 'Đã cập nhật lô', ...result });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return;
    console.error(err); res.status(500).json({ message: clientMessage(err, 'Lỗi khi cập nhật lô') });
  }
  finally { client.release(); }
};

// PUT /api/production-orders/:id/tasks — lưu toàn bộ phân công (thay thế)
exports.saveTasks = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    // M40: khoá lệnh (FOR UPDATE) ngay đầu transaction → 2 lần bấm "Lưu" cùng lúc chạy LẦN LƯỢT.
    // Trước đây đọc không khoá: cả hai cùng thấy posted_qty = 0 → nhập kho 2 lần (TP 2000 thay vì 1000)
    // và DELETE+INSERT chồng nhau → nhân đôi các lần phân công.
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const po = (await client.query(
      `SELECT po.id, po.nvl_strict, po.order_code, po.quantity, po.status, p.product_type, p.product_types
       FROM production_orders po JOIN products p ON p.id = po.product_id
       WHERE po.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');
    await assertHeld(client, req, poId);
    if (po.status === 'Đã hủy') return bail(400, `Lệnh đã Hủy — không thể sửa phân công.`);
    const tasks = Array.isArray(req.body.tasks) ? req.body.tasks.filter(t => t && t.stage) : [];
    for (const [idx, t] of tasks.entries()) {
      // Chỉ có công đoạn Thổi / Cắt (mã cuộn _1_ / _2_); công đoạn lạ → 400 thay vì lỗi 500 khi cấp mã cuộn
      if (!rollsLib.STAGE_NO[t.stage]) return bail(400, `Lần ${idx + 1}: công đoạn "${t.stage}" không hợp lệ — chỉ có Thổi hoặc Cắt.`);
      const badQty = invalidTaskQty(t, `Lần ${idx + 1} (${t.stage}): `);
      if (badQty) return bail(400, badQty);
    }

    // §3.4: DÒNG ĐÃ HOÀN THÀNH LÀ BẤT BIẾN. Lấy bản ghi cũ đầy đủ để giữ nguyên các dòng đã hoàn thành.
    // Kiểm tra BẤT BIẾN trước ràng buộc cấu trúc/150% để thông báo đúng việc "không xóa dòng đã hoàn thành".
    const prevRows = (await client.query(
      `SELECT task_code, stage, quantity, actual_qty, scrap_qty, machine_id, shift, planned_date,
              planned_end_date, assigned_team, assigned_worker, status, seq, note, assigned_worker_id, posted_qty, output_product_id, roll_code, source
       FROM production_tasks WHERE production_order_id = $1`, [poId])).rows;
    keepNewRolls(prevRows, tasks); // cuộn app vừa ghi trong lúc web đang sửa: giữ lại
    const doneByCode = new Map(prevRows.filter(r => r.status === 'Hoàn thành').map(r => [r.task_code, r]));
    let maxSuffix = await lastTaskNo(client, poId, prevRows); // mã dòng chỉ tăng — số đã xóa không cấp lại

    const incomingCodes = new Set(tasks.filter((t) => t.task_code).map((t) => t.task_code));
    // Cân cuộn (T3): cuộn từ cân có thể được thêm SAU khi màn hình đã tải → vắng khỏi payload không có nghĩa là
    // người dùng muốn xóa. Chỉ xóa cuộn cân mà client ĐÃ THẤY (known_codes). Client cũ không gửi known_codes
    // → giữ mọi cuộn cân vắng mặt. Cuộn được giữ vẫn tính vào trần 150%.
    const knownCodes = new Set(Array.isArray(req.body.known_codes) ? req.body.known_codes : []);
    const keptScaleRows = prevRows.filter((r) => r.source === 'scale' && r.status !== 'Hoàn thành'
      && !incomingCodes.has(r.task_code) && !knownCodes.has(r.task_code));
    await assertStageChanges(client, req, prevRows.filter((r) => !keptScaleRows.includes(r)), tasks); // cuộn cân được giữ không phải là "xóa"
    // Dòng đã hoàn thành không được xóa (phải còn trong payload).
    const removedDone = [...doneByCode.keys()].filter((code) => !incomingCodes.has(code));
    if (removedDone.length) {
      return bail(400, `Không thể xóa dòng đã Hoàn thành (đã khóa): ${removedDone.join(', ')}. Nhờ Admin "Hủy hoàn thành" trước nếu cần.`);
    }
    // Dòng mới không được tự đặt trạng thái "Hoàn thành" qua lưu phân công (phải dùng nút Hoàn thành).
    const illegalDone = tasks.find((t) => t.status === 'Hoàn thành' && !doneByCode.has(t.task_code));
    if (illegalDone) {
      return bail(400, `Dùng nút "Hoàn thành" để hoàn thành dòng ${illegalDone.stage} — không đặt trạng thái Hoàn thành khi lưu phân công.`);
    }
    // Lệnh mới chưa xuất NVL → không thêm dòng Thổi/Cắt mới (chưa có NVL thì chưa xếp việc).
    // Dòng tạo sẵn khi lập lệnh vẫn sửa được; chặn ghi SL thật vẫn ở QT3 bên dưới + recordRolls.
    const prevCodes = new Set(prevRows.map((r) => r.task_code));
    if (isNewFlow(po) && tasks.some((t) => !t.task_code || !prevCodes.has(t.task_code)) && !(await hasIssuedMaterials(client, po))) {
      return bail(400, `Lệnh ${po.order_code} chưa xuất NVL nên chưa thêm dòng Thổi/Cắt được. `
        + "Vào mục 'Nguyên vật liệu cần cung cấp' → bấm 'Yêu cầu NVL' trước, rồi mới phân công thêm.");
    }
    // QT2: dòng mới / dòng đổi sang trạng thái chạy → lệnh mới phải đã xuất NVL (dòng đang chạy sẵn giữ nguyên thì không xét)
    const prevStatus = new Map(prevRows.map((r) => [r.task_code, r.status]));
    if (tasks.some((t) => !doneByCode.has(t.task_code) && RUN_TASK_STATUSES.has(t.status) && prevStatus.get(t.task_code) !== t.status)) {
      await assertCanRun(client, po);
    }
    // QT3: ghi / đổi SL thực của dòng chưa hoàn thành → lệnh mới phải "Đang sản xuất" và còn NVL đã xuất
    const prevAct = new Map(prevRows.map((r) => [r.task_code, r.actual_qty == null ? null : Number(r.actual_qty)]));
    const actOf = (t) => (t.actual_qty === '' || t.actual_qty == null ? null : Number(t.actual_qty));
    if (tasks.some((t) => !doneByCode.has(t.task_code) && actOf(t) != null && actOf(t) !== (prevAct.get(t.task_code) ?? null))) {
      await assertCanRecordOutput(client, po);
    }

    // §3.3: ràng buộc cấu trúc công đoạn theo loại sản phẩm
    const structErr = orderStructureError(po.product_type, tasks.map(t => t.stage), po.product_types);
    if (structErr) return bail(400, structErr);

    // Ràng buộc 150% (đồng bộ với frontend, chặn cả khi gọi API trực tiếp):
    const cap = Number(po.quantity) * 1.5;
    const badPlan = tasks.find(t => (Number(t.quantity) || 0) > cap + 1e-6);
    if (badPlan) return bail(400, `Sản lượng một lần (${badPlan.stage} ${Number(badPlan.quantity)}) vượt quá 150% SL cần sản xuất (${po.quantity} → tối đa ${cap}).`);
    const actByStage = {};
    [...tasks, ...keptScaleRows].forEach(t => { actByStage[t.stage] = (actByStage[t.stage] || 0) + (Number(t.actual_qty) || 0); });
    const badAct = actualCapMessage(po.quantity, actByStage);
    if (badAct) return bail(400, badAct);

    // E2: máy "Bảo trì" không được phân công cho dòng mới / dòng đổi máy (dòng cũ giữ nguyên máy thì bỏ qua)
    const prevMachine = new Map(prevRows.map((r) => [r.task_code, r.machine_id]));
    const newMachines = tasks.filter((t) => !doneByCode.has(t.task_code) && t.machine_id && prevMachine.get(t.task_code) !== t.machine_id)
      .map((t) => t.machine_id);
    const mBlocked = await machineBlockMessage(client, newMachines);
    if (mBlocked) return bail(400, mBlocked);

    // E4: UPSERT theo task_code — GIỮ NGUYÊN id của dòng còn giữ (app mobile / màn ghi phế trỏ theo id).
    // Trước đây DELETE hết rồi INSERT lại → id đổi → PUT /production/tasks/<id cũ> 404.
    const keepCodes = new Set();
    for (const t of tasks) if (t.task_code && prevMachine.has(t.task_code)) keepCodes.add(t.task_code);
    for (const r of keptScaleRows) keepCodes.add(r.task_code);
    await client.query(
      `DELETE FROM production_tasks WHERE production_order_id = $1 AND task_code <> ALL($2::text[])`, [poId, [...keepCodes]]);
    const used = new Set(); // 1 task_code chỉ cập nhật 1 lần (payload lỡ gửi trùng mã → dòng sau thành dòng mới)
    let n = 1;
    for (const t of tasks) {
      const done = t.task_code && doneByCode.get(t.task_code);
      if (done && !used.has(done.task_code)) {
        // Giữ NGUYÊN bản ghi cũ của dòng đã hoàn thành (bỏ qua mọi sửa đổi từ payload) — chỉ cập nhật thứ tự.
        used.add(done.task_code);
        await client.query(`UPDATE production_tasks SET seq = $3 WHERE production_order_id = $1 AND task_code = $2`, [poId, done.task_code, n]);
        n++;
        continue;
      }
      const plan = Number(t.quantity) || 0;
      const act = t.actual_qty === '' || t.actual_qty == null ? null : Number(t.actual_qty);
      let st = t.status || 'Chờ';
      if (st === 'Hoàn thành') st = 'Đang sản xuất'; // an toàn: không bao giờ hoàn thành qua đường này
      // Dòng đã có (task_code trùng, chưa hoàn thành) → cập nhật tại chỗ; dòng mới → mã mới. Chưa hoàn thành ⇒ posted_qty = 0.
      const isPrev = t.task_code && keepCodes.has(t.task_code) && !used.has(t.task_code);
      const code = isPrev ? t.task_code : `${po.order_code}-${++maxSuffix}`;
      used.add(code);
      // TỒN THEO CUỘN: mã cuộn do SERVER cấp (bỏ qua roll_code client gửi). Dòng cũ giữ mã; dòng mới / đổi công đoạn → mã mới.
      const prev = isPrev ? prevRows.find((r) => r.task_code === code) : null;
      const rollCode = prev && prev.stage === t.stage ? prev.roll_code : await allocRollCode(client, poId, t.stage);
      const vals = [poId, code, t.stage, plan,
        act, t.scrap_qty || 0,
        t.machine_id || null, t.shift || null,
        t.planned_date || null, t.planned_end_date || t.planned_date || null,
        t.assigned_team || null, t.assigned_worker || null, st, n, t.note || null, t.assigned_worker_id || null,
        t.output_product_id || null, rollCode];
      if (isPrev) {
        await client.query(`
          UPDATE production_tasks SET stage=$3, quantity=$4, actual_qty=$5, scrap_qty=$6, machine_id=$7, shift=$8,
                 planned_date=$9, planned_end_date=$10, assigned_team=$11, assigned_worker=$12, status=$13, seq=$14,
                 note=$15, assigned_worker_id=$16, posted_qty=0, output_product_id=$17, roll_code=$18, updated_at=now()
           WHERE production_order_id = $1 AND task_code = $2`, vals);
      } else {
        await client.query(`
          INSERT INTO production_tasks
            (production_order_id, task_code, stage, quantity, actual_qty, scrap_qty, machine_id, shift, planned_date, planned_end_date, assigned_team, assigned_worker, status, seq, note, assigned_worker_id, posted_qty, output_product_id, roll_code)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,$17,$18)`, vals);
      }
      n++;
    }
    for (const r of keptScaleRows) { // cuộn cân được giữ xếp sau các dòng trong payload
      await client.query(`UPDATE production_tasks SET seq = $3 WHERE production_order_id = $1 AND task_code = $2`, [poId, r.task_code, n++]);
    }
    await saveLastTaskNo(client, poId, maxSuffix);
    await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.json({ message: 'Đã lưu phân công', count: tasks.length });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: clientMessage(err, 'Lỗi khi lưu phân công') });
  } finally { client.release(); }
};
