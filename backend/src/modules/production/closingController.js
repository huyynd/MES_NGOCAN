// backend/src/modules/production/closingController.js
// CHỐT & ĐÓNG LỆNH SẢN XUẤT CUỐI THÁNG (spec 2026-12-01, R3 + R4 + R5 — Đội B).
//
// Phân loại quyền / khoảng ngày (quyết định 9 — backend kiểm lại, KHÔNG tin client):
//   • Quyền close_period + TRONG khoảng ngày: danh sách chốt, lưu kết quả duyệt, close-preview, Đóng.
//   • CHỈ quyền close_period (ngày nào cũng được): "Hủy hoàn thành" cấp lệnh, xem lịch sử đợt chốt.
//   • Hao hụt NVL vượt ngưỡng khi đóng: thêm quyền approve_material_loss, thiếu → 403.
//
// Tồn kho: luồng đóng lệnh KHÔNG gọi applyStock. Ngoại lệ duy nhất là phiếu trả NVL (postReturn → applyStock),
// và chỉ chạy ở POST /close — tức SAU khi người dùng xác nhận số thực trả. close-preview chỉ đọc.

const db = require('../../core/db');
const { hasAppPerm } = require('../../core/requireAuth');
const { userName } = require('../../core/requestContext');
const { getDataScope } = require('../../core/dataScope');
const { getAppSettings } = require('../../core/lib/settings');
const { moneyNoteFilter } = require('../../core/lib/money');
const { finalStageSql } = require('../../core/lib/finalStage');
const { qtyError, roundQty } = require('../../core/lib/qty');
const { clientMessage } = require('../../core/lib/validate');
const { stockErrorResponse } = require('../../core/lib/stock');
const { orderSources, remaining, postReturn, syncPendingSlip } = require('../../core/lib/materialReturns');
const {
  assertCloseWindow, closeWindowOpen, closeWindowErrorResponse,
  currentPeriodMonth, ensurePeriod, upsertReview, deleteReviewCurrentMonth, logClosing,
} = require('../../core/lib/monthClose');
const {
  EPS, RUN_TASK_STATUSES, computeConsumption, getIssuedState, producedQtyLastStage, canComplete,
} = require('./materialGate');
const { assertFree } = require('../../core/lib/orderLock');
const { gateErrorResponse } = require('../../core/lib/gateError');
const production = require('./productionController');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLOSE_REASONS = ['du_dung_sai', 'khach_khong_lay', 'khac'];
// Chủ dự án chốt 2026-12-01: CHỈ còn một thao tác là "Đóng". Không đóng = còn làm tiếp,
// nên 'lam_tiep' / 'cho' không còn dùng (CHECK ở DB vẫn cho, để dữ liệu cũ không vỡ).
const DECISIONS = ['dong'];
const OPEN_PO_STATUSES = ['Hoàn thành', 'Đã hủy']; // phạm vi chốt = NOT IN tập này
const vi = (n) => Number(Number(n).toFixed(3)).toLocaleString('vi-VN');

const NO_PERM = 'Bạn không có quyền thực hiện thao tác này';
const NEED_LOSS_APPROVAL = 'Cần người có quyền duyệt hao hụt NVL thực hiện bước này';

/** Cổng quyền close_period. Trả true nếu đã trả lời 403 (người gọi return ngay). */
function denyNoPerm(req, res) {
  if (hasAppPerm(req, 'production', 'close_period')) return false;
  res.status(403).json({ message: NO_PERM });
  return true;
}

// ───────────────────────── R3 + R4: bộ lọc "Chốt cuối tháng" ─────────────────────────

/**
 * GET /api/production/closing/orders — danh sách lệnh trong phạm vi chốt + N.
 * Phạm vi (spec R3): MỌI lệnh chưa "Hoàn thành" / "Đã hủy" — không lọc ngày tạo, không lọc số ngày không hoạt động.
 */
