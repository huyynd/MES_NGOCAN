// backend/controllers/productionController.js
const db = require('../../core/db');
const { buildSpecKey, legacyAttrs, specsFromBody, cleanSpecs, specValuesLabel } = require('../../core/lib/specs');
const { upUnit } = require('../../core/lib/units');
const { guardDelete } = require('../../core/lib/deleteGuard');
const { getDataScope } = require('../../core/dataScope');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const { nextSlipCode } = require('../../core/lib/codes');
const rollsLib = require('../../core/lib/rolls');
const { allocRollCode } = rollsLib;
const { stockAvailability, assertAvailable } = require('../../core/lib/availability');
const { orderSources, remaining, netByProduct, postReturn, materialNeeds, syncPendingSlip } = require('../../core/lib/materialReturns');
const { issueSlipFIFO, SlipIssueError } = require('../../core/lib/slipIssue');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');

// Công đoạn cuối của 1 lệnh: 'Cắt' nếu có task Cắt, ngược lại 'Thổi'
// Thành phẩm (bao bì) luôn tính theo Cắt, kể cả khi chưa có dòng Cắt — khớp finalStageOf() (cần alias p = products).
const FINAL_STAGE = require('../../core/lib/finalStage').finalStageSql('po.id'); // định nghĩa chung
const { producedFromTasks } = require('../../core/lib/finalStage');
const { syncOrderStatusFromProduction } = require('../../core/lib/orderStatus');
const { currentUser, userName } = require('../../core/requestContext');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { qtyError, roundQty } = require('../../core/lib/qty');
const { clientMessage } = require('../../core/lib/validate'); // 500: câu chung, không lộ chi tiết CSDL
const { EPS, computeConsumption, getIssuedState, producedQtyLastStage, nonMaterialError, inputCapError, previewInputCap, storedInputKg } = require('./materialGate');
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));

// GET /api/production/machine-availability — độ sẵn sàng của máy (tải công việc chưa hoàn thành)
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

const SELECT_JOIN = `
  SELECT po.*,
         p.product_name, p.product_code, p.product_type,
         c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address,
         m.name AS machine_name, m.factory AS machine_factory,
         so.order_code AS sales_order_code, so.order_date AS sales_order_date,
         (SELECT COUNT(*)::int FROM production_tasks t WHERE t.production_order_id = po.id) AS task_count,
         (SELECT COUNT(*)::int FROM production_tasks t WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành') AS task_done,
         COALESCE((SELECT SUM(COALESCE(t.actual_qty, t.quantity)) FROM production_tasks t
                   WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành'
                     AND t.stage = ${FINAL_STAGE}), 0) AS produced_qty,
         COALESCE((SELECT SUM(t.scrap_qty) FROM production_tasks t WHERE t.production_order_id = po.id), 0) AS scrap_qty,
         COALESCE((SELECT MIN(t.planned_date) FROM production_tasks t WHERE t.production_order_id = po.id AND t.planned_date IS NOT NULL), po.planned_date) AS start_date,
         -- Máy hiển thị: danh sách các máy từ tasks, fallback về machine_id của lệnh
         COALESCE(
           (SELECT STRING_AGG(DISTINCT m2.name, ', ') FROM production_tasks t2
            JOIN machines m2 ON m2.id = t2.machine_id
            WHERE t2.production_order_id = po.id AND t2.machine_id IS NOT NULL),
           m.name
         ) AS machine_name_display,
         -- Ngày SX hiển thị: ưu tiên ngày nhỏ nhất từ tasks, fallback về planned_date của lệnh
         COALESCE(
           (SELECT MIN(t3.planned_date) FROM production_tasks t3
            WHERE t3.production_order_id = po.id AND t3.planned_date IS NOT NULL),
           po.planned_date
         ) AS planned_date_display,
         -- Ca hiển thị: gộp danh sách các ca từ tasks, fallback về shift của lệnh
         COALESCE(
           NULLIF((SELECT STRING_AGG(DISTINCT t4.shift, ', ') FROM production_tasks t4
            WHERE t4.production_order_id = po.id AND t4.shift IS NOT NULL AND t4.shift != ''), ''),
           po.shift
         ) AS shift_display,
         COALESCE(
           NULLIF((SELECT STRING_AGG(DISTINCT t5.assigned_team, ', ') FROM production_tasks t5
            WHERE t5.production_order_id = po.id AND t5.assigned_team IS NOT NULL AND t5.assigned_team != ''), ''),
           po.assigned_team
         ) AS assigned_team_display
  FROM production_orders po
  JOIN products p   ON p.id = po.product_id
  LEFT JOIN customers c ON c.id = po.customer_id
  LEFT JOIN machines  m ON m.id = po.machine_id
  LEFT JOIN sales_orders so ON so.id = po.sales_order_id
`;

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

