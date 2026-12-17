// Kế hoạch chuyển kỳ (chốt 2026-11-13):
//   Kế hoạch kỳ = phần còn lại đầu kỳ của lệnh cũ còn mở + toàn bộ lệnh mới tạo trong kỳ.
//   Hoàn thành = làm ra trong kỳ (công đoạn cuối). Làm vượt → còn lại 0. Hủy giữa chừng → giữ phần đã làm,
//   phần chưa làm không tính từ kỳ hủy trở đi. Lệnh treo → chuyển dồn mãi tới khi xong/hủy.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');
const { periodOutput } = require('../src/core/lib/periodOutput');

// Dùng năm 2031 để không lẫn dữ liệu khác trong DB test
const T10 = ['2031-10-01', '2031-10-31'], T11 = ['2031-11-01', '2031-11-30'], T12 = ['2031-12-01', '2031-12-31'];
let product, productCai;
const orders = [];
const code = () => 'TPO' + Date.now() + Math.floor(Math.random() * 1e6);

const order = async (qty, created, { unit = 'KG', prod } = {}) => {
  const id = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit, status, created_at)
    VALUES ($1, $2, $3, $4, 'Đang sản xuất', $5::date + time '08:00') RETURNING id`, [code(), prod || product, qty, unit, created])).rows[0].id;
  orders.push(id); return id;
};
const made = (po, qty, day) => db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, updated_at)
  VALUES ($1, $2, 'Thổi', $3, $3, 'Hoàn thành', $4::date + time '10:00')`, [po, code(), qty, day]);
const setStatus = (po, status, day) => db.query(
  `UPDATE production_orders SET status = $2::varchar, completed_at = CASE WHEN $2::text = 'Hoàn thành' THEN $3::date + time '10:00' END,
     cancelled_at = CASE WHEN $2::text = 'Đã hủy' THEN $3::date + time '10:00' END WHERE id = $1`, [po, status, day]);
const row = (r, id) => r.orders.find((o) => o.id === id);

before(async () => {
  await prepareTestDb();
  product = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP kỳ', 'Bán thành phẩm', 'KG') RETURNING id`, [code()])).rows[0].id;
  productCai = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP cái', 'Bán thành phẩm', 'CÁI') RETURNING id`, [code()])).rows[0].id;
});
after(async () => {
  await db.query(`DELETE FROM production_tasks WHERE production_order_id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM production_orders WHERE id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM products WHERE id = ANY($1)`, [[product, productCai]]);
  await db.pool.end();
});

test('Lệnh 1.000 kg làm 600 / 300 / 100 qua 3 tháng → KH 1.000 / 400 / 100', async () => {
  const a = await order(1000, '2031-10-05');
  await made(a, 600, '2031-10-20'); await made(a, 300, '2031-11-10'); await made(a, 100, '2031-12-03');
  await setStatus(a, 'Hoàn thành', '2031-12-03');
  const r10 = await periodOutput(db, ...T10), r11 = await periodOutput(db, ...T11), r12 = await periodOutput(db, ...T12);
  assert.deepEqual([row(r10, a).plan, row(r10, a).actual, row(r10, a).origin], [1000, 600, 'new']);
  assert.deepEqual([row(r11, a).plan, row(r11, a).actual, row(r11, a).remaining, row(r11, a).origin], [400, 300, 100, 'carry']);
  assert.deepEqual([row(r12, a).plan, row(r12, a).actual, row(r12, a).remaining], [100, 100, 0]);
  // Tháng 1/2032: lệnh đã hoàn thành trước kỳ → không còn
  assert.equal(row(await periodOutput(db, '2032-01-01', '2032-01-31'), a), undefined);
});

test('Làm vượt: ghi đúng số làm, còn lại 0', async () => {
  const b = await order(1000, '2031-10-06');
  await made(b, 1050, '2031-10-25');
  const r = row(await periodOutput(db, ...T10), b);
  assert.deepEqual([r.plan, r.actual, r.remaining, r.over], [1000, 1050, 0, 50]);
});

test('Hủy giữa chừng: giữ phần đã làm, phần còn lại không chuyển kỳ sau', async () => {
  const c = await order(1000, '2031-10-07');
  await made(c, 400, '2031-10-15'); await made(c, 300, '2031-11-05');
  await setStatus(c, 'Đã hủy', '2031-11-06');
  const r11 = await periodOutput(db, ...T11);
  const x = row(r11, c);
  assert.deepEqual([x.plan, x.actual, x.remaining, x.cancelled_in_period], [300, 300, 0, true]);
  assert.equal(row(await periodOutput(db, ...T12), c), undefined);
  // Tháng 10 (trước khi hủy): vẫn là lệnh mở bình thường
  assert.deepEqual([row(await periodOutput(db, ...T10), c).plan, row(await periodOutput(db, ...T10), c).actual], [1000, 400]);
});

test('Lệnh treo nhiều tháng: chuyển dồn tới khi xong', async () => {
  const d = await order(500, '2031-09-10');
  await made(d, 100, '2031-09-20');
  for (const T of [T10, T11, T12]) {
    const x = row(await periodOutput(db, ...T), d);
    assert.deepEqual([x.plan, x.actual, x.origin], [400, 0, 'carry']);
  }
});

