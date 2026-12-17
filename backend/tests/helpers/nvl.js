// tests/helpers/nvl.js — dựng lệnh nvl_strict + NVL có tồn tại vị trí kho NVL mà "Yêu cầu NVL" sẽ chọn.
const db = require('../../src/core/db');
const { uid } = require('./fixtures');
const { applyStock, whOutboundOkSql } = require('../../src/core/lib/stock');
const { mkWarehouse } = require('./rolls');

/** Vị trí kho NVL mà requestMaterials chọn (cùng câu chọn với controller); chưa có thì tạo. */
async function nvlLoc() {
  const pick = async () => (await db.query(
    `SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.warehouse_type = 'NVL' AND l.is_deleted = FALSE AND w.is_deleted = FALSE
     ORDER BY ${whOutboundOkSql('w', 'l')} DESC, l.created_at LIMIT 1`)).rows[0]?.id;
  return (await pick()) || (await mkWarehouse('NVL'), await pick());
}

/** NVL mới có `qty` KG tồn tại `loc`. */
async function mkMaterial(loc, qty) {
  const s = uid();
  const id = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit)
    VALUES ($1, $2, 'Nguyên vật liệu', 'KG') RETURNING id`, [`NM${s}`, `Hạt test ${s}`])).rows[0].id;
  if (qty > 0) {
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      await applyStock(c, { product_id: id, location_id: loc, delta: qty, unit: 'KG', specs: {}, lot_code: `L${s}`, trx_type: 'Nhập', ref_code: 'NVLTEST' });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  return id;
}

/** Lệnh SX (mặc định nvl_strict TRUE) SL 1000 KG, có sẵn danh sách NVL cần cung cấp. */
async function mkNvlOrder({ strict = true, status = 'Chờ duyệt', materials = [], world = null } = {}) {
  const s = uid();
  const product = world ? world.bag : (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, 'Cuộn NVL test', 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`, [`NP${s}`])).rows[0].id;
  const po = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit, status, nvl_strict, specs, spec_key)
    VALUES ($1, $2, 1000, 'KG', $3, $4, $5::jsonb, $6) RETURNING id, order_code`,
    [`NV${Date.now()}${s}`, product, status, strict, JSON.stringify(world ? world.specs : {}), world ? world.specKey : '||||'])).rows[0];
  for (const m of materials) await db.query(
    `INSERT INTO production_order_materials (production_order_id, material_id, qty, unit) VALUES ($1, $2, $3, 'KG')`, [po.id, m.id, m.qty]);
  return { ...po, product };
}

/**
 * Dòng phân công dựng SẴN bằng SQL — mô phỏng dòng lập cùng lệnh / dữ liệu cũ.
 * Cần vì API lưu phân công (PUT /production-orders/:id/tasks) nay CHẶN THÊM dòng mới khi lệnh
 * nvl_strict chưa xuất NVL (productionController.js:1402-1404), nên không tạo dòng qua API được nữa.
 * task_code theo đúng format của controller: `<order_code>-<seq>`.
 */
async function mkTask(po, { stage = 'Thổi', quantity = 100, machine_id = null,
  assigned_worker = 'CN test', status = 'Chờ', seq = 1 } = {}) {
  const { rows } = await db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, machine_id, assigned_worker, status, seq)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, task_code, stage, status`,
    [po.id, `${po.order_code}-${seq}`, stage, quantity, machine_id, assigned_worker, status, seq]);
  return rows[0];
}

/**
 * Câu chặn THÊM dòng Thổi/Cắt khi lệnh mới chưa xuất NVL.
 * Phải khớp từng chữ với productionController.js:1403-1404 (chốt này chạy TRƯỚC QT2/QT3,
 * nên lệnh chưa xuất NVL mà gửi dòng MỚI thì nhận câu này, không phải câu QT3).
 */
const addRowBlockedMessage = (orderCode) =>
  `Lệnh ${orderCode} chưa xuất NVL nên chưa thêm dòng Thổi/Cắt được. `
  + "Vào mục 'Nguyên vật liệu cần cung cấp' → bấm 'Yêu cầu NVL' trước, rồi mới phân công thêm.";

const stockOf = async (product, loc) => Number((await db.query(
  `SELECT COALESCE(SUM(quantity), 0) AS q FROM inventory_stock WHERE product_id = $1 AND location_id = $2`, [product, loc])).rows[0].q);
const orderRow = async (id) => (await db.query(`SELECT * FROM production_orders WHERE id = $1`, [id])).rows[0];

module.exports = { nvlLoc, mkMaterial, mkNvlOrder, mkTask, addRowBlockedMessage, stockOf, orderRow };
