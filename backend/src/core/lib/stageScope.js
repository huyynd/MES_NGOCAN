// Phân quyền theo CÔNG ĐOẠN (docs/specs/phan-quyen-cong-doan.md). Một định nghĩa dùng chung cho sản xuất + nhân sự:
//  - công đoạn của một người = org_units.stage của tổ đang ở (NULL = không giới hạn);
//  - "còn việc" = dòng phân công chưa xong của lệnh chưa đóng (OPEN_WORK_SQL).
const db = require('../db');
const { STAGE_NO } = require('./rolls');
const { requirePerm, hasAppPerm } = require('../requireAuth');
const { GateError } = require('./gateError');

const STAGES = Object.keys(STAGE_NO);
const stageError = (status, message) => Object.assign(new GateError(message), { status });

// Dòng việc t thuộc về nhân viên e: theo id, dòng cũ chưa có id thì theo tên
const OWNS_TASK_SQL = `(t.assigned_worker_id = e.id
  OR (t.assigned_worker_id IS NULL AND lower(trim(t.assigned_worker)) = lower(trim(e.name))))`;
const OPEN_WORK_SQL = `t.status NOT IN ('Hoàn thành', 'Đã hủy') AND po.is_deleted = FALSE AND po.status NOT IN ('Hoàn thành', 'Đã hủy')`;
/** Việc chưa giao, hoặc người đang giao không thuộc tổ của công đoạn này → tổ trưởng cần giao lại. */
const NEEDS_WORKER_SQL = `NOT EXISTS (SELECT 1 FROM employees e JOIN org_units u ON u.id = e.org_unit_id
  WHERE u.stage = t.stage AND e.is_deleted = FALSE AND ${OWNS_TASK_SQL})`;

/** Phạm vi của người đăng nhập: { stages: null (không giới hạn) | [..], leaderUnitIds: [..] }. */
async function stageScope(req) {
  if (req.user?.is_admin) return { stages: null, leaderUnitIds: [] };
  if (req.stageScope) return req.stageScope;
  const { rows } = await db.query(
    `SELECT u.id, u.stage, TRUE AS leads FROM org_unit_managers m JOIN org_units u ON u.id = m.org_unit_id
      WHERE m.user_id = $1 AND u.kind = 'TO' AND u.is_deleted = FALSE AND u.status = 'Hoạt động' AND u.stage IS NOT NULL
     UNION ALL
     SELECT u.id, u.stage, FALSE FROM employees e JOIN org_units u ON u.id = e.org_unit_id
      WHERE e.user_id = $1 AND e.is_deleted = FALSE AND u.is_deleted = FALSE AND u.stage IS NOT NULL`, [req.user?.id]);
  const lead = rows.filter((r) => r.leads);
  const base = lead.length ? lead : rows; // tổ trưởng: theo tổ mình quản lý
  req.stageScope = { stages: base.length ? [...new Set(base.map((r) => r.stage))] : null, leaderUnitIds: lead.map((r) => r.id) };
  return req.stageScope;
}

/** Ném 403 nếu người đăng nhập bị giới hạn mà có công đoạn nằm ngoài phạm vi. */
async function assertStage(req, ...stages) {
  const { stages: mine } = await stageScope(req);
  const out = mine && stages.find((s) => !mine.includes(s));
  if (out) throw stageError(403, `Bạn thuộc công đoạn ${mine.join(', ')} — không xem / thao tác được việc ${out}.`);
}

// Cùng nhóm app mà requirePerm('production:edit') chấp nhận
const EDIT_APPS = ['production', 'planning', 'workschedule', 'work_schedules', 'execution', 'orderstatus', 'prod_output'];
/** Được phân công (đổi người, đổi máy, xếp lịch): tổ trưởng; admin; người không gắn đội có quyền sửa sản xuất. Công nhân trong đội: không. */
async function canAssign(req) {
  const { stages, leaderUnitIds } = await stageScope(req);
  return !!leaderUnitIds.length || (!stages && EDIT_APPS.some((a) => hasAppPerm(req, a, 'edit')));
}
/** Middleware của canAssign cho các route phân công. */
const requireAssign = async (req, res, next) => {
  try {
    const { stages, leaderUnitIds } = await stageScope(req);
    if (leaderUnitIds.length) return next();
    if (stages) return res.status(403).json({ message: 'Chỉ tổ trưởng mới đổi người, đổi máy hoặc xếp lịch được.' });
    return requirePerm('production:edit')(req, res, next);
  } catch (err) { return next(err); }
};