exports.listOrders = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  try {
    const win = await closeWindowOpen(db);
    if (!win.open) return res.status(400).json({ message: closedWindowMessage(win), window: win });

    const { customer_id, status, ratio, decision, q } = req.query;
    const where = [`po.is_deleted = FALSE`, `po.status <> ALL($1::text[])`];
    const params = [OPEN_PO_STATUSES]; let i = 2;
    if (status)      { where.push(`po.status = $${i++}`); params.push(status); }
    if (customer_id) { where.push(`po.customer_id = $${i++}`); params.push(customer_id); }
    if (q)           { where.push(`(po.order_code ILIKE $${i} OR p.product_name ILIKE $${i})`); params.push(`%${q}%`); i++; }
    // S1-20: getDataScope PUSH thẳng vào params, nên phải đồng bộ lại biến đếm i ngay sau đó —
    // nếu không, mọi $n đánh sau đây sẽ lệch một bậc (đúng loại lỗi đã mắc ở D7).
    where.push(`(${getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params })})`);
    i = params.length + 1;

    const periodMonth = currentPeriodMonth();
    const pmIdx = i++; params.push(periodMonth);
    // Kết quả duyệt của đợt THÁNG HIỆN TẠI; "chưa xử lý" = KHÔNG CÓ DÒNG (r.id IS NULL) — quy ước Đội A.
    const reviewJoin = `
      LEFT JOIN production_closing_periods pcp ON pcp.period_month = $${pmIdx}::date
      LEFT JOIN production_closing_reviews r ON r.period_id = pcp.id AND r.production_order_id = po.id`;

    if (decision) {
      if (decision === 'chua_xu_ly') where.push(`r.id IS NULL`);
      else if (DECISIONS.includes(decision)) { where.push(`r.decision = $${i++}`); params.push(decision); }
      else return res.status(400).json({ message: 'Kết quả duyệt không hợp lệ.' });
    }
    // Khoảng tỉ lệ hoàn thành (≥95% / 80–95% / <80%) — tính trên cùng biểu thức tỉ lệ của SELECT
    const RATIO = `(CASE WHEN COALESCE(po.quantity, 0) > 0 THEN ${producedExpr()} / po.quantity * 100 ELSE NULL END)`;
    if (ratio === 'ge95')       where.push(`${RATIO} >= 95`);
    else if (ratio === '80_95') where.push(`${RATIO} >= 80 AND ${RATIO} < 95`);
    else if (ratio === 'lt80')  where.push(`COALESCE(${RATIO}, 0) < 80`);
    else if (ratio)             return res.status(400).json({ message: 'Khoảng tỉ lệ không hợp lệ.' });

    const SORTS = {
      ratio_desc: `${RATIO} DESC NULLS LAST, po.order_code`,
      ratio_asc:  `${RATIO} ASC NULLS LAST, po.order_code`,
      code:       `po.order_code`,
      last_output:`last_output_at DESC NULLS LAST, po.order_code`,
    };
    const orderBy = SORTS[req.query.sort] || SORTS.ratio_desc; // mặc định: tỉ lệ giảm dần (spec R3)

    const limit = parseInt(req.query.limit, 10), offset = parseInt(req.query.offset, 10);
    const pageSql = limit > 0 ? ` LIMIT ${Math.min(limit, 2000)} OFFSET ${offset > 0 ? offset : 0}` : '';
    const sqlWhere = where.join(' AND ');

    const { rows } = await db.query(`
      SELECT po.id, po.order_code, po.status, po.quantity, po.unit, po.priority, po.planned_date,
             po.close_reason, po.close_note, po.closed_by_name, po.closed_at, po.nvl_strict,
             p.product_code, p.product_name, c.name AS customer_name, po.customer_id,
             so.order_code AS sales_order_code, po.sales_order_id, po.sales_order_item_id,
             ${producedExpr()} AS produced_qty,
             ${RATIO} AS ratio_percent,
             ${deliveredExpr()} AS delivered_qty,
             (SELECT COUNT(*)::int FROM production_orders po2
               WHERE po2.sales_order_item_id = po.sales_order_item_id AND po2.is_deleted = FALSE) > 1 AS delivered_shared,
             ${lastOutputExpr()} AS last_output_at,
             r.decision, r.reason AS decision_reason, r.decided_by_name, r.decided_at
        FROM production_orders po
        JOIN products p ON p.id = po.product_id
        LEFT JOIN customers c ON c.id = po.customer_id
        LEFT JOIN sales_orders so ON so.id = po.sales_order_id
        ${reviewJoin}
       WHERE ${sqlWhere}
       ORDER BY ${orderBy}${pageSql}`, params);

    const total = Number((await db.query(
      `SELECT COUNT(*)::int AS n FROM production_orders po JOIN products p ON p.id = po.product_id
         ${reviewJoin} WHERE ${sqlWhere}`, params)).rows[0].n);

    // N = số lệnh trong phạm vi CHƯA có kết quả duyệt ở đợt tháng hiện tại (không chịu ảnh hưởng của bộ lọc đang chọn)
    // S1-20: params phải là biến (không inline) để getDataScope push giá trị phạm vi vào $3.
    const nParams = [OPEN_PO_STATUSES, periodMonth];
    const nScope = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params: nParams });
    const N = Number((await db.query(`
      SELECT COUNT(*)::int AS n FROM production_orders po
        LEFT JOIN production_closing_periods pcp ON pcp.period_month = $2::date
        LEFT JOIN production_closing_reviews r ON r.period_id = pcp.id AND r.production_order_id = po.id
       WHERE po.is_deleted = FALSE AND po.status <> ALL($1::text[]) AND r.id IS NULL
         AND (${nScope})`, nParams)).rows[0].n);

    // NVL còn phải trả: canComplete (cùng định nghĩa "Kết thúc lệnh" / màn chi tiết) — chỉ lệnh luồng mới có
    const data = [];
    for (const row of rows) {
      const { left } = await canComplete(db, row);
      data.push({
        ...row,
        produced_qty: Number(row.produced_qty) || 0,
        delivered_qty: Number(row.delivered_qty) || 0,
        ratio_percent: row.ratio_percent == null ? null : Number(Number(row.ratio_percent).toFixed(2)),
        materials_left: await describeMaterials(db, left),
        review: row.decision
          ? { decision: row.decision, reason: row.decision_reason, decided_by_name: row.decided_by_name, decided_at: row.decided_at }
          : null, // null = "chưa xử lý"
      });
    }
    res.json({ data, N, total, period_month: periodMonth, window: win });
  } catch (err) {
    if (closeWindowErrorResponse(res, err)) return; // lỗi nghiệp vụ (ngoài khoảng ngày) — không log như lỗi hệ thống
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy danh sách chốt cuối tháng' });
  }
};

