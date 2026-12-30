// backend/src/modules/production/materialPlanService.js — NVL định mức / NVL kế hoạch của lệnh.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { upUnit } = require('../../core/lib/units');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const { stockAvailability, assertAvailable } = require('../../core/lib/availability');
const { orderSources, remaining, netByProduct, postReturn, materialNeeds, syncPendingSlip } = require('../../core/lib/materialReturns');
const { assertHeld } = require('../../core/lib/orderLock');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { qtyError, roundQty } = require('../../core/lib/qty');
const { EPS, computeConsumption, getIssuedState, producedQtyLastStage, nonMaterialError, inputCapError, previewInputCap, storedInputKg } = require('./materialGate');
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));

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
    await assertHeld(client, req, poId);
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
  } catch (err) { await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); if (stockErrorResponse(res, err)) return; res.status(500).json({ message: 'Lỗi khi lưu NVL cần cung cấp' }); }
  finally { client.release(); }
};

// Dùng chung với các file khác của module production.
Object.assign(exports, { plannedLinesError, replacePlannedLines });
