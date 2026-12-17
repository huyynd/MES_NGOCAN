// S1-12 (docs/specs/01-execution-roadmap.md) — SỐ CÔNG NỢ PHẢI KHỚP GIỮA CÁC MÀN.
// Rủi ro audit chấm cao nhất về tiền: mỗi màn tự tính một kiểu thì giám đốc thấy 2 con số khác nhau
// cho cùng một thứ. Nguồn duy nhất phải là core/lib/receivables.js → receivableTotals().
// So: GET /api/dashboard  vs  GET /api/reports/director  vs  receivableTotals() gọi trực tiếp.
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { receivableTotals, allocateCustomer } = require('../src/core/lib/receivables');

let srv, boss, noMoney;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  // Quyền xem tiền + quyền xem Báo cáo giám đốc
  boss = await makeUser({ permissions: {
    deliveries: { view: 'ALLOW', view_amounts: 'ALLOW' },
    rep_director: { view: 'ALLOW' },
  } });
  // Xem được báo cáo nhưng KHÔNG được xem tiền
  noMoney = await makeUser({ permissions: {
    deliveries: { view: 'ALLOW' },
    rep_director: { view: 'ALLOW' },
  } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, path) => api(srv.base, who.token, 'GET', path);
const money = (x) => Math.round(Number(x || 0) * 100) / 100;

async function mkCustomer() {
  const s = uid();
  return (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KK'), `KH khớp số ${s}`])).rows[0].id;
}
const mkNote = async (kh, date, total) => (await db.query(
  `INSERT INTO delivery_notes (note_code, customer_id, delivery_date, status, total_amount)
   VALUES ($1, $2, $3::date, 'Đã xuất hóa đơn', $4) RETURNING id`, [testCode('PK'), kh, date, total])).rows[0];
const mkReceipt = async (kh, date, amount) => (await db.query(
  `INSERT INTO payment_receipts (receipt_code, customer_id, pay_date, amount)
   VALUES ($1, $2, $3::date, $4) RETURNING id`, [testCode('PR'), kh, date, amount])).rows[0];
async function alloc(kh) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await allocateCustomer(c, kh); await c.query('COMMIT'); }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

test('Dashboard lấy đúng số của receivableTotals (phải trả / đã thu / còn nợ / trả trước)', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const kh = await mkCustomer();
  await mkNote(kh, today, 1000);
  await mkReceipt(kh, today, 1300); // dư 300 → trả trước
  await alloc(kh);

  const t = await receivableTotals(db);
  const r = await call(boss, '/api/dashboard');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const f = r.body.finance;
  assert.ok(f, 'thiếu khối finance');
  assert.equal(money(f.revenue), money(t.billed), 'phải trả lệch');
  assert.equal(money(f.paid), money(t.paid), 'đã thu lệch');
  assert.equal(money(f.debt), money(t.debt), 'còn nợ lệch');
  assert.equal(money(f.credit), money(t.credit), 'trả trước lệch');
  assert.equal(r.body.debt_bad_days, t.settings.bad_days, 'ngưỡng nợ xấu phải cùng cấu hình');
});

test('Báo cáo giám đốc lấy đúng số của receivableTotals', async () => {
  const t = await receivableTotals(db);
  const r = await call(boss, '/api/reports/director?period=month');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const rec = r.body.receivables;
  assert.ok(rec, 'thiếu khối receivables');
  assert.equal(money(rec.billed_total), money(t.billed), 'phải trả lệch');
  assert.equal(money(rec.collected_total), money(t.paid), 'đã thu lệch');
  assert.equal(money(rec.credit_total), money(t.credit), 'trả trước lệch');
  assert.equal(rec.overdue_days, t.settings.bad_days);
});

test('Dashboard và Báo cáo giám đốc ra CÙNG con số công nợ', async () => {
  const dash = (await call(boss, '/api/dashboard')).body.finance;
  const rep = (await call(boss, '/api/reports/director?period=month')).body.receivables;
  assert.equal(money(dash.revenue), money(rep.billed_total), 'phải trả: 2 màn lệch nhau');
  assert.equal(money(dash.paid), money(rep.collected_total), 'đã thu: 2 màn lệch nhau');
  assert.equal(money(dash.credit), money(rep.credit_total), 'trả trước: 2 màn lệch nhau');
});

