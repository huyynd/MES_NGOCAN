// Công nợ theo kỳ cho app (chủ dự án duyệt 2026-12-21): GET /api/receivables-period?from=&to= | ?period=week|month
//   nợ đầu kỳ + nợ đầu kỳ khai trong kỳ + phát sinh − đã thu = nợ cuối kỳ
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_debt_period';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, testCode, uid } = require('./helpers/fixtures');
const { allocateCustomer, customerDebts } = require('../src/core/lib/receivables');
const db = require('../src/core/db');

let srv, admin, boss, noMoney;
const customers = [];
const MARCH = '?from=2024-03-01&to=2024-03-31';
const get = (who, q) => api(srv.base, who?.token, 'GET', `/api/receivables-period${q}`);

async function mkCustomer() {
  const id = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [testCode('KK'), `KH kỳ nợ ${uid()}`])).rows[0].id;
  customers.push(id);
  return id;
}
const mkNote = async (kh, date, total, status = 'Giao hàng') => (await db.query(
  `INSERT INTO delivery_notes (note_code, customer_id, delivery_date, status, total_amount) VALUES ($1, $2, $3::date, $4, $5) RETURNING id`,
  [testCode('PK'), kh, date, status, total])).rows[0].id;
const mkReceipt = (kh, date, amount, cancelled = false) => db.query(
  `INSERT INTO payment_receipts (receipt_code, customer_id, pay_date, amount, is_cancelled) VALUES ($1, $2, $3::date, $4, $5)`, [testCode('PR'), kh, date, amount, cancelled]);
const mkOpening = (kh, date, debt, paid) => db.query(
  `INSERT INTO customer_opening_balances (customer_id, cutoff_date, total_debt, paid_before) VALUES ($1, $2, $3, $4)`, [kh, date, debt, paid]);
async function alloc(kh) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await allocateCustomer(c, kh); await c.query('COMMIT'); }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const rowOf = (r, kh) => r.body.data.find((x) => x.customer_id === kh);
const four = (x) => [x.opening, x.declared, x.billed, x.paid, x.closing];

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  boss = await makeUser({ permissions: { deliveries: { view: 'ALLOW', view_amounts: 'ALLOW' } } });
  noMoney = await makeUser({ permissions: { deliveries: { view: 'ALLOW' }, rep_director: { view: 'ALLOW' } } });
});
after(async () => {
  await db.query(`DELETE FROM opening_balance_payments WHERE customer_id = ANY($1)`, [customers]);
  await db.query(`DELETE FROM delivery_payments WHERE delivery_note_id IN (SELECT id FROM delivery_notes WHERE customer_id = ANY($1))`, [customers]);
  for (const t of ['payment_receipts', 'delivery_notes', 'customer_opening_balances']) await db.query(`DELETE FROM ${t} WHERE customer_id = ANY($1)`, [customers]);
  await db.query(`DELETE FROM customers WHERE id = ANY($1)`, [customers]);
  await srv?.close(); await db.pool.end();
});

test('Giao và thu ở đúng ngày đầu / cuối kỳ thì tính trong kỳ; nháp, hủy không tính', async () => {
  const kh = await mkCustomer();
  await mkNote(kh, '2024-02-29', 1000);
  await mkNote(kh, '2024-03-01', 200);
  await mkNote(kh, '2024-03-31', 300);
  await mkNote(kh, '2024-04-01', 5000);
  await mkNote(kh, '2024-03-10', 7777, 'Bản nháp');
  await mkNote(kh, '2024-03-10', 8888, 'Đã hủy');
  await mkReceipt(kh, '2024-02-29', 100);
  await mkReceipt(kh, '2024-03-01', 50);
  await mkReceipt(kh, '2024-03-31', 70);
  await mkReceipt(kh, '2024-04-01', 900);
  await mkReceipt(kh, '2024-03-15', 6666, true); // đã hủy
  await alloc(kh);
  const r = await get(admin, MARCH);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(four(rowOf(r, kh)), [900, 0, 500, 120, 1280]);
  // Cuối kỳ này = đầu kỳ sau
  assert.equal(rowOf(await get(admin, '?from=2024-04-01&to=2024-04-30'), kh).opening, 1280);
});