// SL đã SX = lũy kế công đoạn cuối đã Hoàn thành — CÙNG biểu thức cột produced_qty của SELECT_JOIN
// (finalStageSql + COALESCE(actual_qty, quantity)); không viết công thức mới.
const producedExpr = () => `COALESCE((SELECT SUM(COALESCE(t.actual_qty, t.quantity)) FROM production_tasks t
   WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành' AND t.stage = ${finalStageSql('po.id')}), 0)`;

// SL đã giao — ĐÚNG câu chuẩn của deliveryController (moneyNoteFilter + actual_quantity/returned_qty).
// Gắn theo DÒNG ĐƠN (delivery_note_items không gắn lệnh); dòng có >1 lệnh → cờ delivered_shared.
const deliveredExpr = () => `COALESCE((SELECT SUM(COALESCE(di.actual_quantity, di.quantity) - di.returned_qty)
   FROM delivery_note_items di JOIN delivery_notes dn ON dn.id = di.delivery_note_id
  WHERE di.sales_order_item_id = po.sales_order_item_id AND ${moneyNoteFilter('dn')}), 0)`;

// Ngày ghi SL gần nhất = max updated_at của task công đoạn cuối đã Hoàn thành
const lastOutputExpr = () => `(SELECT MAX(t.updated_at) FROM production_tasks t
   WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành' AND t.stage = ${finalStageSql('po.id')})`;

/** [{product_id, remaining}] → kèm mã / tên / đơn vị để UI hiện thẳng. */
async function describeMaterials(conn, left) {
  if (!left || !left.length) return [];
  const rows = (await conn.query(
    `SELECT id, product_code, product_name, unit FROM products WHERE id = ANY($1::uuid[])`,
    [left.map((l) => l.product_id)])).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return left.map((l) => {
    const p = byId.get(l.product_id) || {};
    return { product_id: l.product_id, product_code: p.product_code, product_name: p.product_name, unit: p.unit, remaining: l.remaining };
  });
}

const closedWindowMessage = (win) => {
  const dmy = (s) => s.split('-').reverse().join('/');
  return `Chỉ chốt lệnh / đơn được từ ngày ${dmy(win.from)} đến hết ngày ${dmy(win.to)}. Hôm nay là ${dmy(win.today)}. `
    + 'Cần chốt sớm hơn thì sửa "Ngày mở chốt lệnh cuối tháng" ở Cài đặt hệ thống.';
};

/** Số liệu lưu vào snapshot của kết quả duyệt (vết lúc chốt). */
async function orderSnapshot(conn, poId) {
  const row = (await conn.query(`
    SELECT po.id, po.order_code, po.quantity, po.unit, po.status, po.nvl_strict, po.sales_order_item_id,
           ${producedExpr()} AS produced_qty, ${deliveredExpr()} AS delivered_qty, ${lastOutputExpr()} AS last_output_at
      FROM production_orders po WHERE po.id = $1 AND po.is_deleted = FALSE`, [poId])).rows[0];
  if (!row) return null;
  const { left } = await canComplete(conn, row);
  return {
    order_code: row.order_code, quantity: Number(row.quantity) || 0, unit: row.unit, status: row.status,
    produced_qty: Number(row.produced_qty) || 0, delivered_qty: Number(row.delivered_qty) || 0,
    last_output_at: row.last_output_at, materials_left: await describeMaterials(conn, left),
    taken_at: new Date().toISOString(),
  };
}

/** POST /api/production/closing/reviews — body { production_order_id, decision, reason? } (lưu nháp: reason null) */
exports.saveReview = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const poId = String(req.body?.production_order_id || '');
  const decision = String(req.body?.decision || '');
  if (!UUID_RE.test(poId)) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  if (!DECISIONS.includes(decision)) return res.status(400).json({ message: 'Kết quả duyệt chỉ nhận "dong" — đóng lệnh. Không đóng nghĩa là lệnh còn làm tiếp.' });
  const reason = req.body?.reason == null || String(req.body.reason).trim() === '' ? null : String(req.body.reason).trim();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await assertCloseWindow(client);
    const po = (await client.query(
      `SELECT id, order_code, status FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    if (OPEN_PO_STATUSES.includes(po.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Lệnh ${po.order_code} đang "${po.status}" — không còn trong danh sách chốt cuối tháng.` });
    }
    const period = await ensurePeriod(client, req.user);
    const review = await upsertReview(client, {
      periodId: period.id, productionOrderId: poId, decision, reason,
      snapshot: await orderSnapshot(client, poId), user: req.user,
    });
    await client.query('COMMIT');
    res.json({ message: 'Đã lưu kết quả duyệt.', period_month: period.period_month, review });
  } catch (err) {
    await client.query('ROLLBACK'); if (closeWindowErrorResponse(res, err)) return; // lỗi nghiệp vụ (ngoài khoảng ngày) — không log như lỗi hệ thống
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lưu kết quả duyệt' });
  } finally { client.release(); }
};