test('Không có quyền xem tiền → cả 2 màn đều KHÔNG trả số tiền nào', async () => {
  const dash = await call(noMoney, '/api/dashboard');
  assert.equal(dash.status, 200);
  assert.equal(dash.body.finance, null, 'Dashboard vẫn trả số tiền cho người không có quyền');
  const rep = await call(noMoney, '/api/reports/director?period=month');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.receivables, null, 'Báo cáo giám đốc vẫn trả công nợ cho người không có quyền');
});

// ─────────────── Nợ đầu kỳ (Q11 — chủ dự án chốt 2026-12-03: TÍNH CẢ) ───────────────
//
// Trước đây ô "Tổng công nợ" của Báo cáo giám đốc là một câu SQL RIÊNG chỉ đọc delivery_notes nên
// KHÔNG có nợ đầu kỳ, trong khi Dashboard và Báo cáo công nợ thì có → 3 màn ra 3 số.
// Nay mọi số công nợ phải lấy từ MỘT nguồn: core/lib/receivables.js → receivableTotals().
// Hai test "HIỆN TRẠNG" khoá hành vi cũ đã được bỏ đúng theo chỉ dẫn ghi trong chính chúng.
//
// Các test dưới đo MỨC TĂNG, không đo số tuyệt đối: DB test dùng chung giữa các file nên có thể
// còn dữ liệu khách khác (kể cả nợ đầu kỳ) từ file test trước.

const openBal = (kh, total, paid = 0, cutoff = 'CURRENT_DATE') => db.query(
  `INSERT INTO customer_opening_balances (customer_id, cutoff_date, total_debt, paid_before)
   VALUES ($1, ${cutoff}, $2, $3)`, [kh, total, paid]);

/** Số công nợ của Báo cáo giám đốc + của nguồn chung, để đối chiếu. */
async function soLieu() {
  const t = await receivableTotals(db);
  const rep = (await call(boss, '/api/reports/director?period=month')).body.receivables;
  const dash = (await call(boss, '/api/dashboard')).body.finance;
  return { t, rep, dash };
}

test('Q11: khách CHỈ có nợ đầu kỳ → Tổng công nợ của Báo cáo giám đốc phải tăng đúng bằng số đó', async () => {
  const truoc = await soLieu();
  const kh = await mkCustomer();
  await openBal(kh, 7000);
  const sau = await soLieu();

  assert.equal(money(sau.rep.total_debt) - money(truoc.rep.total_debt), 7000,
    'Báo cáo giám đốc phải cộng nợ đầu kỳ vào Tổng công nợ');
  assert.equal(money(sau.rep.total_debt), money(sau.t.debt),
    'Tổng công nợ phải khớp TỪNG ĐỒNG với nguồn chung receivableTotals()');
  assert.equal(money(sau.rep.total_debt), money(sau.dash.debt),
    'Báo cáo giám đốc và Dashboard phải ra cùng một số');
});

test('Q11: tổng các khoảng tuổi nợ phải cộng lại đúng bằng Tổng công nợ (không hụt nợ đầu kỳ)', async () => {
  const kh = await mkCustomer();
  await openBal(kh, 9000);
  const { rep } = await soLieu();
  const b = rep.buckets;
  const tongBucket = money(b.m1 + b.m2 + b.m3_6 + b.gt6);
  assert.equal(tongBucket, money(rep.total_debt),
    `tuổi nợ cộng lại (${tongBucket}) phải bằng Tổng công nợ (${money(rep.total_debt)})`);
});

test('Q11: nợ đầu kỳ vào đúng khoảng tuổi theo cutoff_date của nó', async () => {
  const truoc = (await soLieu()).rep.buckets;
  const kh = await mkCustomer();
  // cutoff cách đây 100 ngày → thuộc khoảng "2–6 tháng" (61–180 ngày)
  await openBal(kh, 4000, 0, "CURRENT_DATE - INTERVAL '100 days'");
  const sau = (await soLieu()).rep.buckets;

  assert.equal(money(sau.m3_6) - money(truoc.m3_6), 4000, 'phải vào khoảng 2–6 tháng');
  assert.equal(money(sau.m1) - money(truoc.m1), 0, 'không được vào khoảng ≤1 tháng');
  assert.equal(money(sau.gt6) - money(truoc.gt6), 0, 'không được vào khoảng trên 6 tháng');
});

