// backend/src/modules/production/stockPostingService.js — Ghi kho khi công đoạn hoàn thành (Thổi nhập cuộn BTP, Cắt trừ cuộn nhập TP) + cuộn khả dụng.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { buildSpecKey, specValuesLabel } = require('../../core/lib/specs');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope } = require('../../core/lib/scopeGuard');
const { applyStock, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const rollsLib = require('../../core/lib/rolls');
const { allocRollCode } = rollsLib;
const hooks = require('../../core/hooks');   // P2-08: điểm mở rộng — lõi KHÔNG require extensions/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));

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
  // P2-08: ghi kho theo công đoạn là việc của EXTENSION (film-bag: Thổi nhập cuộn BTP, Cắt trừ cuộn
  // nhập TP) qua điểm mở rộng — lõi không rẽ nhánh theo tên công đoạn của khách.
  const posted = await hooks.call('production.stepCompleted', client, { po, task, finishLots, q });
  // Không extension nào nhận công đoạn này → TRUNG TÍNH: không ghi kho (đúng nhánh "công đoạn khác" trước đây).
  return posted === undefined ? 0 : posted;
}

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

// Dùng chung với các file khác của module production.
// extensions/film-bag (P2-08) cũng dùng resolveBlowOutput / resolveCutRollProduct.
Object.assign(exports, { getRollProductId, locOf, postTaskStock, resolveBlowOutput, resolveCutRollProduct });