test('Tổng kỳ: chỉ cộng kg, tách chuyển kỳ / mới, đếm lệnh hủy riêng', async () => {
  const e = await order(200, '2031-11-02', { unit: 'CÁI', prod: productCai });
  const r = await periodOutput(db, ...T11);
  assert.equal(row(r, e).is_kg, false);
  const kg = r.orders.filter((o) => o.is_kg);
  const sum = (k) => Math.round(kg.reduce((s, o) => s + o[k], 0) * 10) / 10;
  assert.equal(r.summary.plan, sum('plan'));
  assert.equal(r.summary.carry_plan + r.summary.new_plan, r.summary.plan);
  assert.equal(r.summary.actual, sum('actual'));
  assert.equal(r.summary.remaining, sum('remaining'));
  assert.ok(r.summary.non_kg_count >= 1);
  assert.equal(r.summary.cancelled, r.orders.filter((o) => o.cancelled_in_period).length);
  assert.equal(r.summary.total, r.orders.length - r.summary.cancelled);
});

// Review 2026-11-13: thành phẩm kỳ phải gồm cả lệnh đã đóng trước kỳ (sửa task cũ, task trễ) — không đếm vào số lệnh
test('Lệnh hoàn thành trước kỳ nhưng có sản lượng ghi trong kỳ: tính vào thực tế, không tính vào kế hoạch / số lệnh', async () => {
  const f = await order(300, '2031-09-05');
  await made(f, 300, '2031-09-20');
  await setStatus(f, 'Hoàn thành', '2031-09-20');
  await made(f, 20, '2031-11-03');
  const r = await periodOutput(db, ...T11);
  const x = row(r, f);
  assert.deepEqual([x.plan, x.actual, x.closed_before], [0, 20, true]);
  assert.ok(!r.orders.filter((o) => !o.closed_before).some((o) => o.id === f));
  // không đếm vào tổng lệnh
  const r2 = await periodOutput(db, ...T11, { ids: [f] });
  assert.equal(r2.summary.total, 0);
  assert.equal(r2.summary.actual, 20);
});

// Xem kỳ đã qua: trạng thái tính TẠI NGÀY CUỐI KỲ
test('Kỳ đã qua: lệnh hoàn thành / hủy sau kỳ được coi là đang mở trong kỳ đó', async () => {
  const g = await order(100, '2031-10-02'), h = await order(100, '2031-10-02');
  await db.query(`UPDATE production_orders SET due_date = '2031-12-20' WHERE id = ANY($1)`, [[g, h]]);
  await setStatus(g, 'Hoàn thành', '2031-12-05');
  await setStatus(h, 'Đã hủy', '2031-12-05');
  const r = await periodOutput(db, ...T10, { ids: [g, h] });
  assert.deepEqual(r.orders.map((o) => o.status), ['Đang sản xuất', 'Đang sản xuất']);
  assert.equal(r.summary.running, 2);
  assert.equal(r.summary.done, 0);
  assert.equal(r.summary.cancelled, 0);
});

test('Kỳ đã qua: quá hạn tính theo ngày cuối kỳ', async () => {
  const k = await order(100, '2025-03-02');
  await db.query(`UPDATE production_orders SET due_date = '2025-03-15' WHERE id = $1`, [k]);
  assert.equal((await periodOutput(db, '2025-03-01', '2025-03-31', { ids: [k] })).summary.overdue, 1);
  // hạn 15/03, xem kỳ 01–10/03 → lúc đó chưa quá hạn
  assert.equal((await periodOutput(db, '2025-03-01', '2025-03-10', { ids: [k] })).summary.overdue, 0);
  // hoàn thành 12/03 → kỳ tháng 3 không còn quá hạn
  await setStatus(k, 'Hoàn thành', '2025-03-12');
  assert.equal((await periodOutput(db, '2025-03-01', '2025-03-31', { ids: [k] })).summary.overdue, 0);
});

test('Lệnh tạo và hủy trong cùng kỳ: KH = phần đã làm, không đếm vào tổng lệnh', async () => {
  const m = await order(500, '2031-11-03');
  await made(m, 120, '2031-11-05');
  await setStatus(m, 'Đã hủy', '2031-11-06');
  const r = await periodOutput(db, ...T11, { ids: [m] });
  assert.deepEqual([r.orders[0].origin, r.orders[0].plan, r.orders[0].actual], ['new', 120, 120]);
  assert.deepEqual([r.summary.total, r.summary.cancelled, r.summary.plan], [0, 1, 120]);
});

test('Lệnh hoàn thành rồi mở lại: kỳ sau có lại, KH = phần còn lại', async () => {
  const n = await order(1000, '2031-10-03');
  await made(n, 1000, '2031-10-20');
  await setStatus(n, 'Hoàn thành', '2031-10-20');
  await db.query(`UPDATE production_orders SET status = 'Đang sản xuất' WHERE id = $1`, [n]); // trigger xóa completed_at
  const x = (await periodOutput(db, ...T11, { ids: [n] })).orders[0];
  assert.deepEqual([x.origin, x.plan], ['carry', 0]);
});

test('Biên ngày theo giờ VN: hoàn thành 00:30 ngày 01/12 (giờ VN) → thuộc tháng 12, đầu tháng 12 không còn mở', async () => {
  const q = await order(200, '2031-10-04');
  // 2031-11-30 17:30 UTC = 2031-12-01 00:30 giờ VN
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, updated_at)
    VALUES ($1, $2, 'Thổi', 200, 200, 'Hoàn thành', '2031-11-30 17:30+00')`, [q, code()]);
  await db.query(`UPDATE production_orders SET status = 'Hoàn thành', completed_at = '2031-11-30 17:30+00' WHERE id = $1`, [q]);
  assert.equal((await periodOutput(db, ...T11, { ids: [q] })).orders[0].actual, 0);
  const d = (await periodOutput(db, ...T12, { ids: [q] })).orders[0];
  assert.deepEqual([d.actual, d.plan, d.status], [200, 200, 'Hoàn thành']);
});