/** GET /api/production/closing/periods — CHỈ quyền (xem lịch sử, không giới hạn ngày) */
/**
 * GET /api/production/closing/window — CHỈ quyền, KHÔNG chịu khoảng ngày.
 * Để frontend biết có đang trong khoảng ngày chốt hay không mà không phải gọi
 * API danh sách rồi suy từ lỗi 400. Trả cả N để hiện ngay trên nhãn bộ lọc.
 */
exports.window = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  try {
    const win = await closeWindowOpen(db);
    const periodMonth = currentPeriodMonth();
    // S1-20: params phải là biến (không inline) để getDataScope push giá trị phạm vi vào $3.
    const wParams = [OPEN_PO_STATUSES, periodMonth];
    const wScope = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params: wParams });
    const N = Number((await db.query(`
      SELECT COUNT(*)::int AS n FROM production_orders po
        LEFT JOIN production_closing_periods pcp ON pcp.period_month = $2::date
        LEFT JOIN production_closing_reviews r ON r.period_id = pcp.id AND r.production_order_id = po.id
       WHERE po.is_deleted = FALSE AND po.status <> ALL($1::text[]) AND r.id IS NULL
         AND (${wScope})`, wParams)).rows[0].n);
    res.json({ window: win, N, period_month: periodMonth });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy khoảng ngày chốt' }); }
};

exports.listPeriods = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  try {
    const { rows } = await db.query(`
      SELECT p.id, p.period_month::text AS period_month, p.created_by_name, p.created_at, p.updated_at,
             COUNT(r.id)::int AS review_count,
             COUNT(r.id) FILTER (WHERE r.decision = 'dong')::int AS closed_count,
             COUNT(r.id) FILTER (WHERE r.decision = 'lam_tiep')::int AS continue_count,
             COUNT(r.id) FILTER (WHERE r.decision = 'cho')::int AS hold_count
        FROM production_closing_periods p
        LEFT JOIN production_closing_reviews r ON r.period_id = p.id
       GROUP BY p.id ORDER BY p.period_month DESC`);
    res.json({ data: rows, current_month: currentPeriodMonth() });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy danh sách đợt chốt' }); }
};

