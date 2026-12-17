// tests/helpers/rolls.js — dựng kho BTP/TP, SP cuộn, SP bao bì, máy cho test tồn kho theo cuộn.
// Mỗi lần chạy dùng thông số "Màu sắc" riêng → lô cuộn của lần chạy khác không bị Cắt lấy nhầm (FIFO).
const db = require('../../src/core/db');
const { uid } = require('./fixtures');

async function setSetting(key, value) {
  await db.query(`INSERT INTO app_settings (key, value) VALUES ($1, to_jsonb($2::text))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);
}

async function mkWarehouse(type) {
  const s = uid();
  const w = (await db.query(`INSERT INTO warehouses (warehouse_code, name, warehouse_type) VALUES ($1, $2, $3) RETURNING id`,
    [`W${s}`, `Kho ${type} ${s}`, type])).rows[0].id;
  return (await db.query(`INSERT INTO locations (warehouse_id, location_code, name) VALUES ($1, $2, $3) RETURNING id`,
    [w, `L${s}`, `Vị trí ${s}`])).rows[0].id;
}

async function setupRollWorld() {
  const s = uid();
  const btpLoc = await mkWarehouse('BTP');
  const btpLoc2 = await mkWarehouse('BTP');
  const tpLoc = await mkWarehouse('TP');
  await setSetting('prod_location_BTP', btpLoc);
  await setSetting('prod_location_TP', tpLoc);
  const roll = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, 'Cuộn PE test', 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`, [`RC${s}`])).rows[0].id;
  await setSetting('roll_product_id', roll);
  const bag = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, 'Bao test', 'Thành phẩm', '["Thành phẩm"]', 'KG') RETURNING id`, [`BG${s}`])).rows[0].id;
  const machine = (await db.query(`INSERT INTO machines (machine_code, name, factory) VALUES ($1, 'Máy test', 'Nhà máy thổi') RETURNING id`,
    [`M${s}`])).rows[0].id;
  const specs = { 'Màu sắc': `T${s}` };
  const specKey = `||||T${s}`;
  return { btpLoc, btpLoc2, tpLoc, roll, bag, machine, specs, specKey };
}

let n = 0;
async function mkOrder(w, { product } = {}) {
  return (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit, specs, spec_key)
    VALUES ($1, $2, 1000, 'KG', $3::jsonb, $4) RETURNING id, order_code`,
    [`RT${Date.now()}${n++}`, product || w.bag, JSON.stringify(w.specs), w.specKey])).rows[0];
}

/** Đọc cuộn của lô dạng { roll_code: [còn, trạng thái] } */
async function rollMap(lot) {
  const { listRolls } = require('../../src/core/lib/rolls');
  return Object.fromEntries((await listRolls(db, lot)).rolls.map((r) => [r.roll_code, [Number(r.qty_remaining), r.status]]));
}
async function lotQty(lot) {
  return Number((await db.query(`SELECT quantity FROM inventory_stock WHERE product_id = $1 AND location_id IS NOT DISTINCT FROM $2 AND spec_key = $3 AND lot_code = $4`,
    [lot.product_id, lot.location_id, lot.spec_key, lot.lot_code])).rows[0]?.quantity ?? 0);
}

module.exports = { setupRollWorld, mkOrder, rollMap, lotQty, mkWarehouse };