const ASSIGN_FIELDS = ['stage', 'quantity', 'machine_id', 'shift', 'planned_date', 'planned_end_date', 'assigned_team', 'assigned_worker', 'assigned_worker_id', 'output_product_id'];
/** Như assertStage; phiên công nhân trên máy chung (req.stationWorker) thì việc phải đang giao cho chính người đó. */
async function assertTask(req, row) {
  await assertStage(req, row.stage);
  const me = req.stationWorker;
  if (!me) return;
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const mine = row.assigned_worker_id ? row.assigned_worker_id === me.id : same(row.assigned_worker, me.name);
  if (!mine) throw stageError(403, 'Việc này không giao cho bạn — hãy tải lại danh sách việc.');
}
/** Hoàn thành / kết thúc việc: công nhân trong đội không được (chủ dự án chốt 2026-12-29). */
async function assertCanFinish(req) {
  const { stages, leaderUnitIds } = await stageScope(req);
  if (stages && !leaderUnitIds.length) throw stageError(403, 'Chỉ tổ trưởng mới bấm Hoàn thành được — hãy báo tổ trưởng.');
}

const FIELDS = ['stage', 'quantity', 'actual_qty', 'scrap_qty', 'machine_id', 'shift', 'planned_date', 'planned_end_date',
  'assigned_team', 'assigned_worker', 'assigned_worker_id', 'status', 'note', 'output_product_id'];
const NUM = new Set(['quantity', 'actual_qty', 'scrap_qty']);
const dayOf = (v) => {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const s = String(v);
  return s.includes('T') ? dayOf(new Date(s)) : s.slice(0, 10);
};
const norm = (k, v) => {
  if (v === '' || v == null) return k === 'scrap_qty' ? 0 : null;
  if (NUM.has(k)) return Number(v);
  return k.startsWith('planned_') ? dayOf(v) : String(v);
};

/** Lưu phân công cả lệnh: người bị giới hạn không được thêm / xóa / sửa dòng của công đoạn khác; công nhân chỉ ghi kết quả, không đổi phân công. */
async function assertOnlyOwnStageChanged(req, prevRows, tasks) {
  const { stages: mine, leaderUnitIds } = await stageScope(req);
  if (!mine) return;
  const leaderOnly = () => { if (!leaderUnitIds.length) throw stageError(403, 'Chỉ tổ trưởng mới đổi được phân công (người, máy, ngày, số lượng, thêm / xóa dòng).'); };
  const prev = new Map(prevRows.map((r) => [r.task_code, r]));
  const sent = new Set(tasks.map((t) => t.task_code).filter(Boolean));
  for (const r of prevRows) if (!sent.has(r.task_code)) { await assertStage(req, r.stage); leaderOnly(); }
  for (const t of tasks) {
    const p = prev.get(t.task_code);
    if (!p) { await assertStage(req, t.stage); leaderOnly(); continue; }
    if (FIELDS.some((k) => norm(k, t[k]) !== norm(k, p[k]))) await assertStage(req, p.stage, t.stage);
    if (ASSIGN_FIELDS.some((k) => norm(k, t[k]) !== norm(k, p[k]))) leaderOnly();
  }
}

/**
 * Chặn giao việc cho người của tổ công đoạn khác. items: [{ stage, worker_id, worker }].
 * Khóa FOR SHARE nhân viên → không chạy song song với chuyển tổ. Người chưa xếp tổ có công đoạn: chưa chặn.
 */