/** GET /api/production/closing/periods/:month (YYYY-MM) — CHỈ quyền */
exports.getPeriod = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const m = String(req.params.month || '');
  if (!/^\d{4}-\d{2}$/.test(m)) return res.status(400).json({ message: 'Tháng không hợp lệ — dùng dạng YYYY-MM.' });
  try {
    const period = (await db.query(
      `SELECT id, period_month::text AS period_month, created_by_name, created_at
         FROM production_closing_periods WHERE period_month = $1::date`, [`${m}-01`])).rows[0];
    if (!period) return res.json({ period: null, data: [], message: `Tháng ${m.split('-').reverse().join('/')} chưa có đợt chốt nào.` });
    const { rows } = await db.query(`
      SELECT r.id, r.production_order_id, r.decision, r.reason, r.snapshot, r.decided_by_name, r.decided_at,
             po.order_code, po.status, po.quantity, po.unit, po.close_reason, po.close_note, po.closed_at,
             p.product_code, p.product_name, c.name AS customer_name
        FROM production_closing_reviews r
        JOIN production_orders po ON po.id = r.production_order_id
        JOIN products p ON p.id = po.product_id
        LEFT JOIN customers c ON c.id = po.customer_id
       WHERE r.period_id = $1 ORDER BY r.decided_at DESC`, [period.id]);
    res.json({ period, data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy lịch sử đợt chốt' }); }
};

// ───────────────────────── R5: đóng lệnh ─────────────────────────

/** Dòng phân công đang chạy — cùng câu + cùng cách mô tả của "Kết thúc lệnh" (finish). */
async function runningTasks(conn, poId) {
  return (await conn.query(
    `SELECT t.stage, t.status, t.assigned_worker, t.planned_date::text AS planned_date, m.machine_code
       FROM production_tasks t LEFT JOIN machines m ON m.id = t.machine_id
      WHERE t.production_order_id = $1 AND t.status = ANY($2::text[]) ORDER BY t.seq, t.id`,
    [poId, [...RUN_TASK_STATUSES]])).rows;
}
function runningMessage(orderCode, running) {
  const desc = running.map((t) => {
    const extra = [t.assigned_worker && `công nhân ${t.assigned_worker}`, t.machine_code && `máy ${t.machine_code}`,
      t.planned_date && `ngày ${t.planned_date.split('-').reverse().join('/')}`].filter(Boolean);
    return `${t.stage} (${t.status}${extra.length ? ', ' + extra.join(', ') : ''})`;
  }).join('; ');
  return `Lệnh ${orderCode} còn dòng phân công đang chạy — ${desc}. Hãy hoàn thành hoặc hủy các dòng này ở mục Phân công rồi bấm "Đóng" lại.`;
}

/**
 * Số NVL gợi ý trả về theo tỉ lệ (computeConsumption): phân phần "Còn lại" của mỗi NVL
 * xuống từng dòng nguồn (phiếu xuất · lô · vị trí) theo thứ tự, không vượt phần còn trả được của dòng.
 */
async function suggestReturnItems(conn, po) {
  const sources = await orderSources(conn, po.id);
  const { perMaterial } = await getIssuedState(conn, po.id);
  const cons = computeConsumption(po, perMaterial, await producedQtyLastStage(conn, po.id)) || [];
  const left = new Map(cons.map((c) => [c.product_id, c.remaining]));
  const out = [];
  for (const s of sources) {
    const canTake = remaining(s);
    if (canTake <= EPS) continue;
    const want = left.get(s.product_id) || 0;
    const take = Math.min(canTake, want);
    out.push({
      trx_id: s.trx_id, slip_code: s.slip_code, product_id: s.product_id, product_code: s.product_code,
      product_name: s.product_name, unit: s.unit, lot_code: s.lot_code, location_name: s.location_name,
      remaining: roundQty(canTake), suggested_qty: roundQty(Math.max(take, 0)),
    });
    if (take > 0) left.set(s.product_id, want - take);
  }
  return out;
}

/** GET /api/production-orders/:id/close-preview — CHỈ ĐỌC, không chạm kho. */
exports.closePreview = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  try {
    const win = await closeWindowOpen(db);
    if (!win.open) return res.status(400).json({ message: closedWindowMessage(win), window: win });
    const po = (await db.query(
      `SELECT id, order_code, status, quantity, unit, nvl_strict, close_reason FROM production_orders WHERE id = $1 AND is_deleted = FALSE`,
      [poId])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    const settings = await getAppSettings(db);
    const running = await runningTasks(db, poId);
    res.json({
      order: { id: po.id, order_code: po.order_code, status: po.status, quantity: Number(po.quantity) || 0, unit: po.unit, close_reason: po.close_reason },
      closable: !OPEN_PO_STATUSES.includes(po.status) && !running.length,
      blocked_reason: OPEN_PO_STATUSES.includes(po.status)
        ? `Lệnh ${po.order_code} đang "${po.status}" — không cần đóng.`
        : (running.length ? runningMessage(po.order_code, running) : null),
      running_tasks: running,
      suggested_items: await suggestReturnItems(db, po),
      produced_qty: await producedQtyLastStage(db, poId),
      loss_threshold_percent: settings.nvl_close_loss_percent,
      close_reasons: CLOSE_REASONS,
      can_approve_loss: !!(req.user?.is_admin || hasAppPerm(req, 'production', 'approve_material_loss')),
      window: win,
    });
  } catch (err) {
    if (closeWindowErrorResponse(res, err)) return; // lỗi nghiệp vụ (ngoài khoảng ngày) — không log như lỗi hệ thống
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy dữ liệu đóng lệnh' });
  }
};

/**
 * POST /api/production-orders/:id/close
 * body { close_reason, close_note?, return_items: [{ trx_id, quantity }], loss_reason? }
 * Đây CHÍNH LÀ bước người dùng xác nhận → chỉ lúc này tồn kho NVL mới cộng (postReturn → applyStock).
 */
exports.close = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  const closeReason = String(req.body?.close_reason || '');
  if (!CLOSE_REASONS.includes(closeReason)) {
    return res.status(400).json({ message: 'Chọn lý do đóng lệnh: Dư dung sai / Khách không lấy / Khác.' });
  }
  const closeNote = req.body?.close_note == null || String(req.body.close_note).trim() === '' ? null : String(req.body.close_note).trim();
  const lossReason = req.body?.loss_reason == null || String(req.body.loss_reason).trim() === '' ? null : String(req.body.loss_reason).trim();
  // Dòng trả: chỉ nhận dòng có nhập số; số phải hợp lệ (cùng cách createMaterialReturn)
  const rawItems = (Array.isArray(req.body?.return_items) ? req.body.return_items : [])
    .filter((x) => x && x.quantity !== undefined && x.quantity !== null && x.quantity !== '');
  for (const x of rawItems) { const e = qtyError(x.quantity, { label: 'Số lượng trả', allowZero: true }); if (e) return res.status(400).json({ message: e }); }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    const win = await assertCloseWindow(client);
    // CÙNG THỨ TỰ KHÓA với createMaterialReturn: phiếu xuất của lệnh → lệnh (tránh deadlock)
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT id, order_code, status, quantity, unit, nvl_strict, close_reason, sales_order_id
         FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    await assertFree(client, req, poId, `lệnh ${po.order_code}`); // đang có người sửa lệnh này → chờ, hoặc Admin mở khóa (chủ dự án chốt 2026-12-29)
    if (OPEN_PO_STATUSES.includes(po.status)) {
      return bail(400, { message: `Lệnh ${po.order_code} đang "${po.status}" — không cần đóng. Muốn làm tiếp thì bấm "Hủy hoàn thành".` });
    }
    // Dòng phân công đang chạy → chặn, nêu rõ dòng (giống "Kết thúc lệnh")
    const running = await runningTasks(client, poId);
    if (running.length) return bail(400, { code: 'RUNNING_TASKS', message: runningMessage(po.order_code, running) });

    // ── Phiếu trả NVL: đối chiếu số người dùng gửi với số gợi ý, tính hao hụt ──
    const suggested = await suggestReturnItems(client, po);
    const sugById = new Map(suggested.map((s) => [s.trx_id, s]));
    const sources = new Map((await orderSources(client, poId)).map((r) => [r.trx_id, r]));
    const picks = []; const taken = new Map();
    for (const it of rawItems) {
      const source = sources.get(it.trx_id);
      if (!source) return bail(400, { message: 'Dòng trả không thuộc lệnh này — vui lòng tải lại.' });
      const quantity = roundQty(it.quantity);
      if (quantity === 0) continue; // nhập 0 = không trả dòng này (vẫn tính hao hụt so với số gợi ý)
      const sofar = (taken.get(it.trx_id) || 0) + quantity;
      taken.set(it.trx_id, sofar);
      if (sofar > remaining(source) + EPS) {
        return bail(400, { message: `${source.product_code} ${source.product_name}: chỉ còn trả được ${vi(remaining(source))}.` });
      }
      picks.push({ source, quantity, suggested_qty: sugById.get(it.trx_id)?.suggested_qty ?? null });
    }

    // Hao hụt theo từng SẢN PHẨM (gộp các dòng nguồn cùng NVL): đề xuất − thực trả
    const settings = await getAppSettings(client);
    const threshold = Number(settings.nvl_close_loss_percent);
    const byProduct = new Map();
    const bump = (pid, k, v) => {
      if (!byProduct.has(pid)) byProduct.set(pid, { product_id: pid, suggested: 0, returned: 0 });
      byProduct.get(pid)[k] += v;
    };
    for (const s of suggested) bump(s.product_id, 'suggested', Number(s.suggested_qty) || 0);
    for (const p of picks) bump(p.source.product_id, 'returned', p.quantity);

    const losses = [];
    for (const v of byProduct.values()) {
      const lossQty = roundQty(v.suggested - v.returned);
      if (Math.abs(lossQty) <= EPS) continue; // khớp số đề xuất → không ghi hao hụt
      const lossPercent = v.suggested > EPS ? Number((lossQty / v.suggested * 100).toFixed(4)) : null;
      // Vượt ngưỡng = hao hụt DƯƠNG và % > ngưỡng. Hao hụt âm (trả nhiều hơn đề xuất) không phải hao hụt → không cần duyệt.
      // suggested = 0 mà vẫn chênh > 0 → không tính được % → coi là vượt ngưỡng (cách xử lý an toàn, đã chốt).
      const over = lossQty > EPS && (lossPercent == null || lossPercent > threshold);
      losses.push({ ...v, loss_qty: lossQty, loss_percent: lossPercent, requires_approval: over });
    }
    const needApproval = losses.some((l) => l.requires_approval);
    const canApprove = !!(req.user?.is_admin || hasAppPerm(req, 'production', 'approve_material_loss'));
    if (needApproval && !canApprove) {
      const names = await describeMaterials(client, losses.filter((l) => l.requires_approval).map((l) => ({ product_id: l.product_id, remaining: l.loss_qty })));
      return bail(403, {
        message: NEED_LOSS_APPROVAL,
        detail: `Hao hụt vượt ngưỡng ${threshold}%: ${names.map((n) => `${n.product_code} ${n.product_name} thiếu ${vi(n.remaining)} ${n.unit || ''}`.trim()).join('; ')}.`,
        threshold_percent: threshold,
      });
    }
    // loss_reason bắt buộc chỉ khi có hao hụt DƯƠNG (trả dư thì tự điền lý do mặc định — không ép người dùng gõ)
    const hasPositiveLoss = losses.some((l) => l.loss_qty > EPS);
    if (hasPositiveLoss && !lossReason) {
      return bail(400, { message: 'Nhập lý do hao hụt NVL (số thực trả ít hơn số đề xuất) rồi đóng lệnh lại.' });
    }

    // ── Ghi: phiếu trả (cộng kho) → hao hụt → cờ đóng → recompute → kết quả duyệt ──
    let returnCode = null, returnId = null;
    if (picks.length) {
      returnCode = await postReturn(client, {
        orderId: poId, reason: `Trả NVL khi đóng lệnh ${po.order_code}`, note: closeNote,
        picks, closingOrderId: poId,
      });
      returnId = (await client.query(`SELECT id FROM material_returns WHERE return_code = $1`, [returnCode])).rows[0]?.id || null;
      await syncPendingSlip(client, poId);
    }
    for (const l of losses) {
      const unit = (await client.query(`SELECT unit FROM products WHERE id = $1`, [l.product_id])).rows[0]?.unit || null;
      await client.query(`
        INSERT INTO production_material_losses
          (production_order_id, return_id, product_id, unit, suggested_qty, returned_qty, loss_qty, loss_percent,
           reason, threshold_percent, requires_approval, approved_by, approved_by_name, approved_at,
           created_by, created_by_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [poId, returnId, l.product_id, unit, l.suggested, l.returned, l.loss_qty, l.loss_percent,
          l.loss_qty > EPS ? lossReason : (lossReason || 'Trả nhiều hơn số đề xuất'),
          threshold, l.requires_approval,
          l.requires_approval ? (req.user?.id || null) : null,
          l.requires_approval ? userName(req.user) : null,
          l.requires_approval ? new Date() : null,
          req.user?.id || null, userName(req.user)]);
    }
    // 5 cột cờ đóng ghi ĐỦ một lần (DB không có CHECK closed_at ⇔ close_reason — ghi chú Đội A)
    await client.query(`
      UPDATE production_orders
         SET status = 'Hoàn thành', close_reason = $2, close_note = $3,
             closed_by = $4, closed_by_name = $5, closed_at = now()
       WHERE id = $1`,
      [poId, closeReason, closeNote, req.user?.id || null, userName(req.user)]);
    // Dùng lại recomputeOrder để đồng bộ posted_qty + ngày dòng đơn + trạng thái ĐƠN; guard close_reason
    // giữ nguyên trạng thái lệnh "Hoàn thành" vừa ghi. KHÔNG tự đổi trạng thái đơn ngoài hàm này (quyết định 15).
    await production._recomputeOrder(client, poId);
    // Tự ghi kết quả duyệt "Đóng" + lý do vào đợt tháng hiện tại (người dùng không nhập hai lần — R3)
    const period = await ensurePeriod(client, req.user);
    const review = await upsertReview(client, {
      periodId: period.id, productionOrderId: poId, decision: 'dong',
      reason: closeNote || reasonLabel(closeReason), snapshot: await orderSnapshot(client, poId), user: req.user,
    });
    // Q3 / S1-22 — NHẬT KÝ: ghi lần đóng này. Cùng transaction nên không bao giờ lệch với việc đóng.
    const statusAfter = (await client.query(`SELECT status FROM production_orders WHERE id = $1`, [poId])).rows[0]?.status || null;
    await logClosing(client, {
      productionOrderId: poId, orderCode: po.order_code, action: 'dong',
      closeReason, closeNote, statusBefore: po.status, statusAfter,
      affectedMonth: currentPeriodMonth().slice(0, 7), reviewSnapshot: review || {}, user: req.user,
    });
    await client.query('COMMIT');
    res.json({
      message: returnCode
        ? `Đã đóng lệnh ${po.order_code} và lập phiếu trả NVL ${returnCode}.`
        : `Đã đóng lệnh ${po.order_code}.`,
      return_code: returnCode, losses: losses.length, requires_approval: needApproval,
      period_month: period.period_month, window: win,
    });
  } catch (err) {
    await client.query('ROLLBACK'); if (closeWindowErrorResponse(res, err) || gateErrorResponse(res, err)) return; // lỗi nghiệp vụ — không log như lỗi hệ thống
    console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi đóng lệnh') });
  } finally { client.release(); }
};

/**
 * GET /api/production-orders/:id/closing-log — Q3 / S1-22.
 * Nhật ký đóng / hủy đóng của một lệnh, MỚI NHẤT TRƯỚC. Chỉ đọc; không có đường sửa hay xoá.
 * Cùng cổng quyền close_period với mọi API chốt lệnh, KHÔNG chặn theo khoảng ngày (xem lịch sử
 * thì lúc nào cũng xem được, như "Hủy hoàn thành").
 */
exports.closingLog = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  try {
    const { rows } = await db.query(`
      SELECT id, action, order_code, close_reason, close_note, status_before, status_after,
             closed_at_before, closed_by_name_before, affected_month, review_snapshot,
             created_by_name, created_at
        FROM production_closing_logs
       WHERE production_order_id = $1
       ORDER BY created_at DESC, id DESC`, [poId]);
    res.json({ data: rows.map((r) => ({ ...r, reason_label: r.close_reason ? reasonLabel(r.close_reason) : null })) });
  } catch (err) {
    console.error('[closingLog]', err);
    res.status(500).json({ message: 'Lỗi khi đọc nhật ký đóng lệnh' });
  }
};

const REASON_LABELS = { du_dung_sai: 'Dư dung sai', khach_khong_lay: 'Khách không lấy', khac: 'Khác' };
const reasonLabel = (r) => REASON_LABELS[r] || r;

/**
 * POST /api/production-orders/:id/reopen — "Hủy hoàn thành" cấp lệnh.
 * CHỈ quyền close_period, KHÔNG giới hạn khoảng ngày (quyết định 9). Giữ nguyên sản lượng đã làm.
 */
exports.reopen = async (req, res) => {
  if (denyNoPerm(req, res)) return;
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT id, order_code, status, close_reason, close_note, closed_by_name, closed_at, sales_order_id
         FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    await assertFree(client, req, poId, `lệnh ${po.order_code}`); // đang có người sửa lệnh này → chờ, hoặc Admin mở khóa (chủ dự án chốt 2026-12-29)
    if (po.close_reason == null) {
      return bail(400, { message: `Lệnh ${po.order_code} không phải lệnh đóng thủ công — "Hủy hoàn thành" chỉ dùng cho lệnh đã đóng ở bước chốt cuối tháng.` });
    }
    // Tiêu chí 15: đơn đã đóng thì mở đơn trước (mở từ ngoài vào trong)
    const blocked = await closedOrderBlock(client, po.sales_order_id);
    if (blocked) return bail(400, { message: blocked });

    const closedAt = po.closed_at;
    await client.query(`
      UPDATE production_orders
         SET status = 'Đang sản xuất', close_reason = NULL, close_note = NULL,
             closed_by = NULL, closed_by_name = NULL, closed_at = NULL
       WHERE id = $1`, [poId]);
    // Giữ nguyên sản lượng đã làm (không chạm production_tasks). close_reason đã NULL nên guard mở ra:
    // lệnh đủ SL + hết NVL sẽ TỰ "Hoàn thành" lại — hành vi đã chốt ở R5.
    await production._recomputeOrder(client, poId, { reopen: true });
    const del = await deleteReviewCurrentMonth(client, poId);
    const removed = del.count;
    const after = (await client.query(`SELECT status FROM production_orders WHERE id = $1`, [poId])).rows[0]?.status;
    // Q3 / S1-22 — NHẬT KÝ: 5 cột cờ vừa về NULL và dòng duyệt vừa bị xoá, nên đây là chỗ DUY NHẤT
    // còn giữ được "ai đã đóng, lúc nào, lý do gì". `del.rows[0]` là bản lưu dòng duyệt trước khi mất.
    await logClosing(client, {
      productionOrderId: poId, orderCode: po.order_code, action: 'huy_dong',
      closeReason: po.close_reason, closeNote: po.close_note || null,
      statusBefore: po.status, statusAfter: after || null,
      closedAtBefore: closedAt || null, closedByNameBefore: po.closed_by_name || null,
      // Tháng bị ảnh hưởng = tháng của lần ĐÓNG bị hủy (đó là tháng có số báo cáo bị đổi),
      // đúng cái mà cảnh báo other_month đang nói với người dùng.
      affectedMonth: closedAt ? monthOfVn(closedAt) : currentPeriodMonth().slice(0, 7),
      reviewSnapshot: del.rows[0] || {}, user: req.user,
    });
    await client.query('COMMIT');

    const curMonth = currentPeriodMonth().slice(0, 7);
    const closedMonth = closedAt ? monthOfVn(closedAt) : null;
    const otherMonth = !!(closedMonth && closedMonth !== curMonth);
    res.json({
      message: `Đã hủy hoàn thành lệnh ${po.order_code}. Sản lượng đã làm được giữ nguyên.`,
      status: after, closed_at: closedAt, closed_month: closedMonth, other_month: otherMonth,
      review_removed: removed,
      // Đội E: other_month → cảnh báo + xác nhận lần hai trước khi gọi API này
      warning: otherMonth
        ? `Việc này sẽ làm đổi số báo cáo sản lượng tháng ${closedMonth.split('-').reverse().join('/')}.`
        : null,
      // Lệnh đủ SL + hết NVL thì recomputeOrder đã đưa về "Hoàn thành" ngay — nói rõ để UI không hiện sai
      note: after === 'Hoàn thành'
        ? `Lệnh ${po.order_code} đã đủ sản lượng và không còn NVL phải trả nên tự "Hoàn thành" lại. Muốn làm tiếp thì bổ sung NVL trước.`
        : null,
    });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi hủy hoàn thành lệnh') });
  } finally { client.release(); }
};

/**
 * Tiêu chí 15 — đơn của lệnh đã đóng thì chặn "Hủy hoàn thành" lệnh (cả cấp lệnh lẫn dòng phân công).
 * @returns {Promise<string|null>} câu chặn (→ 400) hoặc null
 */
async function closedOrderBlock(conn, salesOrderId) {
  if (!salesOrderId) return null;
  const so = (await conn.query(
    `SELECT order_code, close_reason FROM sales_orders WHERE id = $1 AND is_deleted = FALSE`, [salesOrderId])).rows[0];
  if (!so || so.close_reason == null) return null;
  return `Đơn ${so.order_code} đã đóng — "Hủy hoàn thành" đơn trước rồi mới mở lại lệnh.`;
}
exports._closedOrderBlock = closedOrderBlock;

/** 'YYYY-MM' của một mốc thời gian theo giờ VN. */
function monthOfVn(ts) {
  const { vnToday } = require('../../core/lib/dates');
  return vnToday(new Date(ts)).slice(0, 7);
}
