// Phiếu xuất kho (2026-11-09): dữ liệu test cho phiếu giao (khách, SP, đơn 2 dòng). Mã có hậu tố uid().
// cleanup() xóa đúng các dòng đã tạo.
const db = require('../../src/core/db');
const { uid } = require('./fixtures');

async function makeSalesFixture() {
  const s = uid();
  const { rows: [c] } = await db.query(
    `INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [`KT${s}`, `Khách thử ${s}`]);
  const { rows: [p] } = await db.query(
    `INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, $2, 'TP', 'KG') RETURNING id`,
    [`SPT${s}`, `SP thử ${s}`]);
  const { rows: [so] } = await db.query(
    `INSERT INTO sales_orders (order_code, customer_id) VALUES ($1, $2) RETURNING id`, [`DHT${s}`, c.id]);
  const soi = [];
  for (let k = 0; k < 2; k++) {
    const { rows: [it] } = await db.query(
      `INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit) VALUES ($1, $2, 100, 'KG') RETURNING id`,
      [so.id, p.id]);
    soi.push(it.id);
  }
  const noteIds = [];
  return {
    customerId: c.id, productId: p.id, orderId: so.id, soi, noteIds,
    line: (k, extra = {}) => ({ product_id: p.id, sales_order_item_id: soi[k], quantity: 10, unit: 'KG', unit_price: 1000, ...extra }),
    async cleanup() {
      if (noteIds.length) {
        await db.query(`DELETE FROM delivery_note_items WHERE delivery_note_id = ANY($1::uuid[])`, [noteIds]);
        await db.query(`DELETE FROM delivery_notes WHERE id = ANY($1::uuid[])`, [noteIds]);
      }
      await db.query(`DELETE FROM sales_order_items WHERE sales_order_id = $1`, [so.id]);
      await db.query(`DELETE FROM sales_orders WHERE id = $1`, [so.id]);
      await db.query(`DELETE FROM products WHERE id = $1`, [p.id]);
      await db.query(`DELETE FROM customers WHERE id = $1`, [c.id]);
    },
  };
}

module.exports = { makeSalesFixture };