test('Q11: khách có CẢ phiếu giao và nợ đầu kỳ → quá hạn + trong hạn = Tổng công nợ', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const kh = await mkCustomer();
  await mkNote(kh, today, 3000);
  await openBal(kh, 6000, 0, "CURRENT_DATE - INTERVAL '400 days'"); // nợ đầu kỳ quá hạn
  const { t, rep } = await soLieu();

  assert.equal(money(rep.total_debt), money(t.debt), 'Tổng công nợ phải khớp nguồn chung');
  assert.equal(money(rep.overdue_amount), money(t.overdue), 'tiền quá hạn phải khớp nguồn chung');
  assert.equal(money(rep.overdue_amount + rep.intime_amount), money(rep.total_debt),
    'quá hạn + trong hạn phải bằng Tổng công nợ');
  assert.equal(rep.customer_count, t.customer_count, 'số khách đang nợ phải khớp nguồn chung');
});

test('Q11: nợ đầu kỳ ĐÃ TRẢ HẾT thì không được cộng vào nợ', async () => {
  const truoc = (await soLieu()).rep;
  const kh = await mkCustomer();
  await openBal(kh, 5000, 5000); // phải trả 5000, đã trả trước 5000 → còn nợ 0
  const sau = (await soLieu()).rep;
  assert.equal(money(sau.total_debt), money(truoc.total_debt),
    'nợ đầu kỳ đã trả hết mà vẫn làm tăng Tổng công nợ');
});

test('Q11: nợ đầu kỳ cũng phải hiện trong danh sách công nợ theo khách của Báo cáo giám đốc', async () => {
  const kh = await mkCustomer();
  await openBal(kh, 123456); // số lớn để chắc chắn vào top 8
  const rep = (await soLieu()).rep;
  const tong = money(rep.by_customer.reduce((s2, r) => s2 + Number(r.debt || 0), 0));
  assert.ok(tong >= 123456, `khách chỉ có nợ đầu kỳ phải xuất hiện trong by_customer (tổng top = ${tong})`);
  const khach = rep.by_customer.find((r) => money(r.debt) === 123456);
  assert.ok(khach, 'không thấy khách có nợ đầu kỳ 123456 trong by_customer');
  assert.equal(money(khach.m1 + khach.m2 + khach.m3_6 + khach.gt6), 123456,
    'tuổi nợ của khách đó phải cộng lại bằng nợ của khách đó');
});

// ─────────────── overdue_count đếm SỐ KHÁCH (chủ dự án chốt 2026-12-03) ───────────────
//
// Trước đây đếm số KHOẢN (mỗi phiếu giao quá hạn là 1, nợ đầu kỳ quá hạn là 1). Đổi thành đếm
// SỐ KHÁCH đang có tiền quá hạn, cho thống nhất với customer_count (cũng đếm khách).
// Nhãn trên web đổi theo: "N khách" thay vì "N phiếu giao".

test('overdue_count đếm SỐ KHÁCH quá hạn, không phải số phiếu', async () => {
  const cu = `CURRENT_DATE - INTERVAL '400 days'`;
  const truoc = (await soLieu()).rep.overdue_count;

  // Khách A: HAI phiếu giao đều quá hạn → vẫn chỉ tính 1 khách
  const a = await mkCustomer();
  await db.query(
    `INSERT INTO delivery_notes (note_code, customer_id, delivery_date, status, total_amount)
     VALUES ($1, $2, ${cu}, 'Đã xuất hóa đơn', 1000)`, [testCode('PQ'), a]);
  await db.query(
    `INSERT INTO delivery_notes (note_code, customer_id, delivery_date, status, total_amount)
     VALUES ($1, $2, ${cu}, 'Đã xuất hóa đơn', 2000)`, [testCode('PQ'), a]);

  // Khách B: chỉ có nợ đầu kỳ quá hạn → tính 1 khách
  const b = await mkCustomer();
  await openBal(b, 5000, 0, cu);

  const sau = await soLieu();
  assert.equal(sau.rep.overdue_count - truoc, 2,
    'phải tăng 2 KHÁCH (A có 2 phiếu quá hạn vẫn chỉ là 1 khách), không phải 3 khoản');
  // và phải khớp đúng số khách có tiền quá hạn trong nguồn chung
  const khachQuaHan = sau.t.rows.filter((r) => r.overdue_debt > 0).length;
  assert.equal(sau.rep.overdue_count, khachQuaHan,
    'overdue_count phải bằng số khách có tiền quá hạn trong receivableTotals()');
});

test('overdue_count không bao giờ lớn hơn số khách đang nợ', async () => {
  const { rep } = await soLieu();
  assert.ok(rep.overdue_count <= rep.customer_count,
    `số khách quá hạn (${rep.overdue_count}) không thể nhiều hơn số khách đang nợ (${rep.customer_count})`);
});