// M04: chuyển trạng thái lệnh SX được phép (đặt tay qua PUT). "Đã hủy" là trạng thái cuối.
const PO_TRANSITIONS = {
  'Chờ duyệt':           ['Đã lên kế hoạch', 'Chờ nguyên vật liệu', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Đã lên kế hoạch':     ['Chờ duyệt', 'Chờ nguyên vật liệu', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Chờ nguyên vật liệu': ['Chờ duyệt', 'Đã lên kế hoạch', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Đang sản xuất':       ['Chờ duyệt', 'Đã lên kế hoạch', 'Chờ nguyên vật liệu', 'Hoàn thành', 'Đã hủy'],
  'Hoàn thành':          ['Đang sản xuất'], // Hoàn thành không hủy được
  'Đã hủy':              [],
};
// Trạng thái "chưa sản xuất / huỷ": lệnh đã có sản lượng nhập kho không được chuyển về (sẽ treo tồn đã nhập).
const PO_NO_STOCK_STATUSES = new Set(['Chờ duyệt', 'Đã lên kế hoạch', 'Đã hủy']);

// L57: lệnh đã có sản lượng nhập kho chưa (theo từng lần — posted_qty của production_tasks).
async function hasPostedStock(conn, poId) {
  const r = await conn.query(
    `SELECT COALESCE(SUM(posted_qty), 0) AS s FROM production_tasks WHERE production_order_id = $1`, [poId]);
  return Number(r.rows[0].s) > 0;
}

// Hủy lệnh: hủy phiếu NVL còn Chờ xuất; phần NVL đã xuất chưa trả nhập lại kho dưới 1 mã phiếu trả TNVL….
// Gọi trong transaction, đã khóa phiếu rồi đến lệnh. Trả về mã phiếu trả, hoặc null nếu không có gì để trả.
async function returnMaterialsOnCancel(client, poId, orderCode) {
  await client.query(`UPDATE outbound_slips SET status = 'Đã hủy' WHERE prod_order_id = $1 AND status = 'Chờ xuất'`, [poId]);
  const picks = (await orderSources(client, poId)).filter((r) => remaining(r) > 1e-6)
    .map((source) => ({ source, quantity: remaining(source) }));
  const code = picks.length ? await postReturn(client, { orderId: poId, reason: `Trả NVL do hủy LSX ${orderCode}`, picks }) : null;
  await client.query(`UPDATE production_orders SET materials_issued = FALSE WHERE id = $1`, [poId]);
  return code;
}

// ===== GHI KHO THEO SỰ KIỆN (thiết kế cuộn BTP — xem docs/ai/plans/2026-10-08-thiet-ke-cuon-btp.md) =====
// Thổi hoàn thành → nhập cuộn vào BTP. Cắt hoàn thành → trừ cuộn BTP (FIFO, ưu tiên lô của lệnh) + nhập bao bì TP.
// Chỉ ghi khi một dòng CHUYỂN sang Hoàn thành mà posted_qty = 0. Dòng hoàn thành bị khóa nên không ghi lại.

// Mã cuộn chung (SP-PE-TC) lấy từ app_settings.roll_product_id (jsonb chứa chuỗi uuid)
async function getRollProductId(client) {
  const r = await client.query(`SELECT value FROM app_settings WHERE key = 'roll_product_id'`);
  const v = r.rows[0]?.value;
  return v == null ? null : String(v);
}

// Sản phẩm cuộn mà một dòng Thổi sẽ nhập ra (ô "Sản phẩm đầu ra"):
//  - task.output_product_id nếu có; ngược lại mặc định: SP của lệnh nếu lệnh là BTP, không thì mã cuộn cấu hình.
async function resolveBlowOutput(client, po, task) {
  if (task.output_product_id) return task.output_product_id;
  if (po.product_type === 'Bán thành phẩm') return po.product_id;
  // Lệnh chỉ có Thổi (không có Cắt, vd SP vừa TP vừa BTP bán dạng cuộn) → cuộn chính là SP của lệnh
  const cut = await client.query(
    `SELECT 1 FROM production_tasks WHERE production_order_id = $1 AND stage = 'Cắt' LIMIT 1`, [po.id]);
  if (!cut.rows.length) return po.product_id;
  const roll = await getRollProductId(client);
  if (!roll) throw new Error('Chưa cấu hình sản phẩm cuộn mặc định (app_settings.roll_product_id) và dòng Thổi chưa chọn Sản phẩm đầu ra.');
  return roll;
}

// Sản phẩm cuộn mà lệnh này CẮT (trừ ở BTP) = sản phẩm đầu ra của các dòng Thổi trong lệnh (distinct).
// Lệnh chỉ-Cắt (không có Thổi) → dùng mã cuộn cấu hình mặc định.
async function resolveCutRollProduct(client, po) {
  const r = await client.query(
    `SELECT DISTINCT output_product_id FROM production_tasks
     WHERE production_order_id = $1 AND stage = 'Thổi' AND output_product_id IS NOT NULL`, [po.id]);
  if (r.rows.length === 1) return r.rows[0].output_product_id;
  if (r.rows.length > 1) throw new Error('Các dòng Thổi có "Sản phẩm đầu ra" khác nhau — không xác định được cuộn để cắt. Hãy để các dòng Thổi cùng một sản phẩm.');
  const roll = await getRollProductId(client);
  if (!roll) throw new Error('Lệnh không có dòng Thổi và chưa cấu hình sản phẩm cuộn mặc định (app_settings.roll_product_id).');
  return roll;
}

// Vị trí nhập đầu ra sản xuất theo loại kho.
// K-10: ưu tiên vị trí cấu hình ở app_settings.prod_location_<LOẠI> (vd prod_location_BTP, prod_location_TP;
// jsonb chứa chuỗi uuid vị trí) nếu vị trí đó còn hoạt động; không cấu hình → vị trí đầu tiên của loại kho như cũ.
async function locOf(client, whType) {
  const cfg = (await client.query(
    `SELECT l.id FROM app_settings a
       JOIN locations l ON l.id::text = a.value #>> '{}' AND l.is_deleted = FALSE
       JOIN warehouses w ON w.id = l.warehouse_id AND w.is_deleted = FALSE AND w.warehouse_type = $2
      WHERE a.key = $1`, [`prod_location_${whType}`, whType])).rows[0]?.id;
  if (cfg) return cfg;
  return (await client.query(
    // Ưu tiên vị trí thuộc kho đang cho nhập; nếu không có thì vẫn trả vị trí đầu để applyStock báo lỗi rõ tên kho
    `SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.warehouse_type = $1 AND l.is_deleted = FALSE AND w.is_deleted = FALSE
     ORDER BY ${whInboundOkSql('w', 'l')} DESC, l.created_at LIMIT 1`, [whType])).rows[0]?.id || null;
}

// Nhãn thông số dễ đọc cho thông báo lỗi ("60×40 · 2 dem · Trắng")
function specLabel(specs) {
  const vals = specValuesLabel(specs || {});
  return vals.length ? vals.join(' · ') : '(không có thông số)';
}

/**
 * Ghi kho khi MỘT dòng phân công chuyển sang Hoàn thành (posted_qty = 0 → chưa ghi).
 * @param po   { id, order_code, product_id, product_type, unit, product_code, specs }
 * @param task { id, task_code, stage, actual_qty }
 * @param finishLots  danh sách lô cuộn "đã hết cuộn" (chỉ dùng cho Cắt)
 * Trả về số kg đầu ra (để cộng dồn posted_qty cấp lệnh). Ném lỗi nếu thiếu kho/thiếu cuộn → rollback.
 */
async function postTaskStock(client, po, task, finishLots = []) {
  const q = Number(task.actual_qty);
  if (!(q > 0)) throw new Error(`Lần ${task.task_code} (${task.stage}): chưa có SL thực để nhập kho.`);
  const specs = po.specs || {};
  const btpLoc = await locOf(client, 'BTP');
  // Dòng cũ (tạo trước khi có tồn theo cuộn) chưa có mã cuộn → cấp ngay trước khi ghi kho, để cuộn luôn có mã
  if (!task.roll_code && rollsLib.STAGE_NO[task.stage]) {
    task.roll_code = await allocRollCode(client, po.id, task.stage);
    await client.query(`UPDATE production_tasks SET roll_code = $2 WHERE id = $1`, [task.id, task.roll_code]);
  }

  if (task.stage === 'Thổi') {
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để nhập cuộn — vui lòng tạo kho trước.');
    // Sản phẩm đầu ra của dòng Thổi (ô chọn trên màn phân công; mặc định = cuộn cấu hình / SP lệnh nếu lệnh là BTP).
    const outProduct = await resolveBlowOutput(client, po, task);
    await applyStock(client, {
      product_id: outProduct, location_id: btpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập cuộn — Thổi (LSX ${po.order_code})`,
    });
    // TỒN THEO CUỘN: 1 dòng Thổi = 1 cuộn con trong lô (dòng cũ chưa có mã → không tạo cuộn)
    await rollsLib.addRoll(client, { product_id: outProduct, location_id: btpLoc, spec_key: buildSpecKey(specs), lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 1, qty: q, specs, task_code: task.task_code });
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, btpLoc]); // K-10
    return q;
  }

  if (task.stage === 'Cắt') {
    const tpLoc = await locOf(client, 'TP');
    if (!tpLoc) throw new Error('Chưa có kho Thành phẩm (TP) để nhập bao bì — vui lòng tạo kho trước.');
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để trừ cuộn — vui lòng tạo kho trước.');
    const rollId = await resolveCutRollProduct(client, po); // cuộn cần trừ = SP đầu ra của dòng Thổi trong lệnh
    const cutOutput = task.output_product_id || po.product_id; // bao bì đầu ra (ô chọn; mặc định = SP lệnh)
    if (upUnit(po.unit) !== 'KG') throw new Error(`Đơn vị sản phẩm "${po.product_code}" là "${po.unit}" — công đoạn Cắt chỉ hỗ trợ đơn vị kg.`);

    const specKey = buildSpecKey(specs);
    // Các lô cuộn khả dụng ở BTP, khớp 100% thông số; ưu tiên lô của chính lệnh rồi FIFO. Khóa để chống cắt song song.
    const lots = (await client.query(`
      SELECT s.id, s.location_id, s.lot_code, s.quantity, s.specs
      FROM inventory_stock s
      JOIN locations l  ON l.id = s.location_id
      JOIN warehouses w ON w.id = l.warehouse_id
      WHERE s.product_id = $1 AND s.spec_key = $2 AND w.warehouse_type = 'BTP' AND s.quantity > 0
        AND ${whOutboundOkSql('w', 'l')}
      ORDER BY (s.lot_code = $3) DESC, s.created_at ASC
      FOR UPDATE OF s`, [rollId, specKey, po.order_code])).rows;
    const total = lots.reduce((s, r) => s + Number(r.quantity), 0);
    // Q4 / S1-24 — THIẾU CUỘN VẪN CHO CẮT, NHƯNG PHẢI GHI NGOẠI LỆ (chủ dự án chốt 2026-12-03).
    //
    // Vì sao cho phép: xưởng phải chạy được (sai số cân, cuộn nhập sau...). Nhưng hệ quả là phần
    // thiếu được nhập thành bao bì mà KHÔNG có cuộn nào bị trừ — tồn kho và giá thành lệch đúng
    // bằng số đó. Trước đây chỗ này chỉ `console.warn`, tức vết MẤT khi khởi động lại máy chủ và
    // không ai tra được. Nay ghi thành dòng trong production_cut_exceptions.
    //
    // Ghi bằng CHÍNH `client` của lần nhập kho này (cùng transaction): nhập kho thành công thì
    // chắc chắn có vết; nhập kho lỗi và rollback thì không để lại vết rác.
    if (total < q - 1e-6) {
      const u = currentUser();
      await client.query(`
        INSERT INTO production_cut_exceptions
          (production_order_id, task_id, roll_product_id, output_product_id, spec_key, specs, unit,
           required_qty, available_qty, shortage_qty, created_by, created_by_name)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
      [po.id, task.id || null, rollId, cutOutput || null, specKey, JSON.stringify(specs || {}),
        upUnit(po.unit) || null, q, total, q - total, u?.id || null, userName(u)]);
    }

    const finishSet = new Set((finishLots || []).map(String));
    let need = q;
    for (const lot of lots) {
      const avail = Number(lot.quantity);
      const take = Math.min(avail, Math.max(need, 0));
      const marked = finishSet.has(lot.lot_code);
      const writeOff = marked ? avail - take : 0; // phần dư xóa do "đã hết cuộn"
      if (take <= 1e-6 && writeOff <= 1e-6) { if (need <= 1e-6) continue; else continue; }
      // TỒN THEO CUỘN: applyStock tự trừ cuộn của lô (001→n; "đã hết cuộn" → phần dư làm mọi cuộn về 0) và báo lại cuộn nào
      const usedTake = [], usedOff = [];
      if (take > 0) {
        await applyStock(client, {
          rolls_used: usedTake,
          product_id: rollId, location_id: lot.location_id, delta: -take, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Xuất', ref_code: po.order_code,
          note: `Trừ cuộn để cắt (LSX ${po.order_code}, lô ${lot.lot_code})`,
        });
      }
      if (writeOff > 1e-6) {
        await applyStock(client, {
          rolls_used: usedOff,
          product_id: rollId, location_id: lot.location_id, delta: -writeOff, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Điều chỉnh', ref_code: po.order_code,
          note: `Hao hụt cắt — ${task.task_code} (lô ${lot.lot_code})`,
        });
      }
      // 1 dòng usage / cuộn bị trừ (+ 1 dòng roll_code NULL cho phần "Không rõ cuộn") → hủy hoàn thành hoàn đúng cuộn
      for (const u of rollsLib.splitUsage(take, writeOff, usedTake, usedOff)) {
        await client.query(
          `INSERT INTO production_roll_usage
             (production_order_id, task_code, roll_product_id, location_id, lot_code, spec_key, specs, qty_used, qty_written_off, roll_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
          [po.id, task.task_code, rollId, lot.location_id, lot.lot_code, specKey,
           JSON.stringify(lot.specs || specs), u.used, u.off, u.roll_code]);
      }
      need -= take;
    }

    // Nhập bao bì (sản phẩm đầu ra của dòng Cắt; mặc định = SP của lệnh) vào TP
    await applyStock(client, {
      product_id: cutOutput, location_id: tpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập bao bì — Cắt (LSX ${po.order_code})`,
    });
    await rollsLib.addRoll(client, { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 2, qty: q, specs, task_code: task.task_code }); // QT5: cuộn con TP mang mã dòng Cắt
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, tpLoc]); // K-10
    return q;
  }

  // Công đoạn khác (nếu có): không ghi kho
  return 0;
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


/**
 * Tính lại trạng thái lệnh từ các phân công trong DB, đồng bộ đơn hàng,
 * và backflush kho khi hoàn thành lần đầu. Dùng cho cả saveTasks lẫn quét QR.
 */
async function recomputeOrder(client, poId, opts = {}) {
  const ord = (await client.query(
    `SELECT po.id, po.nvl_strict, po.quantity, po.sales_order_id, po.sales_order_item_id, po.inventory_posted, po.posted_qty, po.close_reason, p.product_type, p.product_types
     FROM production_orders po LEFT JOIN products p ON p.id = po.product_id WHERE po.id = $1`, [poId])).rows[0];
  if (!ord) return;
  const tks = (await client.query(`SELECT stage, status, quantity, actual_qty FROM production_tasks WHERE production_order_id = $1`, [poId])).rows;
  const { finalStage, produced } = producedFromTasks(ord, tks);

  // M22: "Chờ duyệt" (= chưa lên lịch) KHÔNG còn là trạng thái thủ công — trước đây lệnh làm xong vẫn kẹt
  // "Chờ duyệt" (báo cáo tính 0, đơn không lên trạng thái). Chỉ còn "Chờ NVL" / "Đã hủy" là do người dùng đặt.
  const MANUAL_STATUSES = new Set(['Chờ nguyên vật liệu', 'Đã hủy']);
  const cur = (await client.query(`SELECT status FROM production_orders WHERE id = $1`, [poId])).rows[0]?.status;
  // Chỉ lên "Đang sản xuất" khi đã có lần thực sự bắt đầu (lưu phân công toàn lần "Chờ" thì giữ nguyên trạng thái);
  // lệnh đang "Hoàn thành" mà sản lượng giảm dưới SL lệnh thì quay lại "Đang sản xuất".
  const anyStarted = tks.some(t => ['Đang sản xuất', 'Dừng sản xuất', 'Hoàn thành'].includes(t.status));
  let poStatus = !tks.length ? null
    : (await isQtyReached(client, ord, produced)) ? 'Hoàn thành'
    : (anyStarted || cur === 'Hoàn thành') ? 'Đang sản xuất'
    : null;
  if (isNewFlow(ord)) {
    // QT5 / spec 10.6: đạt mức đủ nhưng còn NVL chưa trả → giữ "Đang sản xuất" tới khi lập phiếu trả.
    if (poStatus === 'Hoàn thành' && !(await canComplete(client, ord, produced)).ok) poStatus = 'Đang sản xuất';
    // Lệnh mới đã Hoàn thành (tự động hoặc "Kết thúc lệnh" dưới mức đủ) chỉ quay lại "Đang sản xuất" khi Hủy hoàn thành dòng.
    if (cur === 'Hoàn thành' && !opts.reopen) poStatus = null;
  }
  // Chỉ cập nhật nếu có kết quả tính toán VÀ trạng thái hiện tại không phải do người dùng đặt thủ công
  // QT2: lệnh mới chưa xuất NVL không TỰ lên "Đang sản xuất" từ trạng thái chưa chạy (đang chạy / Hoàn thành mở lại thì giữ như cũ).
  if (poStatus === 'Đang sản xuất' && cur !== 'Đang sản xuất' && cur !== 'Hoàn thành' && !(await hasIssuedMaterials(client, ord))) poStatus = null;
  // R5 — NGOẠI LỆ CÓ CHỦ Ý của quyết định 1 ("không sửa recomputeOrder"), phạm vi đúng MỘT ý:
  // lệnh đã ĐÓNG THỦ CÔNG (close_reason IS NOT NULL) thì không đổi trạng thái lệnh. Thiếu guard này,
  // lệnh đóng tay ở 60–90% sẽ bị kéo về "Đang sản xuất" ở lần tính kế tiếp → R5 vô nghĩa.
  // Vẫn đồng bộ posted_qty + ngày dòng đơn + trạng thái đơn như cũ (chỉ chặn đúng câu UPDATE status).
  // Sau "Hủy hoàn thành" close_reason về NULL → lệnh đủ SL + hết NVL tự "Hoàn thành" lại (hành vi đã chốt ở R5).
  if (ord.close_reason != null) poStatus = null;
  if (poStatus && !MANUAL_STATUSES.has(cur)) await client.query(`UPDATE production_orders SET status = $1 WHERE id = $2`, [poStatus, poId]);
  // Ghi kho KHÔNG còn làm ở đây: kho ghi theo sự kiện khi dòng hoàn thành (completeTasks → postTaskStock).
  // Chỉ đồng bộ lại posted_qty cấp lệnh (hiển thị/tương thích) = tổng posted_qty các lần công đoạn cuối.
  const pq = (await client.query(
    `SELECT COALESCE(SUM(posted_qty),0) AS s FROM production_tasks WHERE production_order_id = $1 AND stage = $2`,
    [poId, finalStage])).rows[0].s;
  await client.query(`UPDATE production_orders SET posted_qty = $2::numeric, inventory_posted = ($2::numeric > 0) WHERE id = $1`, [poId, pq]);

  // Ghi ngày thực tế lên dòng đơn hàng gắn với lệnh SX này
  if (ord.sales_order_item_id) {
    const started = tks.some(t => ['Đang sản xuất', 'Dừng sản xuất', 'Hoàn thành'].includes(t.status));
    if (started) {
      // Ngày bắt đầu thực tế = lần đầu một công đoạn của dòng được bắt đầu
      await client.query(
        `UPDATE sales_order_items SET actual_start_date = NOW() WHERE id = $1 AND actual_start_date IS NULL`,
        [ord.sales_order_item_id]);
    }
    // Ngày kết thúc thực tế = khi TẤT CẢ lệnh SX của dòng đều đã hoàn thành
    const poAgg = (await client.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'Hoàn thành')::int AS done
       FROM production_orders WHERE sales_order_item_id = $1 AND is_deleted = FALSE`, [ord.sales_order_item_id])).rows[0];
    if (poAgg.total > 0 && poAgg.done === poAgg.total) {
      await client.query(
        `UPDATE sales_order_items SET actual_end_date = NOW() WHERE id = $1 AND actual_end_date IS NULL`,
        [ord.sales_order_item_id]);
    } else {
      // Nếu lại có lệnh chưa xong (ví dụ thêm LSX mới) thì bỏ ngày kết thúc
      await client.query(
        `UPDATE sales_order_items SET actual_end_date = NULL WHERE id = $1`, [ord.sales_order_item_id]);
    }
  }

  // Trạng thái đơn suy từ các lệnh: tách sang core/lib/orderStatus.js (2026-12-01) để đóng đơn hàng dùng chung
  // một định nghĩa — hành vi giữ nguyên tuyệt đối (không tự đè khi đơn đã sang khâu giao hàng/thanh toán).
  if (ord.sales_order_id) await syncOrderStatusFromProduction(client, ord.sales_order_id);
  return { produced, status: poStatus };
}

exports.list = async (req, res) => {
  try {
    const where = ['po.is_deleted = FALSE'];
    const params = []; let i = 1;
    const { status, machine_id, customer_id, q, planned_date } = req.query;
    if (status)      { where.push(`po.status = $${i++}`); params.push(status); }
    if (machine_id)  { where.push(`po.machine_id = $${i++}`); params.push(machine_id); }
    if (customer_id) { where.push(`po.customer_id = $${i++}`); params.push(customer_id); }
    if (planned_date){ where.push(`po.planned_date = $${i++}`); params.push(planned_date); }
    if (q)           { where.push(`(po.order_code ILIKE $${i} OR p.product_name ILIKE $${i})`); params.push(`%${q}%`); i++; }
    // Tham số tùy chọn (không truyền → trả đủ như cũ):
    //  date_from / date_to: theo "ngày của lệnh" — GIỐNG HỆT orderDate() ở Báo cáo sản lượng (OutputReport.jsx):
    //    ngày dự kiến sớm nhất của phân công → ngày dự kiến của lệnh → ngày tạo (theo giờ UTC như chuỗi ISO trình duyệt cắt)
    //  recent_days: lệnh chưa xong (khác Hoàn thành / Đã hủy) HOẶC tạo trong N ngày gần đây (màn danh sách LSX)
    //  limit / offset: phân trang phía máy chủ
    const { date_from, date_to, recent_days } = req.query;
    const ORDER_DATE = `COALESCE((SELECT MIN(td.planned_date) FROM production_tasks td WHERE td.production_order_id = po.id AND td.planned_date IS NOT NULL),
                                 po.planned_date, (po.created_at AT TIME ZONE 'UTC')::date)`;
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if (isDate(date_from)) { where.push(`${ORDER_DATE} >= $${i++}::date`); params.push(date_from); }
    if (isDate(date_to))   { where.push(`${ORDER_DATE} <= $${i++}::date`); params.push(date_to); }
    const days = parseInt(recent_days, 10);
    if (days > 0) { where.push(`(po.status NOT IN ('Hoàn thành', 'Đã hủy') OR po.created_at >= now() - make_interval(days => $${i++}))`); params.push(Math.min(days, 3650)); }
    const limit = parseInt(req.query.limit, 10), offset = parseInt(req.query.offset, 10);
    const pageSql = limit > 0 ? ` LIMIT ${Math.min(limit, 5000)} OFFSET ${offset > 0 ? offset : 0}` : '';

    // Áp dụng Data Scope. S1-20: getDataScope push giá trị vào params và trả $n đúng vị trí.
    // Gọi SAU khi mọi tham số khác đã push xong — dưới đây không còn $n nào được đánh nữa.
    const scopeCond = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params });
    where.push(`(${scopeCond})`);

    const sql = `${SELECT_JOIN} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN po.priority = 'Cao' THEN 1 WHEN po.priority = 'Trung bình' THEN 2 ELSE 3 END, po.created_at DESC${pageSql}`;
    const { rows } = await db.query(sql, params);
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy danh sách lệnh sản xuất' }); }
};

exports.getById = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const { rows } = await db.query(`${SELECT_JOIN} WHERE po.id = $1 AND po.is_deleted = FALSE`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    // Sản phẩm cuộn mặc định (điền sẵn ô "Sản phẩm đầu ra" dòng Thổi trên frontend)
    const drp = await getRollProductId(db);
    const nvl = await materialsProgress(db, rows[0]); // T13: NVL đã xuất / tiêu hao / còn lại + câu khóa ghi SL
    res.json({ ...rows[0], default_roll_product_id: drp, ...nvl });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy chi tiết' }); }
};

exports.create = async (req, res) => {
  try {
    const b = req.body;
    if (!b.product_id || !b.quantity) return res.status(400).json({ message: 'Thiếu Sản phẩm hoặc Số lượng' });
    const qtyErr = qtyError(b.quantity);
    if (qtyErr) return res.status(400).json({ message: qtyErr });
    const qty = roundQty(b.quantity);
    const finishing = Array.isArray(b.finishing)
      ? b.finishing.filter(f => f && f.name).map(f => ({ name: f.name, checked: !!f.checked }))
      : [];
    const specs = specsFromBody(b);
    const a = legacyAttrs(specs);
    const group_key = [b.product_id, buildSpecKey(specs)].join('||');
    let priority = b.priority || 'Trung bình';
    if (!b.priority && b.sales_order_id) {
       const so = (await db.query(`SELECT priority FROM sales_orders WHERE id = $1`, [b.sales_order_id])).rows[0];
       if (so && so.priority) priority = so.priority;
    }

    const { rows } = await db.query(
      `INSERT INTO production_orders
         (sales_order_id, customer_id, product_id, quantity, unit,
          specs, spec_key, attr_size, attr_thickness, attr_color, finishing,
          machine_id, planned_date, shift, assigned_team, group_key, due_date, status, note, assigned_worker, priority, mix_ratio, material_type,
          nvl_strict)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
          TRUE) -- lệnh mới: xuất NVL ngay khi yêu cầu (materialGate.js)
       RETURNING *`,
      [
        b.sales_order_id || null, b.customer_id || null, b.product_id, qty, upUnit(b.unit),
        JSON.stringify(specs), buildSpecKey(specs), a.size || null, a.thickness || null, a.color || null, JSON.stringify(finishing),
        b.machine_id || null, b.planned_date || null, b.shift || null, b.assigned_team || null,
        // Lệnh mới LUÔN "Chờ duyệt" (bỏ qua b.status) — Hoàn thành chỉ suy ra từ sản lượng, Đã lên kế hoạch qua xếp lịch
        group_key, b.due_date || null, 'Chờ duyệt', b.note || null, b.assigned_worker || null, priority,
        JSON.stringify(b.mix_ratio || []), b.material_type || null
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi tạo lệnh sản xuất' }); }
};

// S1-23: mọi chốt chặn + lần ghi nằm TRONG MỘT transaction, kiểm LẠI sau khi đã khóa dòng lệnh.
// Trước đây các chốt chặn đọc bằng `db` (không khóa) rồi mới UPDATE → người khác kịp nhập kho /
// xuất NVL giữa lúc kiểm và lúc ghi, nên đổi được sản phẩm / đơn vị / thông số hoặc lùi được trạng
// thái của lệnh vừa có tồn → LỆCH TỒN. Thứ tự khóa: phiếu xuất của lệnh → dòng lệnh (CÙNG thứ tự
// với createMaterialReturn, finish, requestMaterials, closingController.close, remove).
exports.update = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const b = req.body;
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [req.params.id]);
    await client.query(`SELECT 1 FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [req.params.id]);
    // Không cho sửa NỘI DUNG lệnh đã Hoàn thành/Đã hủy, TRỪ KHI lệnh Hoàn thành mà
    // có công đoạn chưa gán máy/ca/đội/công nhân/thực tế (cần bổ sung).
    const contentKeys = Object.keys(b).filter((k) => k !== 'status');
    let restrictToAssignment = false; // lệnh Hoàn thành: chỉ cho bổ sung máy/ca/đội/công nhân/ghi chú
    let capCheck = false; // trần NVL: chỉ kiểm khi SL / đơn vị THỰC SỰ đổi (form gửi lại đủ trường mỗi lần lưu)
    if (contentKeys.length) {
      const cur = (await client.query(`SELECT id, order_code, nvl_strict, status, product_id, customer_id, quantity, unit, spec_key, specs, sales_order_item_id FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      if (cur && cur.status === 'Đã hủy') {
        return bail(400, { message: `Lệnh đã Hủy — không thể sửa.` });
      }
      // Spec 10.10: lệnh mới đã xuất NVL → không đổi số lượng (định mức/tiêu hao tính theo SL lệnh lúc xuất)
      if (cur && isNewFlow(cur) && b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity) && await hasIssuedMaterials(client, cur)) {
        return bail(400, { message: `Lệnh ${cur.order_code} đã xuất NVL nên không sửa số lượng được. Muốn làm thêm, hãy tạo lệnh sản xuất mới.` });
      }
      // LSX tạo từ dòng đơn hàng: Sản phẩm / Khách hàng / SL cần SX / Đơn vị KẾ THỪA từ đơn, không sửa ở LSX
      // (sửa ở đây sẽ lệch ngược với đơn: planned_qty của dòng đơn tính theo Σ SL các LSX).
      // Chỉ chặn khi giá trị THỰC SỰ đổi — form vẫn gửi lại đủ trường mỗi lần lưu.
      if (cur && cur.sales_order_item_id) {
        const s = (v) => (v == null ? '' : String(v));
        const changed = [];
        if (b.product_id !== undefined && s(b.product_id) !== s(cur.product_id)) changed.push('sản phẩm');
        if (b.customer_id !== undefined && s(b.customer_id) !== s(cur.customer_id)) changed.push('khách hàng');
        if (b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity)) changed.push('số lượng cần sản xuất');
        if (b.unit !== undefined && s(b.unit && upUnit(b.unit)) !== s(cur.unit && upUnit(cur.unit))) changed.push('đơn vị');
        if (changed.length) {
          return bail(400, { message: `Lệnh tạo từ đơn hàng — ${changed.join(', ')} kế thừa từ đơn, không sửa ở lệnh sản xuất. Hãy sửa ở đơn hàng (hoặc hủy lệnh rồi lên kế hoạch lại).` });
        }
        // Thông số cũng KẾ THỪA từ dòng đơn: bỏ qua thông số form gửi lên (trước đây form kiểu cũ ghi đè,
        // làm mất Số lớp và gộp "Rộng × Dài" → hàng nhập kho lệch thông số với đơn, phiếu giao không thấy hàng).
        for (const k of ['specs', 'attr_size', 'attr_thickness', 'attr_color']) delete b[k];
      }
      if (cur && cur.status === 'Hoàn thành') {
        // Kiểm tra xem có công đoạn chưa đủ thông tin không
        const { rows: incompleteTasks } = await client.query(
          `SELECT id FROM production_tasks
           WHERE production_order_id = $1
             AND (machine_id IS NULL OR shift IS NULL OR shift = ''
                  OR assigned_team IS NULL OR assigned_team = ''
                  OR assigned_worker IS NULL OR assigned_worker = ''
                  OR actual_qty IS NULL)`,
          [req.params.id]
        );
        if (!incompleteTasks.length) {
          return bail(400, { message: `Lệnh đã Hoàn thành và tất cả công đoạn đã đầy đủ thông tin — không thể sửa.` });
        }
        // Lệnh ĐÃ nhập kho: KHÔNG cho đổi sản phẩm / số lượng (sẽ lệch tồn),
        // chỉ cho bổ sung máy/ca/đội/công nhân/ghi chú.
        if ((b.product_id !== undefined && b.product_id !== cur.product_id) ||
            (b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity))) {
          return bail(400, { message: 'Lệnh đã Hoàn thành (đã nhập kho) — chỉ được bổ sung máy/ca/đội/công nhân/ghi chú, KHÔNG được đổi sản phẩm hoặc số lượng.' });
        }
        restrictToAssignment = true;
      }
      capCheck = !!cur && !restrictToAssignment
        && ((b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity))
          || (b.unit !== undefined && (upUnit(b.unit) || '') !== (upUnit(cur.unit) || '')));
      // L57: lệnh (chưa Hoàn thành) đã có sản lượng nhập kho → KHÔNG đổi sản phẩm / đơn vị / thông số.
      // syncOrderInventory nhập kho theo product_id + specs HIỆN TẠI của lệnh và chỉ nhớ posted_qty:
      // đổi giữa chừng thì phần đã nhập nằm ở SP cũ, còn mọi điều chỉnh sau đó cộng/trừ vào SP mới → lệch kho.
      // Chỉ chặn khi giá trị THỰC SỰ đổi (form gửi lại đủ trường mỗi lần lưu). Đổi SL vẫn được.
      if (cur && !restrictToAssignment && await hasPostedStock(client, req.params.id)) {
        const changed = [];
        if (b.product_id !== undefined && b.product_id !== cur.product_id) changed.push('sản phẩm');
        if (b.unit !== undefined && cur.unit != null && upUnit(b.unit) !== upUnit(cur.unit)) changed.push('đơn vị');
        const specKeys = ['specs', 'attr_size', 'attr_thickness', 'attr_color'];
        if (specKeys.some((k) => b[k] !== undefined)) {
          const curKey = cur.spec_key != null ? cur.spec_key : buildSpecKey(cur.specs || {});
          if (buildSpecKey(specsFromBody(b, cur.specs)) !== curKey) changed.push('thông số');
        }
        if (changed.length) {
          return bail(400, { message: `Lệnh đã có sản lượng nhập kho — không đổi được ${changed.join(', ')}. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) rồi mới đổi, hoặc tạo lệnh mới.` });
        }
      }
    }
    // M04: chuyển trạng thái theo bảng PO_TRANSITIONS — áp cả khi body CHỈ có `status`
    // (trước đây khối kiểm ở trên bỏ qua `status` → mở lại được lệnh "Đã hủy", đưa lệnh đã nhập kho về
    // "Chờ duyệt" rồi xoá). Lệnh đã có sản lượng nhập kho không lùi về trạng thái "chưa sản xuất" / huỷ.
    if (b.status !== undefined) {
      const cur = (await client.query(`SELECT id, order_code, status, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      if (!cur) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
      if (b.status !== cur.status) {
        // Lệnh mới đã Hoàn thành chỉ mở lại qua "Hủy hoàn thành" dòng phân công (Nhật ký T12) — không đổi tay trạng thái
        if (isNewFlow(cur) && cur.status === 'Hoàn thành') {
          return bail(400, { message: `Lệnh ${cur.order_code} đã hoàn thành — không đổi trạng thái được. Nếu cần làm tiếp, nhờ Admin bấm "Hủy hoàn thành" ở dòng phân công của lệnh.` });
        }
        if (b.status === 'Đang sản xuất') await assertCanRun(client, cur); // QT2
        if (!(PO_TRANSITIONS[cur.status] || []).includes(b.status)) {
          return bail(400, { message: `Không thể chuyển trạng thái lệnh "${cur.status}" → "${b.status}".` });
        }
        if (PO_NO_STOCK_STATUSES.has(b.status) && await hasPostedStock(client, req.params.id)) {
          return bail(400, { message: `Lệnh đã có sản lượng nhập kho — không chuyển về "${b.status}" được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.` });
        }
      }
    }
    // Kho nay ghi theo SỰ KIỆN (khi từng dòng phân công hoàn thành — completeTasks). Nếu cho đặt tay
    // lệnh sang 'Hoàn thành' qua đây, lệnh sẽ mang trạng thái Hoàn thành mà KHÔNG ghi kho (tồn thiếu).
    // Trạng thái 'Hoàn thành' cấp lệnh chỉ được suy ra tự động từ các dòng đã hoàn thành (recomputeOrder).
    if (b.status === 'Hoàn thành') {
      return bail(400, { message: 'Không đặt tay trạng thái lệnh sang "Hoàn thành". Hãy hoàn thành từng dòng phân công ở màn chi tiết lệnh (nút "Hoàn thành"); lệnh sẽ tự chuyển Hoàn thành khi đủ sản lượng.' });
    }
    // Khi lệnh đã Hoàn thành: CHỈ cho phép các trường bổ sung bên dưới (không đụng SP/SL/thông số).
    const ASSIGNMENT_ONLY = new Set(['machine_id', 'shift', 'assigned_team', 'assigned_worker', 'planned_date', 'note', 'status']);
    const fields = ['sales_order_id','customer_id','product_id','quantity','unit',
      'machine_id','planned_date','shift','assigned_team','assigned_worker','due_date','status','note','priority','mix_ratio','material_type'];
    const cols = [], vals = []; let i = 1;
    for (const f of fields) {
      if (b[f] === undefined) continue;
      if (restrictToAssignment && !ASSIGNMENT_ONLY.has(f)) continue; // lệnh Hoàn thành: bỏ qua field không được phép sửa
      cols.push(`${f} = $${i++}`); vals.push(f === 'unit' ? upUnit(b[f]) : (b[f] === '' ? null : (f === 'mix_ratio' ? JSON.stringify(b[f]) : b[f])));
    }
    if (b.finishing !== undefined && !restrictToAssignment) {
      const finishing = Array.isArray(b.finishing) ? b.finishing.filter(f => f && f.name).map(f => ({ name: f.name, checked: !!f.checked })) : [];
      cols.push(`finishing = $${i++}::jsonb`); vals.push(JSON.stringify(finishing));
    }
    if (!restrictToAssignment && (b.specs !== undefined || b.attr_size !== undefined || b.attr_thickness !== undefined || b.attr_color !== undefined)) {
      // Client cũ chỉ gửi attr_* → giữ các thông số đang có mà attr_* không mang (Số lớp…)
      const curSpecs = b.specs === undefined
        ? (await client.query(`SELECT specs FROM production_orders WHERE id = $1`, [req.params.id])).rows[0]?.specs
        : null;
      const specs = specsFromBody(b, curSpecs);
      const a = legacyAttrs(specs);
      cols.push(`specs = $${i++}::jsonb`); vals.push(JSON.stringify(specs));
      cols.push(`spec_key = $${i++}`); vals.push(buildSpecKey(specs));
      cols.push(`attr_size = $${i++}`); vals.push(a.size || null);
      cols.push(`attr_thickness = $${i++}`); vals.push(a.thickness || null);
      cols.push(`attr_color = $${i++}`); vals.push(a.color || null);
      cols.push(`group_key = $${i++}`); vals.push([b.product_id || '', buildSpecKey(specs)].join('||'));
    }
    if (!cols.length) return bail(400, { message: 'Không có trường để cập nhật' });
    const updateSql = `UPDATE production_orders SET ${cols.join(', ')} WHERE id = $${i} AND is_deleted = FALSE RETURNING *`;
    const updateVals = [...vals, req.params.id];
    let rows, materialReturn = null;
    if (b.status === 'Đã hủy') {
      // Hủy + trả NVL: kiểm lại điều kiện SAU KHI ĐÃ KHÓA (khóa lấy ở đầu hàm).
      const po = (await client.query(
        `SELECT order_code, status FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      const blocked = !po ? [404, 'Không tìm thấy lệnh sản xuất']
        : po.status === 'Hoàn thành' ? [400, 'Lệnh đã Hoàn thành — không hủy được.']
        : await hasPostedStock(client, req.params.id) ? [400, 'Lệnh đã có sản lượng nhập kho — không hủy được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.'] : null;
      if (blocked) return bail(blocked[0], { message: blocked[1] });
      if (po.status !== 'Đã hủy') materialReturn = await returnMaterialsOnCancel(client, req.params.id, po.order_code);
      rows = (await client.query(updateSql, updateVals)).rows;
    } else {
      rows = (await client.query(updateSql, updateVals)).rows;
      if (capCheck) {
        // Đổi SL / đơn vị: kiểm lại trần NVL đầu vào (lệnh nvl_strict) trong cùng transaction — vượt thì ROLLBACK + 400.
        // (Nhánh 'Đã hủy' ở trên CỐ Ý không kiểm trần: hủy lệnh không tăng NVL, phải luôn hủy được.)
        const capErr = rows.length ? await inputCapError(client, req.params.id) : null;
        if (capErr) return bail(400, { message: capErr });
      }
    }
    if (!rows.length) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    // Hủy lệnh hoặc đổi SL → tính lại planned_qty của dòng đơn gắn với lệnh
    await recomputePlannedQty(client, rows[0].sales_order_item_id);
    await client.query('COMMIT');
    res.json({ ...rows[0], material_return_code: materialReturn });
  } catch (err) {
    await client.query('ROLLBACK');
    if (gateErrorResponse(res, err)) return;
    if (stockErrorResponse(res, err)) return;
    console.error(err); res.status(500).json({ message: 'Lỗi khi cập nhật' });
  } finally { client.release(); }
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
    const tasks = (await client.query(`SELECT id, planned_date, planned_end_date FROM production_tasks WHERE production_order_id=$1`, [id])).rows;
    let oldStart = null;
    tasks.forEach((t) => { if (t.planned_date && (!oldStart || t.planned_date < oldStart)) oldStart = t.planned_date; });
    if (!oldStart) oldStart = hdr.planned_date;

    if (!date) {
      await client.query(`UPDATE production_orders SET planned_date = NULL WHERE id=$1`, [id]);
      await client.query(`UPDATE production_tasks SET planned_date = NULL, planned_end_date = NULL WHERE production_order_id=$1`, [id]);
    } else {
      const dayMs = 86400000;
      const toDate = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00');
      const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const delta = oldStart ? Math.round((toDate(date) - toDate(oldStart)) / dayMs) : 0;
      const shift = (val) => (val ? ymd(new Date(toDate(val).getTime() + delta * dayMs)) : null);
      await client.query(
        `UPDATE production_orders SET planned_date=$1, status = CASE WHEN status='Chờ duyệt' THEN 'Đã lên kế hoạch' ELSE status END WHERE id=$2`,
        [date, id]);
      for (const t of tasks) {
        const np = t.planned_date ? shift(t.planned_date) : date;
        const ne = t.planned_end_date ? shift(t.planned_end_date) : null;
        await client.query(`UPDATE production_tasks SET planned_date=$1, planned_end_date=$2 WHERE id=$3`, [np, ne, t.id]);
      }
    }
    await client.query('COMMIT');
    res.json({ message: 'Đã xếp lịch' });
  } catch (err) { await client.query('ROLLBACK'); console.error(err); res.status(500).json({ message: 'Lỗi khi xếp lịch' }); }
  finally { client.release(); }
};

// Tính lại planned_qty của 1 dòng đơn = Σ SL các lệnh SX CHƯA hủy/chưa xóa gắn với dòng đó.
// Gọi khi hủy / xóa / sửa lệnh → dòng đơn hiện đúng "còn phải lên kế hoạch" (trước đây chỉ cộng, không trừ).
async function recomputePlannedQty(conn, soItemId) {
  if (!soItemId) return;
  await conn.query(`
    UPDATE sales_order_items it SET
      planned_qty = sub.s,
      is_planned  = (sub.s >= it.quantity)
    FROM (
      SELECT COALESCE(SUM(po.quantity), 0) AS s
      FROM production_orders po
      WHERE po.sales_order_item_id = $1 AND po.is_deleted = FALSE AND po.status <> 'Đã hủy'
    ) sub
    WHERE it.id = $1`, [soItemId]);
}

// S1-23: mọi chốt chặn + lần ghi nằm TRONG MỘT transaction, kiểm LẠI sau khi đã khóa dòng lệnh.
// Trước đây 4 câu đọc rời không khóa → người khác kịp xuất NVL / nhập kho giữa lúc kiểm và lúc ghi,
// xóa được lệnh đã có tồn hoặc đã xuất NVL → tồn / NVL mồ côi.
// Thứ tự khóa: phiếu xuất của lệnh → dòng lệnh (CÙNG thứ tự với createMaterialReturn, finish,
// requestMaterials, closingController.close — đổi thứ tự là deadlock).
exports.remove = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT sales_order_item_id, materials_issued FROM production_orders
        WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');

    // M04: lệnh đã có sản lượng nhập kho thì không xoá (dù đang ở trạng thái nào) — tồn đã nhập sẽ mồ côi.
    if (await hasPostedStock(client, poId)) {
      return bail(400, 'Lệnh đã có sản lượng nhập kho — không xoá được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.');
    }
    // Đã yêu cầu / xuất NVL: phải Hủy lệnh trước để hệ thống xử lý phiếu và trả NVL (xóa thẳng sẽ mất NVL)
    if (po.materials_issued) {
      return bail(400, 'Lệnh đã yêu cầu / xuất NVL — vui lòng Hủy lệnh trước (hệ thống tự trả NVL), rồi mới xóa.');
    }
    const g = await guardDelete('production_orders', poId, {
      conn: client, // kiểm trạng thái TRONG transaction, sau khi đã khóa dòng
      allow: ['Đã hủy', 'Chờ duyệt'],
      message: 'Không thể xóa lệnh đang sản xuất / đã lên kế hoạch / đã hoàn thành. Chỉ xóa được lệnh ở trạng thái "Đã hủy" (hoặc "Chờ duyệt" chưa lên lịch). Vui lòng hủy lệnh trước.',
    });
    if (g.notFound) return bail(404, 'Không tìm thấy lệnh sản xuất');
    if (g.blocked) return bail(400, g.message);

    const { rowCount } = await client.query(
      `UPDATE production_orders SET is_deleted = TRUE WHERE id = $1 AND is_deleted = FALSE`, [poId]);
    if (!rowCount) return bail(404, 'Không tìm thấy lệnh sản xuất');
    await recomputePlannedQty(client, po.sales_order_item_id); // trừ lại planned_qty của dòng đơn
    await client.query('COMMIT');
    res.json({ message: 'Đã xóa lệnh sản xuất' });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err); res.status(500).json({ message: 'Lỗi khi xóa' });
  } finally { client.release(); }
};

/* ===== Phân công sản xuất (chia lệnh nhỏ theo công đoạn + sản lượng) ===== */

// GET /api/production/gantt?from=&to=  — dữ liệu vẽ biểu đồ Gantt phân công
exports.gantt = async (req, res) => {
  try {
    const { from, to } = req.query;
    const where = ['t.planned_date IS NOT NULL'];
    const params = []; let i = 1;
    if (to) { where.push(`t.planned_date <= $${i++}`); params.push(to); }
    if (from) { where.push(`COALESCE(t.planned_end_date, t.planned_date) >= ${i++}`); params.push(from); }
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

// GET /api/production-orders/:id/tasks
exports.getTasks = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const { rows } = await db.query(`
      SELECT t.*, m.name AS machine_name, m.factory AS machine_factory
      FROM production_tasks t LEFT JOIN machines m ON m.id = t.machine_id
      WHERE t.production_order_id = $1 ORDER BY t.seq`, [req.params.id]);
    res.json({ data: rows });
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
    if (q)      { where.push(`(po.order_code ILIKE $${i} OR p.product_name ILIKE $${i} OR p.product_code ILIKE $${i})`); params.push(`%${q}%`); i++; }
    // S1-21: lọc phạm vi nhà máy. Gọi SAU khi mọi bộ lọc đã push để $n không lệch.
    where.push(`(${poScopeCond(req, params)})`);
    const { rows } = await db.query(`
      SELECT t.id, t.task_code, t.stage, t.quantity, t.actual_qty, t.scrap_qty, t.status, t.shift,
             t.planned_date, t.planned_end_date, t.assigned_team, t.assigned_worker,
             m.name AS machine_name,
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
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy công việc sản xuất' }); }
};

// GET /api/production/task-by-code/:code — tra lô theo mã (cho quét QR)
exports.getTaskByCode = async (req, res) => {
  try {
    const codeParams = [req.params.code];
    const codeScope = poScopeCond(req, codeParams);   // S1-21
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
    res.json(rows[0]);
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi tra lô' }); }
};

// GET /api/production-orders/:id/materials — NVL gợi ý từ BOM (theo SL lệnh) + đã ghi nhận
exports.getMaterials = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const poId = req.params.id;
    const po = (await db.query(
      `SELECT po.id, po.product_id, po.quantity, p.product_name, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id WHERE po.id = $1`, [poId])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });

    const bom = (await db.query(
      `SELECT id, output_quantity FROM boms WHERE product_id = $1 AND is_deleted = FALSE AND status = 'Hoạt động' ORDER BY created_at DESC LIMIT 1`,
      [po.product_id])).rows[0];

    const usage = Object.fromEntries((await db.query(
      `SELECT material_id, qty FROM production_material_usage WHERE production_order_id = $1`, [poId])).rows.map((r) => [r.material_id, Number(r.qty)]));

    let lines = [];
    if (bom) {
      const factor = Number(po.quantity) / (Number(bom.output_quantity) || 1);
      const bl = (await db.query(
        `SELECT bl.material_id, bl.quantity, bl.unit, p.product_code, p.product_name
         FROM bom_lines bl JOIN products p ON p.id = bl.material_id WHERE bl.bom_id = $1 ORDER BY bl.line_no`, [bom.id])).rows;
      const avail = await stockAvailability(db, bl.map((l) => l.material_id));
      lines = await Promise.all(bl.map(async (l) => {
        const a = avail.get(String(l.material_id));
        const suggested = Number(l.quantity) * factor;
        const recorded = Object.prototype.hasOwnProperty.call(usage, l.material_id);
        return {
          material_id: l.material_id, material_code: l.product_code, material_name: l.product_name,
          unit: l.unit, suggested_qty: suggested, used_qty: recorded ? usage[l.material_id] : suggested,
          on_hand: a.on_hand, held: a.held, available: a.available, recorded,
        };
      }));
    }
    res.json({ product: po, has_bom: !!bom, has_usage: Object.keys(usage).length > 0, lines });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy NVL theo BOM' }); }
};

// POST /api/production-orders/:id/materials — CHỈ GHI NHẬN NVL thực tế (theo dõi tiêu hao).
// KHÔNG trừ kho nữa: việc trừ kho NVL đã chuyển sang "Yêu cầu nguyên vật liệu" (xuất kho) ở màn Lệnh SX,
// tránh trừ trùng 2 lần. Phần này chỉ để so sánh kế hoạch (cần cung cấp) vs thực tế dùng.
exports.saveMaterials = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
    const po = (await client.query(`SELECT id FROM production_orders WHERE id = $1`, [poId])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });

    await client.query('BEGIN');
    const seen = new Set();
    for (const l of lines) {
      if (!l.material_id) continue;
      seen.add(l.material_id);
      await client.query(
        `INSERT INTO production_material_usage (production_order_id, material_id, qty, unit)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (production_order_id, material_id)
         DO UPDATE SET qty = EXCLUDED.qty, unit = EXCLUDED.unit, updated_at = now()`,
        [poId, l.material_id, Number(l.qty) || 0, upUnit(l.unit)]);
    }
    const existing = (await client.query(`SELECT material_id FROM production_material_usage WHERE production_order_id = $1`, [poId])).rows.map((r) => r.material_id);
    for (const mid of existing) if (!seen.has(mid)) await client.query(`DELETE FROM production_material_usage WHERE production_order_id = $1 AND material_id = $2`, [poId, mid]);
    await client.query('COMMIT');
    res.json({ message: 'Đã ghi nhận NVL thực tế (theo dõi tiêu hao)' });
  } catch (err) { await client.query('ROLLBACK'); console.error(err); res.status(500).json({ message: 'Lỗi khi ghi nhận NVL' }); }
  finally { client.release(); }
};

// ── NVL CẦN CUNG CẤP (kế hoạch cấp NVL cho lệnh) + Yêu cầu NVL (xuất kho) ──────
// GET /api/production-orders/:id/planned-materials — danh sách NVL cần cung cấp + tồn kho hiện tại
exports.getPlannedMaterials = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const poId = req.params.id;
    const po = (await db.query(`SELECT materials_issued FROM production_orders WHERE id = $1`, [poId])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    const { rows } = await db.query(`
      SELECT pm.material_id, pm.qty, pm.unit, pm.note,
             p.product_code AS material_code, p.product_name AS material_name
      FROM production_order_materials pm
      JOIN products p ON p.id = pm.material_id
      WHERE pm.production_order_id = $1
      ORDER BY pm.created_at`, [poId]);
    // Phiếu xuất kho mới nhất (chưa hủy) của lệnh → để hiển thị trạng thái Chờ xuất / Đã xuất
    const slip = (await db.query(
      `SELECT id, slip_code, status FROM outbound_slips
       WHERE prod_order_id = $1 AND status IN ('Chờ xuất', 'Đã xuất') ORDER BY created_at DESC LIMIT 1`, [poId])).rows[0] || null;
    const sources = await orderSources(db, poId);
    const net = netByProduct(sources);
    const avail = await stockAvailability(db, rows.map((r) => r.material_id));
    // Phần phiếu chờ của CHÍNH lệnh này: đã nằm trong "Đang giữ", không tính là thiếu lần nữa
    const own = new Map((await db.query(
      `SELECT sl.product_id, SUM(sl.quantity) AS qty FROM outbound_slip_lines sl JOIN outbound_slips os ON os.id = sl.slip_id
        WHERE os.prod_order_id = $1 AND os.status = 'Chờ xuất' GROUP BY sl.product_id`, [poId])).rows.map((r) => [r.product_id, Number(r.qty)]));
    const lines = rows.map((r) => ({ ...r, ...avail.get(String(r.material_id)), issued_qty: net.get(r.material_id) || 0, own_pending: own.get(r.material_id) || 0 }));
    res.json({ data: { materials_issued: po.materials_issued, slip, lines, can_return: sources.some((r) => remaining(r) > 1e-6) } });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy NVL cần cung cấp' }); }
};

// Thay danh sách NVL cần cung cấp của lệnh. GIỮ requested_initial theo NVL (cột này chỉ tăng khi xuất, không mất khi sửa danh sách).
// NN-1: SL từng dòng NVL cần cung cấp — rỗng = 0 (dòng chưa nhập kg, như trước); có nhập thì ≥ 0, ≤ giới hạn.
function plannedLinesError(lines) {
  for (const [k, l] of lines.entries()) {
    if (l.qty === undefined || l.qty === null || l.qty === '') continue;
    const e = qtyError(l.qty, { allowZero: true });
    if (e) return `Dòng NVL ${k + 1}: ${e}`;
  }
  return null;
}

async function replacePlannedLines(client, poId, lines) {
  const keep = new Map((await client.query(
    `SELECT material_id, SUM(requested_initial) AS ri FROM production_order_materials
      WHERE production_order_id = $1 AND requested_initial IS NOT NULL GROUP BY material_id`, [poId])).rows.map((r) => [r.material_id, r.ri]));
  // R1 (lệnh mới): NVL đã có định mức / còn NVL đã xuất mà bị bỏ khỏi danh sách → GIỮ dòng (qty 0) để không mất
  // requested_initial (tiêu hao, phần phải trả tính theo nó). Lệnh cũ: xóa như trước.
  const strict = isNewFlow((await client.query(`SELECT nvl_strict FROM production_orders WHERE id = $1`, [poId])).rows[0]);
  const kept = [];
  if (strict) {
    const listed = new Set(lines.map((l) => l.material_id));
    const net = netByProduct(await orderSources(client, poId));
    const old = (await client.query(
      `SELECT DISTINCT ON (material_id) material_id, unit, note FROM production_order_materials
        WHERE production_order_id = $1 ORDER BY material_id, created_at, id`, [poId])).rows;
    for (const o of old) {
      if (listed.has(o.material_id)) continue;
      if (Number(keep.get(o.material_id) || 0) > 0 || (net.get(o.material_id) || 0) > 1e-6) kept.push({ material_id: o.material_id, qty: 0, unit: o.unit, note: o.note });
    }
  }
  await client.query(`DELETE FROM production_order_materials WHERE production_order_id = $1`, [poId]);
  for (const l of [...lines, ...kept]) await client.query(
    `INSERT INTO production_order_materials (production_order_id, material_id, qty, unit, note, requested_initial) VALUES ($1,$2,$3,$4,$5,$6)`,
    [poId, l.material_id, Number(l.qty) || 0, upUnit(l.unit), l.note || null, keep.get(l.material_id) ?? null]);
}

// POST /api/production-orders/check-material-cap — kiểm trần NVL TRƯỚC khi lưu lệnh (không ghi gì).
// body { id?, quantity, unit, lines:[{material_id, qty, unit}] } → { message: câu lỗi | null }.
exports.checkMaterialCap = async (req, res) => {
  const b = req.body || {};
  const lines = (Array.isArray(b.lines) ? b.lines : []).filter((l) => l && l.material_id);
  if (b.id != null && b.id !== '' && !UUID_RE.test(String(b.id))) return res.status(400).json({ message: 'Mã lệnh không hợp lệ.' });
  const qErr = qtyError(b.quantity, { label: 'Số lượng lệnh' });
  if (qErr) return res.status(400).json({ message: qErr });
  const badLine = plannedLinesError(lines);
  if (badLine) return res.status(400).json({ message: badLine });
  try {
    res.json({ message: await previewInputCap(db, { orderId: b.id || null, quantity: Number(b.quantity), unit: b.unit, lines }) });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi kiểm NVL' }); }
};

// POST /api/production-orders/:id/planned-materials — lưu danh sách NVL cần cung cấp (thay thế)
exports.savePlannedMaterials = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    const lines = (Array.isArray(req.body.lines) ? req.body.lines : []).filter((l) => l && l.material_id);
    const badLine = plannedLinesError(lines);
    if (badLine) return res.status(400).json({ message: badLine });
    if (new Set(lines.map((l) => l.material_id)).size < lines.length) return res.status(400).json({ message: 'Danh sách có NVL bị trùng — mỗi NVL chỉ nhập 1 dòng.' });
    await client.query('BEGIN');
    // Khóa phiếu rồi đến lệnh (cùng thứ tự với xác nhận phiếu): phiếu đang xác nhận thì chờ xong mới tính phần thiếu
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(`SELECT status, nvl_strict FROM production_orders WHERE id = $1 FOR UPDATE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    if (po.status === 'Đã hủy') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Lệnh đã Hủy — không sửa được NVL.' }); }
    // Lệnh mới: chỉ nhận sản phẩm loại NVL (lệnh cũ giữ như trước)
    const notNvl = isNewFlow(po) ? await nonMaterialError(client, lines) : null;
    if (notNvl) { await client.query('ROLLBACK'); return res.status(400).json({ message: notNvl }); }
    const baseline = await storedInputKg(client, poId); // tổng trước khi sửa: đã vượt trần từ trước thì chỉ chặn khi tăng
    await replacePlannedLines(client, poId, lines);
    const capErr = await inputCapError(client, poId, { baseline }); // trần NVL đầu vào (lệnh mới KG/GRAM)
    if (capErr) { await client.query('ROLLBACK'); return res.status(400).json({ message: capErr }); }
    await syncPendingSlip(client, poId); // phiếu Chờ xuất của lệnh cập nhật đè theo danh sách mới
    await client.query('COMMIT');
    res.json({ message: 'Đã lưu NVL cần cung cấp', count: lines.length });
  } catch (err) { await client.query('ROLLBACK'); console.error(err); if (stockErrorResponse(res, err)) return; res.status(500).json({ message: 'Lỗi khi lưu NVL cần cung cấp' }); }
  finally { client.release(); }
};

// POST /api/production-orders/:id/request-materials — YÊU CẦU NVL: tạo PHIẾU "Chờ xuất" cho phần còn thiếu (lần đầu hoặc bổ sung)
exports.requestMaterials = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (Array.isArray(req.body?.lines)) {
    const badLine = plannedLinesError(req.body.lines.filter((l) => l && l.material_id));
    if (badLine) return res.status(400).json({ message: badLine });
  }
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    // E3: đọc + KHÓA lệnh trong transaction — 2 lần bấm đồng thời: lần sau chờ rồi thấy materials_issued = TRUE
    // Lệnh nvl_strict: khóa này còn là chốt chống xuất 2 lần (T7) — lần sau chờ, rồi thấy phần thiếu = 0.
    // R7: khóa phiếu xuất của lệnh TRƯỚC lệnh — cùng thứ tự với createMaterialReturn / finish / savePlannedMaterials.
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT order_code, materials_issued, status, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    const strict = isNewFlow(po);
    if (['Đã hủy', 'Hoàn thành'].includes(po.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Lệnh sản xuất đang "${po.status}" — không yêu cầu xuất NVL được.` });
    }
    const pending = (await client.query(`SELECT slip_code FROM outbound_slips WHERE prod_order_id = $1 AND status = 'Chờ xuất' LIMIT 1`, [poId])).rows[0];
    if (pending) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Lệnh đang có phiếu ${pending.slip_code} chờ xuất — hãy sửa danh sách NVL, phiếu sẽ tự cập nhật.` }); }

    // Lưu danh sách gửi kèm (nếu có) trước khi tạo phiếu
    // Tổng trước khi sửa danh sách: đã vượt trần từ trước thì chỉ chặn khi tăng (không gửi danh sách → tổng không đổi)
    const baseline = await storedInputKg(client, poId);
    if (Array.isArray(req.body.lines)) {
      const lines = req.body.lines.filter((l) => l && l.material_id);
      if (new Set(lines.map((l) => l.material_id)).size < lines.length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Danh sách có NVL bị trùng — mỗi NVL chỉ nhập 1 dòng.' }); }
      const notNvl = strict ? await nonMaterialError(client, lines) : null; // lệnh mới: chỉ sản phẩm loại NVL
      if (notNvl) { await client.query('ROLLBACK'); return res.status(400).json({ message: notNvl }); }
      await replacePlannedLines(client, poId, lines);
    }
    // Trần NVL đầu vào (lệnh mới KG/GRAM) — cả lần đầu và bổ sung, trước khi xuất; đã vượt từ trước thì chỉ chặn khi tăng
    const capErr = await inputCapError(client, poId, { baseline });
    if (capErr) { await client.query('ROLLBACK'); return res.status(400).json({ message: capErr }); }

    const plan = await materialNeeds(client, poId);
    if (!plan.length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'NVL đã xuất đủ theo danh sách (hoặc chưa có NVL) — không có gì để yêu cầu thêm.' }); }

    const nvlLoc = (await client.query(
      `SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
       WHERE w.warehouse_type = 'NVL' AND l.is_deleted = FALSE AND w.is_deleted = FALSE
       ORDER BY ${whOutboundOkSql('w', 'l')} DESC, l.created_at LIMIT 1`)).rows[0]?.id || null;
    if (!nvlLoc) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Hệ thống chưa có Kho Nguyên vật liệu.' }); }
    // Lệnh cũ: kiểm khả dụng trước khi giữ phiếu Chờ xuất. Lệnh mới: issueSlipFIFO tự kiểm + báo từng NVL thiếu.
    if (!strict) await assertAvailable(client, plan.map((l) => ({ product_id: l.material_id, qty: l.need, location_id: nvlLoc })));

    // Sinh mã phiếu PXK00001… (D1: khóa theo bảng — tạo đồng thời không trùng mã)
    const slipCode = await nextSlipCode(client);

    // Lệnh cũ — 2 BƯỚC: phiếu "CHỜ XUẤT", App Kho xác nhận (confirmOutboundSlip) mới trừ tồn.
    // Lệnh mới (nvl_strict) — phiếu "ĐÃ XUẤT" + trừ tồn FIFO ngay trong transaction này; thiếu thì ROLLBACK cả phiếu.
    const slip = (await client.query(
      `INSERT INTO outbound_slips (slip_code, purpose, location_id, prod_order_id, status, note, created_by, confirmed_at)
       VALUES ($1,'Xuất cho sản xuất',$2,$3,$6,$4,$5, CASE WHEN $7::boolean THEN now() END) RETURNING id, slip_code`,
      [slipCode, nvlLoc, poId, `Xuất NVL cho lệnh ${po.order_code}`, req.userId || null, strict ? 'Đã xuất' : 'Chờ xuất', strict])).rows[0];

    // Ghi dòng phiếu theo SL YÊU CẦU (FIFO + trừ kho lúc xuất)
    for (const l of plan) await client.query(
      `INSERT INTO outbound_slip_lines (slip_id, product_id, quantity, unit, lot_code, note) VALUES ($1,$2,$3,$4,'',$5)`,
      [slip.id, l.material_id, l.need, upUnit(l.unit), l.note || null]);

    if (strict) {
      try { await issueSlipFIFO(client, slip.id); } catch (e) {
        if (!(e instanceof SlipIssueError)) throw e;
        await client.query('ROLLBACK');
        return res.status(e.status).json(e.shortages ? { message: e.message, shortages: e.shortages } : { message: e.message });
      }
      // Spec 10.9: requested_initial (định mức) = MAX(định mức cũ, SL trong danh sách) — chỉ tăng khi tăng số kg trong danh sách;
      // trả NVL rồi xin lại chỉ bù phần đã trả, không tăng định mức. Không giảm khi trả NVL (QT4).
      for (const l of plan) await client.query(
        `UPDATE production_order_materials SET requested_initial = GREATEST(COALESCE(requested_initial, 0), $3::numeric)
          WHERE id = (SELECT id FROM production_order_materials WHERE production_order_id = $1 AND material_id = $2
                       ORDER BY created_at, id LIMIT 1)`, [poId, l.material_id, Number(l.qty)]);
      await client.query(`UPDATE production_orders SET materials_issued = TRUE, status = 'Đang sản xuất' WHERE id = $1`, [poId]);
      await recomputeOrder(client, poId); // đồng bộ trạng thái đơn hàng
      await client.query('COMMIT');
      return res.json({ message: `Đã xuất NVL phiếu ${slip.slip_code} — lệnh ${po.order_code} chuyển sang "Đang sản xuất".`, slip_code: slip.slip_code, slip_id: slip.id, count: plan.length });
    }

    // Đánh dấu lệnh đã có phiếu NVL
    await client.query(`UPDATE production_orders SET materials_issued = TRUE WHERE id = $1`, [poId]);
    await client.query('COMMIT');
    res.json({ message: `Đã tạo phiếu xuất kho ${slip.slip_code} (Chờ xuất). Vào Kho → Xuất kho để xác nhận trừ tồn.`, slip_code: slip.slip_code, slip_id: slip.id, count: plan.length });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi yêu cầu NVL — vui lòng thử lại hoặc báo quản trị.' }); // không trả chi tiết CSDL
  }
  finally { client.release(); }
};

// GET /api/production-orders/:id/material-returns — phần NVL đã xuất còn trả được + các phiếu trả đã lập
exports.materialReturns = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const lines = await orderSources(db, req.params.id);
    const returns = (await db.query(
      `SELECT r.return_code, r.reason, r.note, r.created_by_name, r.created_at, COALESCE(SUM(i.quantity), 0) AS total_qty
         FROM material_returns r LEFT JOIN material_return_items i ON i.return_id = r.id
        WHERE r.production_order_id = $1 GROUP BY r.id ORDER BY r.created_at DESC`, [req.params.id])).rows;
    res.json({ data: { lines, returns } });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy dữ liệu trả NVL' }); }
};

// POST /api/production-orders/:id/material-returns  body { note, items: [{ trx_id, quantity }] } — trả NVL thừa về kho
exports.createMaterialReturn = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  // NN-1: dòng có nhập số (khác rỗng/0) thì phải hợp lệ; dòng 0/rỗng bỏ qua như trước
  const raw = (Array.isArray(req.body?.items) ? req.body.items : []).filter((x) => x && x.quantity !== undefined && x.quantity !== null && x.quantity !== '' && Number(x.quantity) !== 0);
  for (const x of raw) { const e = qtyError(x.quantity, { label: 'Số lượng trả' }); if (e) return res.status(400).json({ message: e }); }
  const items = raw.map((x) => ({ ...x, quantity: roundQty(x.quantity) }));
  if (!items.length) return res.status(400).json({ message: 'Nhập số lượng trả cho ít nhất 1 dòng.' });
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(`SELECT id, order_code, status, quantity, nvl_strict, close_reason FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    if (po.status === 'Đã hủy') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Lệnh đã Hủy — NVL đã được trả khi hủy lệnh.' }); }
    // D14 — LỆNH ĐÃ ĐÓNG = ĐÃ CHỐT SỔ, không trả NVL được nữa. Chặn MỘT CHIỀU (chủ dự án chốt
    // 2026-12-08): "trả rồi mới đóng" VẪN CHO QUA (bên đóng thấy không còn gì để trả → hao hụt 0,
    // sổ đúng); chỉ chặn "đóng rồi mới trả".
    // Vì sao: khi đóng, phần NVL chưa dùng mà không trả đã được ghi thành HAO HỤT (có lý do, vượt
    // ngưỡng thì phải duyệt). Cho trả thêm sau đó thì kho +N trong khi hao hụt N vẫn nằm đó → sổ
    // THỪA N so với số thực xuất. Bản ghi hao hụt có thể đã được duyệt nên KHÔNG sửa nó; chặn ở
    // đây là chỗ đúng. Người dùng muốn trả thật thì bấm "Hủy hoàn thành" rồi trả.
    // Đọc close_reason SAU khi đã lấy khóa FOR UPDATE ở trên — đọc trước khóa là lại đọc số cũ.
    if (po.close_reason != null) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 'ORDER_CLOSED',
        message: `Lệnh ${po.order_code} đã đóng — bấm "Hủy hoàn thành" trước nếu muốn trả NVL.`,
      });
    }
    const sources = await orderSources(client, poId);
    const byId = new Map(sources.map((r) => [r.trx_id, r]));
    const picks = [];
    const taken = new Map(); // TC8: cộng dồn theo dòng nguồn — tách 1 dòng thành nhiều mục cũng không trả vượt
    for (const it of items) {
      const source = byId.get(it.trx_id);
      if (!source) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Dòng trả không thuộc lệnh này — vui lòng tải lại.' }); }
      const quantity = Number(it.quantity);
      const sofar = (taken.get(source.trx_id) || 0) + quantity;
      taken.set(source.trx_id, sofar);
      if (!Number.isFinite(quantity) || sofar > remaining(source) + 1e-6) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: `${source.product_code} ${source.product_name}: chỉ còn trả được ${remaining(source).toLocaleString('vi-VN')}.` });
      }
      picks.push({ source, quantity });
    }
    // Spec 10.13 (lệnh mới): tổng trả mỗi NVL trong phiếu ≤ Còn lại theo QT4 — tính SAU khi đã khóa phiếu + lệnh,
    // nên request đồng thời thứ hai chờ và thấy phần vừa trả. Cùng định nghĩa với màn chi tiết / canComplete.
    if (isNewFlow(po)) {
      const { perMaterial } = await getIssuedState(client, poId);
      const cons = computeConsumption(po, perMaterial, await producedQtyLastStage(client, poId));
      if (cons) {
        const left = new Map(cons.map((c) => [c.product_id, c.remaining]));
        const want = new Map();
        for (const p of picks) want.set(p.source.product_id, (want.get(p.source.product_id) || 0) + p.quantity);
        for (const [pid, q] of want) {
          const can = roundQty(left.get(pid) || 0);
          if (q > can + EPS) {
            const src = picks.find((p) => p.source.product_id === pid).source;
            await client.query('ROLLBACK');
            return res.status(400).json({ message: `${src.product_code} ${src.product_name}: chỉ còn trả được ${can.toLocaleString('vi-VN')} (Còn lại = đã xuất − đã trả − tiêu hao).` });
          }
        }
      }
    }
    // Giảm danh sách cần phần vượt quá chênh lệch sẵn có — nếu không, phần vừa trả sẽ bị tính là "còn thiếu"
    const net = netByProduct(sources);
    const returned = new Map();
    for (const p of picks) returned.set(p.source.product_id, (returned.get(p.source.product_id) || 0) + p.quantity);
    for (const [pid, r] of returned) {
      const plan = (await client.query(`SELECT id, qty FROM production_order_materials WHERE production_order_id = $1 AND material_id = $2 ORDER BY created_at LIMIT 1`, [poId, pid])).rows[0];
      if (!plan) continue;
      const excess = Math.max((net.get(pid) || 0) - Number(plan.qty), 0);
      const cut = Math.max(r - excess, 0);
      if (cut > 0) await client.query(`UPDATE production_order_materials SET qty = GREATEST(qty - $2::numeric, 0) WHERE id = $1`, [plan.id, cut]);
    }
    const code = await postReturn(client, { orderId: poId, reason: `Trả NVL thừa LSX ${po.order_code}`, note: req.body.note || null, picks });
    await syncPendingSlip(client, poId);
    // Lệnh mới đang SX: trả xong phần còn lại mà đã đạt mức đủ → tự Hoàn thành (plan câu hỏi mở 3)
    if (isNewFlow(po) && po.status === 'Đang sản xuất') await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.status(201).json({ message: `Đã lập phiếu ${code} và nhập NVL về kho.`, return_code: code });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi trả NVL' });
  } finally { client.release(); }
};

