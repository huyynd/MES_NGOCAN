// Kế hoạch chuyển kỳ (2026-11-13): lệnh SX phải lưu ngày hoàn thành / ngày hủy để biết lệnh còn mở ở đầu kỳ.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

let product;
const orders = [];
before(async () => {
  await prepareTestDb();
  product = (await db.query(`INSERT INTO products (product_code, product_name, product_type) VALUES ($1, 'SP test kỳ', 'Bán thành phẩm') RETURNING id`,
    ['TST-PER-S-' + Date.now()])).rows[0].id;
});
after(async () => {
  await db.query(`DELETE FROM production_orders WHERE id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM products WHERE id = $1`, [product]);
  await db.pool.end();
});
const mk = async (status = 'Chờ duyệt') => {
  const id = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, status) VALUES ($1, $2, 100, $3) RETURNING id`,
    ['TPS' + Date.now() + Math.floor(Math.random() * 1e6), product, status])).rows[0].id;
  orders.push(id); return id;
};
const get = async (id) => (await db.query(`SELECT completed_at, cancelled_at FROM production_orders WHERE id = $1`, [id])).rows[0];

test('Có cột completed_at, cancelled_at', async () => {
  const { rows } = await db.query(`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'production_orders' AND column_name IN ('completed_at', 'cancelled_at') ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.column_name), ['cancelled_at', 'completed_at']);
});

test('Chuyển Hoàn thành → ghi completed_at; mở lại → xóa', async () => {
  const id = await mk('Đang sản xuất');
  await db.query(`UPDATE production_orders SET status = 'Hoàn thành' WHERE id = $1`, [id]);
  assert.ok((await get(id)).completed_at);
  await db.query(`UPDATE production_orders SET status = 'Đang sản xuất' WHERE id = $1`, [id]);
  assert.equal((await get(id)).completed_at, null);
});

test('Chuyển Đã hủy → ghi cancelled_at; sửa trường khác không đổi ngày', async () => {
  const id = await mk('Đang sản xuất');
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [id]);
  const a = (await get(id)).cancelled_at;
  assert.ok(a);
  await db.query(`UPDATE production_orders SET note = 'x' WHERE id = $1`, [id]);
  assert.equal((await get(id)).cancelled_at.getTime(), a.getTime());
});

test('Tạo lệnh ở trạng thái Hoàn thành cũng có completed_at', async () => {
  const id = await mk('Hoàn thành');
  assert.ok((await get(id)).completed_at);
});