async function assertWorkersMatchStage(client, items) {
  const list = items.filter((x) => x.worker_id || String(x.worker || '').trim());
  if (!list.length) return;
  const key = (s) => String(s || '').trim().toLowerCase();
  const { rows } = await client.query(
    `SELECT e.id::text AS id, e.name, u.stage FROM employees e LEFT JOIN org_units u ON u.id = e.org_unit_id
      WHERE e.is_deleted = FALSE AND (e.id::text = ANY($1::text[]) OR lower(trim(e.name)) = ANY($2::text[]))
      ORDER BY e.id FOR SHARE OF e`,
    [list.map((x) => x.worker_id).filter(Boolean).map(String), list.filter((x) => !x.worker_id).map((x) => key(x.worker))]);
  for (const x of list) {
    const hit = rows.filter((e) => (x.worker_id ? e.id === String(x.worker_id) : key(e.name) === key(x.worker)));
    if (hit.length && hit.every((e) => e.stage && e.stage !== x.stage)) {
      throw stageError(400, `${hit[0].name} thuộc tổ ${hit[0].stage} — không giao việc ${x.stage} được. Hãy chọn người của tổ ${x.stage}.`);
    }
  }
}

/** Các chốt theo đội của "Lưu phân công". Chỉ kiểm người ở dòng mới / đổi người / đổi công đoạn — dòng cũ đang giao chéo vẫn lưu được. */
async function assertStageChanges(client, req, prevRows, tasks) {
  await assertOnlyOwnStageChanged(req, prevRows, tasks);
  const prevOf = new Map(prevRows.map((r) => [r.task_code, r]));
  await assertWorkersMatchStage(client, tasks.filter((t) => {
    const p = prevOf.get(t.task_code);
    return !p || p.stage !== t.stage || (p.assigned_worker_id || '') !== (t.assigned_worker_id || '') || (p.assigned_worker || '') !== (t.assigned_worker || '');
  }).map((t) => ({ stage: t.stage, worker_id: t.assigned_worker_id, worker: t.assigned_worker })));
}

/**
 * Trước khi đưa nhân viên sang công đoạn toStage (null = rời tổ): ai đang ở tổ có công đoạn KHÁC mà còn việc → trả câu lỗi.
 * Gọi trong transaction, trước khi UPDATE employees.
 */
async function openWorkError(client, employeeIds, toStage) {
  if (!employeeIds.length) return null;
  await client.query('SELECT 1 FROM employees WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [employeeIds]);
  const { rows } = await client.query(
    `SELECT e.name, count(*)::int AS n, array_agg(DISTINCT po.order_code ORDER BY po.order_code) AS orders
       FROM employees e JOIN org_units u ON u.id = e.org_unit_id
       JOIN production_tasks t ON ${OWNS_TASK_SQL}
       JOIN production_orders po ON po.id = t.production_order_id
      WHERE e.id = ANY($1::uuid[]) AND u.stage IS NOT NULL AND u.stage IS DISTINCT FROM $2::text AND ${OPEN_WORK_SQL}
      GROUP BY e.id, e.name ORDER BY e.name`, [employeeIds, toStage || null]);
  if (!rows.length) return null;
  const who = rows.map((r) => `${r.name.trim()} còn ${r.n} việc (${r.orders.slice(0, 5).join(', ')}${r.orders.length > 5 ? '…' : ''})`).join('; ');
  return `Chưa chuyển được: ${who}. Hãy làm xong hoặc giao lại cho người khác trước.`;
}

/** Nhà máy của người mới vào tổ = nhà máy đa số người đang ở tổ (tổ chưa có ai thì giữ nguyên). Gọi TRƯỚC khi chuyển. */
async function unitFactory(client, unitId) {
  return (await client.query(
    `SELECT e.factory FROM employees e JOIN org_units u ON u.id = e.org_unit_id
      WHERE u.id = $1 AND u.stage IS NOT NULL AND e.is_deleted = FALSE AND e.factory IS NOT NULL
      GROUP BY e.factory ORDER BY count(*) DESC, e.factory LIMIT 1`, [unitId])).rows[0]?.factory || null;
}

module.exports = { STAGES, NEEDS_WORKER_SQL, OWNS_TASK_SQL, assertTask, assertCanFinish, stageError, stageScope, canAssign, requireAssign, assertStage, assertStageChanges, assertWorkersMatchStage, openWorkError, unitFactory };