// POST /api/production-orders/:id/finish — "Kết thúc lệnh" (chỉ lệnh mới, đang SX): còn NVL chưa trả → 400 hướng dẫn trả NVL;
// hết NVL → Hoàn thành (kể cả chưa đủ sản lượng, spec 10.2).
exports.finish = async (req, res) => {
  const poId = req.params.id;
  if (!UUID_RE.test(String(poId || ''))) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    // Cùng thứ tự khóa với createMaterialReturn: phiếu xuất của lệnh → lệnh
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(`SELECT id, order_code, status, quantity, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    if (!isNewFlow(po)) return bail(400, { message: `Lệnh ${po.order_code} theo cách cũ — "Kết thúc lệnh" chỉ dùng cho lệnh xuất NVL ngay.` });
    if (po.status !== 'Đang sản xuất') return bail(400, { message: `Lệnh ${po.order_code} đang "${po.status}" — chỉ kết thúc được lệnh Đang sản xuất.` });
    // Spec 10.8: còn dòng phân công đang chạy (RUN_TASK_STATUSES) → chặn, nêu rõ từng dòng
    const running = (await client.query(
      `SELECT t.stage, t.status, t.assigned_worker, t.planned_date::text AS planned_date, m.machine_code
         FROM production_tasks t LEFT JOIN machines m ON m.id = t.machine_id
        WHERE t.production_order_id = $1 AND t.status = ANY($2::text[]) ORDER BY t.seq, t.id`, [poId, [...RUN_TASK_STATUSES]])).rows;
    if (running.length) {
      const desc = running.map((t) => {
        const extra = [t.assigned_worker && `công nhân ${t.assigned_worker}`, t.machine_code && `máy ${t.machine_code}`, t.planned_date && `ngày ${t.planned_date.split('-').reverse().join('/')}`].filter(Boolean);
        return `${t.stage} (${t.status}${extra.length ? ', ' + extra.join(', ') : ''})`;
      }).join('; ');
      return bail(400, { code: 'RUNNING_TASKS', message: `Lệnh ${po.order_code} còn dòng phân công đang chạy — ${desc}. Hãy hoàn thành hoặc hủy các dòng này ở mục Phân công rồi bấm "Kết thúc lệnh" lại.` });
    }
    const { ok, left } = await canComplete(client, po);
    if (!ok) {
      const names = new Map((await client.query(`SELECT id, product_code, product_name, unit FROM products WHERE id = ANY($1)`, [left.map((l) => l.product_id)])).rows.map((p) => [p.id, p]));
      const materials = left.map((l) => { const p = names.get(l.product_id) || {}; return { product_id: l.product_id, product_code: p.product_code, product_name: p.product_name, unit: p.unit, remaining: l.remaining }; });
      const list = materials.map((m) => `${m.product_code} ${m.product_name}: còn ${Number(m.remaining.toFixed(3)).toLocaleString('vi-VN')} ${m.unit || ''}`.trim()).join('; ');
      return bail(400, { message: `Lệnh ${po.order_code} còn NVL chưa trả — ${list}. Hãy lập phiếu trả NVL cho phần còn lại rồi bấm "Kết thúc lệnh" lại.`, materials });
    }
    await client.query(`UPDATE production_orders SET status = 'Hoàn thành' WHERE id = $1`, [poId]);
    await recomputeOrder(client, poId); // đồng bộ đơn hàng (lệnh mới Hoàn thành giữ nguyên)
    await client.query('COMMIT');
    res.json({ message: `Đã kết thúc lệnh ${po.order_code}.` });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err);
    res.status(500).json({ message: 'Lỗi khi kết thúc lệnh' });
  } finally { client.release(); }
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
      `SELECT po.id, po.order_code, po.nvl_strict, po.status AS po_status, t.status AS task_status
       FROM production_tasks t JOIN production_orders po ON po.id = t.production_order_id
       WHERE t.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [taskId])).rows[0];
    if (!own) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lô' }); }
    if (own.po_status === 'Đã hủy') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Lệnh sản xuất đã Hủy — không cập nhật lô được.' });
    }
    // Dòng ĐÃ Hoàn thành thì bất biến (khóa toàn bộ) — không đổi trạng thái qua đường này.
    if (own.task_status === 'Hoàn thành') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Dòng đã Hoàn thành — đã khóa. Admin có thể "Hủy hoàn thành" ở màn chi tiết lệnh nếu cần sửa.' });
    }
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
              planned_end_date, assigned_team, assigned_worker, status, seq, note, assigned_worker_id, posted_qty, output_product_id, roll_code
       FROM production_tasks WHERE production_order_id = $1`, [poId])).rows;
    const doneByCode = new Map(prevRows.filter(r => r.status === 'Hoàn thành').map(r => [r.task_code, r]));
    let maxSuffix = 0;
    for (const r of prevRows) { const m = /-(\d+)$/.exec(r.task_code || ''); if (m) maxSuffix = Math.max(maxSuffix, Number(m[1])); }

    const incomingCodes = new Set(tasks.filter((t) => t.task_code).map((t) => t.task_code));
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
    tasks.forEach(t => { actByStage[t.stage] = (actByStage[t.stage] || 0) + (Number(t.actual_qty) || 0); });
    const badAct = Object.entries(actByStage).find(([, s]) => s > cap + 1e-6);
    if (badAct) return bail(400, `SL thực cộng dồn công đoạn ${badAct[0]} (${badAct[1]}) vượt quá 150% SL cần sản xuất (${po.quantity} → tối đa ${cap}).`);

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
    await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.json({ message: 'Đã lưu phân công', count: tasks.length });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: clientMessage(err, 'Lỗi khi lưu phân công') });
  } finally { client.release(); }
};

// GET /api/production-orders/:id/roll-availability — tồn cuộn khả dụng ở BTP khớp thông số lệnh
// (ưu tiên lô của chính lệnh, rồi FIFO) — cho màn Cắt.
exports.rollAvailability = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const po = (await db.query(
      `SELECT po.id, po.order_code, po.product_id, po.specs, p.product_type FROM production_orders po
       JOIN products p ON p.id = po.product_id WHERE po.id = $1 AND po.is_deleted = FALSE`, [req.params.id])).rows[0];
    if (!po) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    // Cuộn khả dụng = sản phẩm đầu ra của dòng Thổi trong lệnh (mặc định cấu hình nếu chưa có Thổi)
    let rollId; try { rollId = await resolveCutRollProduct(db, po); } catch { rollId = null; }
    if (!rollId) return res.json({ data: { spec_label: specLabel(po.specs), total_kg: 0, lots: [] } });
    const specKey = buildSpecKey(po.specs || {});
    const { rows } = await db.query(`
      SELECT s.lot_code, s.quantity::numeric AS qty, s.created_at, w.name AS location, s.location_id
      FROM inventory_stock s
      JOIN locations l  ON l.id = s.location_id
      JOIN warehouses w ON w.id = l.warehouse_id
      WHERE s.product_id = $1 AND s.spec_key = $2 AND w.warehouse_type = 'BTP' AND s.quantity > 0
        AND ${whOutboundOkSql('w', 'l')}
      ORDER BY (s.lot_code = $3) DESC, s.created_at ASC`, [rollId, specKey, po.order_code]);
    const total = rows.reduce((s, r) => s + Number(r.qty), 0);
    // Tồn theo cuộn: thêm cuộn con + phần "Không rõ cuộn" của từng lô (trường mới, trường cũ giữ nguyên)
    const lots = [];
    for (const r of rows) {
      const rl = await rollsLib.listRolls(db, { product_id: rollId, location_id: r.location_id, spec_key: specKey, lot_code: r.lot_code });
      lots.push({ lot_code: r.lot_code, location: r.location, qty: Number(r.qty), created_at: r.created_at, is_own: r.lot_code === po.order_code,
        rolls: rl.rolls, unknown_qty: rl.unknown_qty });
    }
    res.json({ data: { spec_label: specLabel(po.specs), total_kg: total, lots } });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy tồn cuộn khả dụng' }); }
};

// POST /api/production-orders/:id/complete-tasks — hoàn thành nhiều dòng phân công trong MỘT transaction.
// Body: { tasks: [{ task_code, roll_finish_lots?: string[] }] }. Thiếu máy/công nhân/SL thực → chặn, không ghi dòng nào.
exports.completeTasks = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    const items = Array.isArray(req.body.tasks) ? req.body.tasks.filter(t => t && t.task_code) : [];
    if (!items.length) return res.status(400).json({ message: 'Chưa chọn dòng nào để hoàn thành.' });
    const finishByCode = new Map(items.map(it => [it.task_code, Array.isArray(it.roll_finish_lots) ? it.roll_finish_lots : []]));

    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const po = (await client.query(
      `SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, po.status, po.nvl_strict, p.product_type, p.product_code
       FROM production_orders po JOIN products p ON p.id = po.product_id
       WHERE po.id = $1 AND po.is_deleted = FALSE FOR UPDATE OF po`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');
    if (po.status === 'Đã hủy') return bail(400, 'Lệnh đã Hủy — không hoàn thành được.');
    await assertCanRecordOutput(client, po); // QT3

    const rawCodes = [...finishByCode.keys()];
    const rows = (await client.query(
      `SELECT * FROM production_tasks WHERE production_order_id = $1 AND task_code = ANY($2::text[]) FOR UPDATE`,
      [poId, rawCodes])).rows;
    const byCode = new Map(rows.map(r => [r.task_code, r]));
    // Ghi kho Thổi TRƯỚC Cắt (bất kể thứ tự client gửi): cuộn vừa thổi phải có trong BTP để Cắt cùng đợt trừ được.
    const stageRank = (c) => { const s = byCode.get(c)?.stage; return s === 'Thổi' ? 0 : s === 'Cắt' ? 2 : 1; };
    const codes = [...rawCodes].sort((a, b) => stageRank(a) - stageRank(b));

    // Kiểm tra TẤT CẢ trước (báo gộp), rồi mới ghi — thiếu một dòng thì không dòng nào được ghi.
    const problems = [];
    for (const code of codes) {
      const t = byCode.get(code);
      if (!t) { problems.push(`${code} (không tìm thấy)`); continue; }
      if (t.status === 'Hoàn thành') { problems.push(`${code} (đã hoàn thành)`); continue; }
      const lacks = [];
      if (!t.machine_id) lacks.push('máy');
      if (!t.assigned_worker) lacks.push('công nhân');
      if (!(Number(t.actual_qty) > 0)) lacks.push('SL thực');
      if (lacks.length) problems.push(`${t.stage} ${code} (thiếu: ${lacks.join(', ')})`);
    }
    if (problems.length) return bail(400, `Không thể hoàn thành — các dòng chưa đủ điều kiện: ${problems.join('; ')}.`);

    for (const code of codes) {
      const t = byCode.get(code);
      const outQty = await postTaskStock(client, po, t, finishByCode.get(code) || []);
      await client.query(`UPDATE production_tasks SET status = 'Hoàn thành', posted_qty = $2 WHERE id = $1`, [t.id, outQty]);
    }
    const result = await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.json({ message: `Đã hoàn thành ${codes.length} dòng`, ...result });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi hoàn thành phân công') });
  } finally { client.release(); }
};

// POST /api/production/tasks/:taskId/reopen — Admin "Hủy hoàn thành" một dòng, hoàn kho đúng như đã ghi.
exports.reopenTask = async (req, res) => {
  const client = await db.pool.connect();
  try {
    if (!req.user || !req.user.is_admin) return res.status(403).json({ message: 'Chỉ Admin được hủy hoàn thành.' });
    const taskId = req.params.taskId;
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    const row = (await client.query(
      `SELECT t.*, po.order_code, po.product_id, po.specs, po.sales_order_id, p.product_type
       FROM production_tasks t
       JOIN production_orders po ON po.id = t.production_order_id AND po.is_deleted = FALSE
       JOIN products p ON p.id = po.product_id
       WHERE t.id = $1 FOR UPDATE OF t, po`, [taskId])).rows[0];
    if (!row) return bail(404, 'Không tìm thấy dòng phân công');
    if (row.status !== 'Hoàn thành') return bail(400, 'Dòng chưa Hoàn thành — không cần hủy.');
    // Tiêu chí 15 (R5): đơn đã đóng thì phải "Hủy hoàn thành" ĐƠN trước — mở từ ngoài vào trong.
    // Cùng câu chặn với "Hủy hoàn thành" cấp lệnh (closingController._closedOrderBlock).
    const soBlock = await require('./closingController')._closedOrderBlock(client, row.sales_order_id);
    if (soBlock) return bail(400, soBlock);

    const q = Number(row.posted_qty) || 0;
    const specs = row.specs || {};
    const specKey = buildSpecKey(specs);
    const rollId = await getRollProductId(client);
    // K-10: hoàn kho ở ĐÚNG vị trí đã nhập lúc hoàn thành (posted_location_id), không phải vị trí mặc định hiện tại.
    // Dữ liệu cũ chưa ghi vị trí → tìm vị trí (đúng loại kho) đang giữ lô của lệnh, đủ số lượng; cuối cùng mới về mặc định.
    const postedLoc = async (productId, whType) => {
      if (row.posted_location_id) return row.posted_location_id;
      const hit = (await client.query(
        `SELECT s.location_id FROM inventory_stock s
           JOIN locations l ON l.id = s.location_id JOIN warehouses w ON w.id = l.warehouse_id
          WHERE s.product_id = $1 AND s.spec_key = $2 AND s.lot_code = $3 AND w.warehouse_type = $4 AND s.quantity >= $5
          ORDER BY s.quantity DESC LIMIT 1`, [productId, specKey, row.order_code, whType, q - 1e-6])).rows[0]?.location_id;
      return hit || locOf(client, whType);
    };

    if (row.stage === 'Thổi') {
      const outProduct = row.output_product_id || (row.product_type === 'Bán thành phẩm' ? row.product_id : rollId);
      const btpLoc = await postedLoc(outProduct, 'BTP');
      // Khóa lô RỒI cuộn (cùng thứ tự applyStock) trước khi kiểm — Cắt / xuất / chuyển kho chạy cùng lúc phải xếp hàng
      const blowLot = { product_id: outProduct, location_id: btpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, blowLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return bail(400, 'Cuộn của lần thổi này đã được cắt / bán — hãy "Hủy hoàn thành" dòng Cắt trước.');
      }
      // TỒN THEO CUỘN (Q5 + cổng B 2026-11-17): dòng có mã cuộn mà cuộn không còn NGUYÊN ở đúng vị trí đã nhập (không thấy
      // cuộn, đã bị cắt / chuyển kho / xuất / giao dù một phần) → chặn. Còn nguyên → bỏ cuộn (mã vẫn gắn với dòng).
      // Dòng cũ không mã cuộn (trước cập nhật) → chỉ kiểm lô như trước.
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return bail(400, `Cuộn ${row.roll_code} không còn nguyên ở kho đã nhập (đã bị cắt, chuyển kho, xuất hoặc giao một phần) — không hủy hoàn thành được. Hãy "Hủy hoàn thành" dòng Cắt / đảo phiếu liên quan trước.`);
      }
      await rollsLib.removeRoll(client, blowLot, row.roll_code);
      await applyStock(client, {
        product_id: outProduct, location_id: btpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Thổi — ${row.task_code}`,
      });
    } else if (row.stage === 'Cắt') {
      const cutOutput = row.output_product_id || row.product_id; // bao bì đầu ra đã nhập TP
      const tpLoc = await postedLoc(cutOutput, 'TP');
      // Khóa lô TP RỒI cuộn TP (cùng thứ tự applyStock) trước khi kiểm
      const cutLot = { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, cutLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return bail(400, 'Bao bì của lần cắt này đã được giao / dùng tiếp — không hủy hoàn thành được.');
      }
      // Cổng B 2026-11-17: cuộn TP của dòng đã xuất / giao / chuyển kho dù một phần → chặn (không trừ nhầm cuộn TP khác)
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return bail(400, `Bao bì ${row.roll_code} không còn nguyên ở kho đã nhập (đã giao, xuất hoặc chuyển kho một phần) — không hủy hoàn thành được.`);
      }
      // Trừ lại bao bì ở TP — bỏ cuộn TP của dòng trước để phần trừ rơi đúng vào nó (không trừ nhầm cuộn khác)
      await rollsLib.removeRoll(client, cutLot, row.roll_code);
      await applyStock(client, {
        product_id: cutOutput, location_id: tpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Cắt — ${row.task_code}` });
      // Hoàn lại cuộn vào đúng lô đã trừ (gồm cả phần hao hụt)
      const usage = (await client.query(
        `SELECT * FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code])).rows;
      for (const u of usage) {
        const back = Number(u.qty_used) + Number(u.qty_written_off);
        if (back > 1e-6) await applyStock(client, {
          product_id: u.roll_product_id, location_id: u.location_id, delta: back, unit: 'kg',
          specs: u.specs || specs, spec_key: u.spec_key, lot_code: u.lot_code,
          prod_order_id: row.production_order_id, clampZero: false,
          trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hoàn cuộn (hủy hoàn thành Cắt ${row.task_code})` });
        if (back > 1e-6 && u.roll_code) await rollsLib.restoreRolls(client,
          { product_id: u.roll_product_id, location_id: u.location_id, spec_key: u.spec_key, lot_code: u.lot_code },
          [{ roll_code: u.roll_code, qty: back }]);
      }
      await client.query(`DELETE FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code]);
    }

    await client.query(`UPDATE production_tasks SET status = 'Đang sản xuất', posted_qty = 0, posted_location_id = NULL WHERE id = $1`, [taskId]);
    await recomputeOrder(client, row.production_order_id, { reopen: true });
    await client.query('COMMIT');
    res.json({ message: 'Đã hủy hoàn thành dòng và hoàn kho.' });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err); if (stockErrorResponse(res, err)) return;
    res.status(400).json({ message: clientMessage(err, 'Lỗi khi hủy hoàn thành') });
  } finally { client.release(); }
};

// Dùng cho Báo cáo sản lượng (/reports/output): cùng cột với danh sách lệnh.
exports.SELECT_JOIN = SELECT_JOIN;
// Test race (tests/rolls.race.test.js) gọi trực tiếp để điều khiển 2 transaction.
exports._postTaskStock = postTaskStock;
// R5 (closingController): dùng lại recomputeOrder, không nhân bản code tính trạng thái lệnh.
exports._recomputeOrder = recomputeOrder;