test('Lần thu cũ (chưa có phiếu thanh toán) vẫn tính theo ngày thu', async () => {
  const kh = await mkCustomer();
  const note = await mkNote(kh, '2024-02-10', 400);
  await db.query(`INSERT INTO delivery_payments (delivery_note_id, pay_date, amount, method) VALUES ($1, '2024-03-05', 150, 'Tiền mặt')`, [note]);
  await db.query(`UPDATE delivery_notes SET paid_amount = 150 WHERE id = $1`, [note]);
  assert.deepEqual(four(rowOf(await get(admin, MARCH), kh)), [400, 0, 0, 150, 250]);
});

test('Khách trả trước: cuối kỳ âm → tách sang tiền trả trước, không trừ vào nợ khách khác', async () => {
  const before = (await get(admin, MARCH)).body.totals;
  const kh = await mkCustomer();
  await mkNote(kh, '2024-03-05', 1000);
  await mkReceipt(kh, '2024-03-06', 1300);
  await alloc(kh);
  const r = await get(admin, MARCH), x = rowOf(r, kh), t = r.body.totals;
  assert.deepEqual([x.closing, x.debt, x.credit], [-300, 0, 300]);
  assert.equal(t.debt, before.debt);
  assert.equal(t.credit, before.credit + 300);
});

test('Nợ đầu kỳ đã khai: trước kỳ → vào đầu kỳ; trong kỳ → dòng riêng, không lẫn vào phát sinh', async () => {
  const kh = await mkCustomer();
  await mkOpening(kh, '2024-03-15', 900, 200);
  await mkReceipt(kh, '2024-03-20', 100);
  await alloc(kh);
  assert.deepEqual(four(rowOf(await get(admin, MARCH), kh)), [0, 700, 0, 100, 600]);
  assert.deepEqual(four(rowOf(await get(admin, '?from=2024-04-01&to=2024-04-30'), kh) || {}), [600, 0, 0, 0, 600]);
  assert.equal(rowOf(await get(admin, '?from=2024-02-01&to=2024-02-29'), kh), undefined); // chưa phát sinh gì
});

test('Khách không có số nào trong kỳ (vd phiếu giao 0 đ) → không hiện', async () => {
  const kh = await mkCustomer();
  await mkNote(kh, '2024-03-05', 0);
  assert.equal(rowOf(await get(admin, MARCH), kh), undefined);
  customers.pop();
  await db.query(`DELETE FROM delivery_notes WHERE customer_id = $1`, [kh]);
  await db.query(`DELETE FROM customers WHERE id = $1`, [kh]);
});

test('Tổng = cộng các khách, và đầu kỳ + khai + phát sinh − đã thu = cuối kỳ', async () => {
  const { totals: t, data } = (await get(admin, MARCH)).body;
  for (const k of ['opening', 'declared', 'billed', 'paid', 'closing', 'debt', 'credit']) {
    assert.equal(t[k], Math.round(data.reduce((s, x) => s + x[k], 0) * 100) / 100, k);
  }
  assert.equal(t.opening + t.declared + t.billed - t.paid, t.closing);
  assert.equal(t.debt - t.credit, t.closing);
  assert.deepEqual(data.map((x) => x.closing), data.map((x) => x.closing).sort((a, b) => b - a));
});

test('Kỳ tới hôm nay: từng khách khớp báo cáo công nợ hiện tại', async () => {
  const r = await get(admin, '?period=month');
  const { rows } = await customerDebts(db);
  for (const kh of customers) {
    const now = rows.find((x) => x.customer_id === kh), x = rowOf(r, kh);
    assert.deepEqual([x.debt, x.credit], [now.debt, now.credit]);
    assert.deepEqual([x.now.overdue_debt, x.now.is_bad, x.now.over_limit], [now.overdue_debt, now.is_bad, now.over_limit]);
  }
});

test('Ngày sai → 400; không có quyền xem tiền → 403; chưa đăng nhập → 401', async () => {
  for (const q of ['?from=2024-02-30&to=2024-03-31', '?from=2024-03-01', '?from=2024-03-31&to=2024-03-01']) assert.equal((await get(admin, q)).status, 400, q);
  assert.equal((await get(noMoney, MARCH)).status, 403);
  assert.equal((await get(null, MARCH)).status, 401);
  assert.equal((await get(boss, MARCH)).status, 200);
});
