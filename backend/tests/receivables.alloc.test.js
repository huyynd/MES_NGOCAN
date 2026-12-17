// S1-12 (docs/specs/01-execution-roadmap.md) — CÔNG NỢ PHẢI THU: phân bổ FIFO, nợ đầu kỳ,
// tiền trả trước tự trừ khi giao hàng, phân bổ lại khi hủy / đổi ngày phiếu thanh toán.
// Gọi trực tiếp core/lib/receivables.js — đây là ĐỊNH NGHĨA DUY NHẤT của công nợ (luật 10),
// nên khóa ở đây là khóa cho mọi màn dùng nó (Phiếu giao, Phiếu thanh toán, Dashboard, Báo cáo).
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');
const {
  allocateCustomer, rebuildCustomer, recomputePaid, customerDebts, receivableTotals,
} = require('../src/core/lib/receivables');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

// ───────────────────── dựng dữ liệu ─────────────────────

async function mkCustomer() {
  const s = uid();
  return (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id, name`,
    [testCode('KN'), `KH công nợ ${s}`])).rows[0].id;
}
/** Phiếu giao ĐÃ GIAO (trạng thái mặc định 'Đã xuất hóa đơn' nằm trong PAYABLE_NOTE_STATUSES). */
async function mkNote(customer, { date, total, status = 'Đã xuất hóa đơn' } = {}) {
  const s = uid();
  return (await db.query(
    `INSERT INTO delivery_notes (note_code, customer_id, delivery_date, status, total_amount)
     VALUES ($1, $2, $3::date, $4, $5) RETURNING id, note_code`,
    [testCode('PG'), customer, date, status, total])).rows[0];
}
async function mkReceipt(customer, { date, amount, method = 'Chuyển khoản' } = {}) {
  const s = uid();
  return (await db.query(
    `INSERT INTO payment_receipts (receipt_code, customer_id, pay_date, method, amount)
     VALUES ($1, $2, $3::date, $4, $5) RETURNING id, receipt_code`,
    [testCode('PT'), customer, date, method, amount])).rows[0];
}
const mkOpening = (customer, { date, total_debt = 0, paid_before = 0 }) => db.query(
  `INSERT INTO customer_opening_balances (customer_id, cutoff_date, total_debt, paid_before)
   VALUES ($1, $2::date, $3, $4)`, [customer, date, total_debt, paid_before]);

/** allocateCustomer / rebuildCustomer phải chạy TRONG transaction (có FOR UPDATE). */
async function inTx(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
const alloc = (customer) => inTx((c) => allocateCustomer(c, customer));
const rebuild = (customer) => inTx((c) => rebuildCustomer(c, customer));

const noteRow = async (id) => (await db.query(
  `SELECT paid_amount::float AS paid, status FROM delivery_notes WHERE id = $1`, [id])).rows[0];
const debtOf = async (customer) => (await customerDebts(db, customer)).rows[0];
const openingPaid = async (customer) => Number((await db.query(
  `SELECT COALESCE(SUM(amount), 0) AS s FROM opening_balance_payments WHERE customer_id = $1`, [customer])).rows[0].s);

// ───────────────────── FIFO ─────────────────────

test('FIFO phía phiếu giao: phiếu CŨ NHẤT được trả trước, không rải đều', async () => {
  const kh = await mkCustomer();
  const n1 = await mkNote(kh, { date: '2026-01-10', total: 100 });
  const n2 = await mkNote(kh, { date: '2026-02-10', total: 100 });
  const n3 = await mkNote(kh, { date: '2026-03-10', total: 100 });
  await mkReceipt(kh, { date: '2026-04-01', amount: 150 });

  await alloc(kh);
  assert.deepEqual(await noteRow(n1.id), { paid: 100, status: 'Đã thanh toán' });
  assert.deepEqual(await noteRow(n2.id), { paid: 50, status: 'Đã thanh toán 1 phần' });
  assert.deepEqual(await noteRow(n3.id), { paid: 0, status: 'Đã xuất hóa đơn' });

  const d = await debtOf(kh);
  assert.equal(d.billed, 300);
  assert.equal(d.paid, 150);
  assert.equal(d.debt, 150);
  assert.equal(d.credit, 0, 'tiền đã phân bổ hết thì không còn trả trước');
});

test('FIFO phía phiếu thanh toán: phiếu thu CŨ NHẤT dùng trước, phần dư thành trả trước', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: '2026-01-10', total: 120 });
  const r1 = await mkReceipt(kh, { date: '2026-01-20', amount: 60 });
  const r2 = await mkReceipt(kh, { date: '2026-02-20', amount: 100 });

  await alloc(kh);
  assert.equal((await noteRow(n.id)).paid, 120);
  const parts = (await db.query(
    `SELECT receipt_id, amount::float AS amount FROM delivery_payments
      WHERE delivery_note_id = $1 ORDER BY pay_date`, [n.id])).rows;
  assert.deepEqual(parts, [
    { receipt_id: r1.id, amount: 60 },
    { receipt_id: r2.id, amount: 60 },
  ], 'phải dùng hết phiếu thu cũ rồi mới sang phiếu thu mới');
  assert.equal((await debtOf(kh)).credit, 40, 'phần chưa phân bổ của phiếu thu mới = trả trước');
});

test('Ngày giao trống → tính theo ngày tạo (không bị rơi khỏi thứ tự FIFO)', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: null, total: 70 });
  await mkReceipt(kh, { date: '2026-05-01', amount: 70 });
  await alloc(kh);
  assert.deepEqual(await noteRow(n.id), { paid: 70, status: 'Đã thanh toán' });
});

// ───────────────────── Tiền trả trước ─────────────────────

test('Tiền trả trước: chưa có phiếu giao thì giữ nguyên, có phiếu giao mới thì TỰ trừ', async () => {
  const kh = await mkCustomer();
  await mkReceipt(kh, { date: '2026-01-05', amount: 200 });

  await alloc(kh);
  let d = await debtOf(kh);
  assert.equal(d.credit, 200, 'chưa có phiếu giao → toàn bộ là trả trước');
  assert.equal(d.debt, 0);
  assert.equal(d.paid, 200, 'đã thu GỒM cả tiền trả trước chưa trừ');

  // Giao hàng mới → gọi allocateCustomer (đúng như controller phiếu giao làm)
  const n = await mkNote(kh, { date: '2026-02-01', total: 80 });
  await alloc(kh);
  assert.deepEqual(await noteRow(n.id), { paid: 80, status: 'Đã thanh toán' });
  d = await debtOf(kh);
  assert.equal(d.credit, 120, 'trả trước còn lại sau khi trừ');
  assert.equal(d.debt, 0);
});

// ───────────────────── Nợ đầu kỳ ─────────────────────

test('Nợ đầu kỳ được trừ TRƯỚC mọi phiếu giao', async () => {
  const kh = await mkCustomer();
  await mkOpening(kh, { date: '2025-12-31', total_debt: 500, paid_before: 0 });
  const n = await mkNote(kh, { date: '2026-01-10', total: 100 });
  await mkReceipt(kh, { date: '2026-01-15', amount: 300 });

  await alloc(kh);
  assert.equal(await openingPaid(kh), 300, 'tiền phải vào nợ đầu kỳ trước');
  assert.equal((await noteRow(n.id)).paid, 0, 'phiếu giao chưa được trả khi nợ đầu kỳ chưa hết');

  const d = await debtOf(kh);
  assert.equal(d.billed, 600, 'phải trả = phiếu giao 100 + nợ đầu kỳ 500');
  assert.equal(d.debt, 300, 'còn nợ = đầu kỳ còn 200 + phiếu giao 100');
});

test('Nợ đầu kỳ trả hết thì tiền dư chảy sang phiếu giao', async () => {
  const kh = await mkCustomer();
  await mkOpening(kh, { date: '2025-12-31', total_debt: 100, paid_before: 0 });
  const n = await mkNote(kh, { date: '2026-01-10', total: 100 });
  await mkReceipt(kh, { date: '2026-01-15', amount: 160 });

  await alloc(kh);
  assert.equal(await openingPaid(kh), 100);
  assert.deepEqual(await noteRow(n.id), { paid: 60, status: 'Đã thanh toán 1 phần' });
  assert.equal((await debtOf(kh)).debt, 40);
});

test('Đã trả đầu kỳ nhiều hơn nợ đầu kỳ → phần dư là nguồn tiền CŨ NHẤT', async () => {
  const kh = await mkCustomer();
  await mkOpening(kh, { date: '2025-12-31', total_debt: 100, paid_before: 400 }); // dư 300
  const n = await mkNote(kh, { date: '2026-01-10', total: 200 });
  await mkReceipt(kh, { date: '2026-01-15', amount: 500 });

  await alloc(kh);
  const parts = (await db.query(
    `SELECT from_opening, amount::float AS amount FROM delivery_payments WHERE delivery_note_id = $1`, [n.id])).rows;
  assert.deepEqual(parts, [{ from_opening: true, amount: 200 }],
    'phải dùng tiền dư đầu kỳ trước, chưa chạm phiếu thanh toán');
  assert.equal((await noteRow(n.id)).status, 'Đã thanh toán');
  const d = await debtOf(kh);
  assert.equal(d.debt, 0);
  assert.equal(d.credit, 600, 'trả trước = 500 phiếu thu chưa dùng + 100 dư đầu kỳ còn lại');
});

// ───────────────────── Phân bổ lại ─────────────────────

test('Hủy phiếu thanh toán cũ → phân bổ lại từ đầu, phiếu giao cũ nhất vẫn được trả trước', async () => {
  const kh = await mkCustomer();
  const n1 = await mkNote(kh, { date: '2026-01-10', total: 100 });
  const n2 = await mkNote(kh, { date: '2026-02-10', total: 100 });
  const r1 = await mkReceipt(kh, { date: '2026-03-01', amount: 100 });
  await mkReceipt(kh, { date: '2026-03-05', amount: 100 });
  await alloc(kh);
  assert.equal((await noteRow(n1.id)).paid, 100);
  assert.equal((await noteRow(n2.id)).paid, 100);

  // Hủy phiếu thu CŨ rồi phân bổ lại (đúng như controller phiếu thanh toán làm)
  await db.query(`UPDATE payment_receipts SET is_cancelled = TRUE WHERE id = $1`, [r1.id]);
  await rebuild(kh);

  assert.deepEqual(await noteRow(n1.id), { paid: 100, status: 'Đã thanh toán' },
    'tiền còn lại phải dồn cho phiếu CŨ NHẤT');
  assert.deepEqual(await noteRow(n2.id), { paid: 0, status: 'Chờ thanh toán' },
    'phiếu mới hơn mất phần đã trả và phải quay về Chờ thanh toán');
  const d = await debtOf(kh);
  assert.equal(d.paid, 100, 'phiếu thu đã hủy không còn tính là đã thu');
  assert.equal(d.debt, 100);
});

test('Đổi ngày phiếu thanh toán → thứ tự FIFO đổi theo', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: '2026-01-10', total: 100 });
  const r1 = await mkReceipt(kh, { date: '2026-02-01', amount: 100, method: 'Tiền mặt' });
  const r2 = await mkReceipt(kh, { date: '2026-03-01', amount: 100, method: 'Chuyển khoản' });
  await alloc(kh);
  const used = async () => (await db.query(
    `SELECT receipt_id FROM delivery_payments WHERE delivery_note_id = $1`, [n.id])).rows[0].receipt_id;
  assert.equal(await used(), r1.id, 'ban đầu dùng phiếu thu ngày 01/02');

  // Đẩy r1 ra sau r2 → r2 thành phiếu thu cũ nhất
  await db.query(`UPDATE payment_receipts SET pay_date = '2026-04-01' WHERE id = $1`, [r1.id]);
  await rebuild(kh);
  assert.equal(await used(), r2.id, 'sau khi đổi ngày, phải dùng phiếu thu cũ nhất mới');
  assert.equal((await noteRow(n.id)).paid, 100);
});

test('Lần thu cũ (chưa có phiếu thanh toán, receipt_id NULL) KHÔNG bị phân bổ lại xóa mất', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: '2026-01-10', total: 100 });
  await db.query(
    `INSERT INTO delivery_payments (delivery_note_id, pay_date, amount, method, note)
     VALUES ($1, '2026-01-20', 40, 'Tiền mặt', 'thu tay trước khi có phiếu thanh toán')`, [n.id]);
  await recomputePaid(db, n.id);
  assert.equal((await noteRow(n.id)).paid, 40);

  await rebuild(kh);
  assert.deepEqual(await noteRow(n.id), { paid: 40, status: 'Đã thanh toán 1 phần' },
    'phân bổ lại chỉ được bỏ phần suy ra từ phiếu thanh toán, không bỏ lần thu gốc');
  assert.equal((await debtOf(kh)).paid, 40, 'đã trả phải gồm cả lần thu cũ');
});

test('Phân bổ lại nhiều lần cho cùng kết quả (không nhân đôi tiền)', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: '2026-01-10', total: 100 });
  await mkReceipt(kh, { date: '2026-02-01', amount: 100 });
  await alloc(kh);
  await alloc(kh);   // gọi lại: không được phân bổ thêm lần nữa
  await rebuild(kh);
  await rebuild(kh);
  assert.deepEqual(await noteRow(n.id), { paid: 100, status: 'Đã thanh toán' });
  const d = await debtOf(kh);
  assert.equal(d.paid, 100);
  assert.equal(d.debt, 0);
  assert.equal(d.credit, 0);
});

// ───────────────────── Phạm vi "tính tiền" ─────────────────────

test('Bản nháp và Đã hủy KHÔNG tính vào công nợ, cũng không được nhận tiền', async () => {
  const kh = await mkCustomer();
  const draft = await mkNote(kh, { date: '2026-01-05', total: 999, status: 'Bản nháp' });
  const cancelled = await mkNote(kh, { date: '2026-01-06', total: 999, status: 'Đã hủy' });
  const real = await mkNote(kh, { date: '2026-01-10', total: 100 });
  await mkReceipt(kh, { date: '2026-02-01', amount: 100 });

  await alloc(kh);
  assert.equal((await noteRow(draft.id)).paid, 0, 'bản nháp không được nhận tiền');
  assert.equal((await noteRow(cancelled.id)).paid, 0, 'phiếu đã hủy không được nhận tiền');
  assert.equal((await noteRow(real.id)).paid, 100);
  const d = await debtOf(kh);
  assert.equal(d.billed, 100, 'phải trả chỉ tính phiếu đã giao');
  assert.equal(d.debt, 0);
});

test('Phiếu giao đã xóa (is_deleted) không tính vào công nợ', async () => {
  const kh = await mkCustomer();
  const n = await mkNote(kh, { date: '2026-01-10', total: 500 });
  await db.query(`UPDATE delivery_notes SET is_deleted = TRUE WHERE id = $1`, [n.id]);
  const d = await debtOf(kh);
  assert.equal(d.billed, 0);
  assert.equal(d.debt, 0);
});

// ───────────────────── Tổng công ty ─────────────────────

test('receivableTotals = tổng đúng các dòng customerDebts (một công thức cho mọi màn)', async () => {
  const kh1 = await mkCustomer(), kh2 = await mkCustomer();
  await mkNote(kh1, { date: '2026-01-10', total: 100 });
  await mkNote(kh2, { date: '2026-01-11', total: 250 });
  await mkReceipt(kh2, { date: '2026-02-01', amount: 400 }); // dư 150 → trả trước
  await alloc(kh1); await alloc(kh2);

  const t = await receivableTotals(db);
  const sum = (k) => Math.round(t.rows.reduce((s, r) => s + (Number(r[k]) || 0), 0) * 100) / 100;
  for (const k of ['billed', 'paid', 'debt', 'credit']) {
    assert.equal(t[k], sum(k), `tổng ${k} không khớp tổng các dòng`);
  }
  assert.equal(t.overdue, sum('overdue_debt'));
  assert.equal(t.customer_count, t.rows.filter((r) => r.debt > 0.005).length);

  // Hai khách vừa dựng phải nằm trong tổng
  const r1 = t.rows.find((r) => r.customer_id === kh1);
  const r2 = t.rows.find((r) => r.customer_id === kh2);
  assert.equal(r1.debt, 100, 'khách chưa trả → còn nợ đủ');
  assert.equal(r2.debt, 0);
  assert.equal(r2.credit, 150);
});

test('Nợ quá hạn và vượt hạn mức xếp đúng mức (ok / debt / bad / blocked)', async () => {
  const { settings } = await customerDebts(db);
  const badDays = settings.bad_days;
  const old = new Date(Date.now() - (badDays + 10) * 86400000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);

  const khOk = await mkCustomer();
  await mkNote(khOk, { date: today, total: 100 });
  await mkReceipt(khOk, { date: today, amount: 100 });
  await alloc(khOk);
  assert.equal((await debtOf(khOk)).level, 'ok');

  const khDebt = await mkCustomer();
  await mkNote(khDebt, { date: today, total: 100 });
  const d2 = await debtOf(khDebt);
  assert.equal(d2.level, 'debt', 'còn nợ nhưng chưa quá hạn');
  assert.equal(d2.is_bad, false);

  const khBad = await mkCustomer();
  await mkNote(khBad, { date: old, total: 100 });
  const d3 = await debtOf(khBad);
  assert.equal(d3.is_bad, true, `phiếu nợ quá ${badDays} ngày phải là nợ xấu`);
  assert.equal(d3.overdue_debt, 100);
  assert.equal(d3.level, 'bad');

  const khOver = await mkCustomer();
  await mkNote(khOver, { date: today, total: settings.limit_amount + 1000 });
  const d4 = await debtOf(khOver);
  assert.equal(d4.over_limit, true);
  assert.equal(d4.level, 'blocked', 'vượt hạn mức phải là blocked, ưu tiên hơn nợ xấu');
});
