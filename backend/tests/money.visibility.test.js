// S1-13 (docs/specs/01-execution-roadmap.md) — ẨN TIỀN với người không có quyền xem tiền.
// Chốt chặn phải ở BACKEND: không được chỉ ẩn trên giao diện, vì ai mở F12 / gọi API trực tiếp
// cũng đọc được. Test gọi API thật và soi JSON trả về có lọt số tiền nào không.
// Quyền tiền có 2 app riêng: 'deliveries' (phiếu giao, phiếu thanh toán, công nợ) và 'orders' (đơn hàng).
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, seer, blind, viewOnly, admin, kh, note, receipt, so;

const VIEW_ALL = {
  deliveries: { view: 'ALLOW', create: 'ALLOW', edit: 'ALLOW', approve: 'ALLOW' },
  orders: { view: 'ALLOW' },
  md_customers: { view: 'ALLOW' },
  rep_director: { view: 'ALLOW' },
};
const withAmounts = (extra = {}) => ({
  ...VIEW_ALL,
  deliveries: { ...VIEW_ALL.deliveries, view_amounts: 'ALLOW', ...extra },
  orders: { ...VIEW_ALL.orders, view_amounts: 'ALLOW' },
});

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  seer = await makeUser({ permissions: withAmounts() });                 // xem được tiền
  blind = await makeUser({ permissions: VIEW_ALL });                      // xem mọi thứ TRỪ tiền
  // fields.amounts = 'view': xem được tiền nhưng KHÔNG được ghi (theo money.js:canEditAmounts)
  viewOnly = await makeUser({ permissions: {
    ...VIEW_ALL,
    deliveries: { ...VIEW_ALL.deliveries, fields: { amounts: 'view' } },
  } });
  admin = await makeUser({ isAdmin: true });

  const s = uid();
  kh = (await db.query(`INSERT INTO customers (customer_code, name, phone, email, address)
    VALUES ($1, $2, '0900000000', 'kh@thu.test', 'Số 1 Đường Thử') RETURNING id`,
    [testCode('KV'), `KH ẩn tiền ${s}`])).rows[0].id;
  const prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit)
    VALUES ($1, $2, 'TP', 'KG') RETURNING id`, [testCode('SV'), `SP ẩn tiền ${s}`])).rows[0].id;
  so = (await db.query(`INSERT INTO sales_orders (order_code, customer_id) VALUES ($1, $2) RETURNING id`,
    [testCode('DV'), kh])).rows[0].id;
  const item = (await db.query(
    `INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit, unit_price)
     VALUES ($1, $2, 100, 'KG', 12345) RETURNING id`, [so, prod])).rows[0].id;
  note = (await db.query(
    `INSERT INTO delivery_notes (note_code, customer_id, sales_order_id, delivery_date, status, total_amount, paid_amount)
     VALUES ($1, $2, $3, CURRENT_DATE, 'Đã xuất hóa đơn', 1234500, 500) RETURNING id`,
    [testCode('PV'), kh, so])).rows[0].id;
  await db.query(
    `INSERT INTO delivery_note_items (delivery_note_id, sales_order_item_id, product_id, quantity, unit, line_no)
     VALUES ($1, $2, $3, 100, 'KG', 1)`, [note, item, prod]);
  receipt = (await db.query(
    `INSERT INTO payment_receipts (receipt_code, customer_id, pay_date, amount) VALUES ($1, $2, CURRENT_DATE, 500) RETURNING id`,
    [testCode('RV'), kh])).rows[0].id;
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);

/** Soi TOÀN BỘ JSON: không được còn trường tiền nào, và không được lọt con số tiền đã dựng. */
function assertNoMoney(body, label) {
  const MONEY_KEYS = ['total_amount', 'paid_amount', 'unit_price', 'amount', 'due', 'debt', 'credit',
    'billed', 'revenue', 'paid', 'overdue_debt', 'overdue_amount', 'total_debt'];
  const SECRET = [1234500, 12345];
  const walk = (v, path) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (MONEY_KEYS.includes(k) && val != null && val !== 0 && val !== '0') {
          assert.fail(`${label}: còn trường tiền "${k}" = ${JSON.stringify(val)} tại ${path}`);
        }
        walk(val, `${path}.${k}`);
      }
      return;
    }
    if (typeof v === 'number' && SECRET.includes(v)) assert.fail(`${label}: lọt số tiền ${v} tại ${path}`);
  };
  walk(body, label);
}

// ───────────────────── Phiếu giao hàng ─────────────────────

test('Danh sách phiếu giao: không có quyền xem tiền → không trả tổng tiền / đã trả', async () => {
  const ok = await call(seer, 'GET', '/api/deliveries');
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 200));
  const mine = ok.body.data.find((r) => r.id === note);
  assert.equal(Number(mine.total_amount), 1234500, 'người có quyền phải thấy tiền');

  const r = await call(blind, 'GET', '/api/deliveries');
  assert.equal(r.status, 200, 'vẫn xem được danh sách, chỉ không thấy tiền');
  const row = r.body.data.find((x) => x.id === note);
  assert.ok(row, 'phiếu phải còn trong danh sách');
  assertNoMoney(r.body, 'GET /api/deliveries');
});

test('Chi tiết phiếu giao: ẩn tiền, ẩn luôn danh sách lần thu và cờ sửa tiền', async () => {
  const ok = await call(seer, 'GET', `/api/deliveries/${note}`);
  assert.equal(ok.status, 200);
  assert.equal(Number(ok.body.total_amount), 1234500);
  assert.ok(Array.isArray(ok.body.payments), 'người có quyền phải thấy các lần thu');
  assert.equal(ok.body.can_edit_amounts, true);

  const r = await call(blind, 'GET', `/api/deliveries/${note}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.payments, undefined, 'không được trả danh sách lần thu');
  assert.equal(r.body.can_edit_amounts, undefined, 'không được trả cờ sửa tiền');
  assertNoMoney(r.body, `GET /api/deliveries/${note}`);
});

test('Dòng hàng giao được của đơn: ẩn đơn giá', async () => {
  const ok = await call(seer, 'GET', `/api/deliveries/from-order/${so}`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 200));
  assert.equal(Number(ok.body.items[0].unit_price), 12345);

  const r = await call(blind, 'GET', `/api/deliveries/from-order/${so}`);
  assert.equal(r.status, 200);
  assertNoMoney(r.body, `GET /api/deliveries/from-order/${so}`);
});

// ───────────────────── Đơn hàng ─────────────────────

test('Đơn hàng (danh sách + chi tiết): ẩn tổng tiền và đơn giá từng dòng', async () => {
  const ok = await call(seer, 'GET', `/api/sales-orders/${so}`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 200));
  assert.equal(Number(ok.body.items[0].unit_price), 12345, 'người có quyền phải thấy đơn giá');

  const list = await call(blind, 'GET', '/api/sales-orders');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((x) => x.id === so), 'đơn phải còn trong danh sách');
  assertNoMoney(list.body, 'GET /api/sales-orders');

  const r = await call(blind, 'GET', `/api/sales-orders/${so}`);
  assert.equal(r.status, 200);
  assertNoMoney(r.body, `GET /api/sales-orders/${so}`);
});

// ───────────────────── Phiếu thanh toán & công nợ: chặn hẳn ─────────────────────

test('Phiếu thanh toán và công nợ: không có quyền xem tiền → 403 ở mọi API', async () => {
  const gets = [
    '/api/payment-receipts',
    `/api/payment-receipts/${receipt}`,
    '/api/receivables',
    `/api/receivables/${kh}`,
  ];
  for (const p of gets) {
    const r = await call(blind, 'GET', p);
    assert.equal(r.status, 403, `GET ${p} → ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /không có quyền xem số liệu tiền/i);
  }
  // Người có quyền thì vào được
  for (const p of gets) {
    const r = await call(seer, 'GET', p);
    assert.equal(r.status, 200, `GET ${p} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('Công nợ của 1 khách: không có quyền xem tiền vẫn biết bị chặn hay không, nhưng KHÔNG thấy số', async () => {
  const r = await call(blind, 'GET', `/api/payment-receipts/customer/${kh}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amounts_hidden, true);
  assert.equal(typeof r.body.level, 'string', 'vẫn phải trả mức chặn để phiếu giao biết đường');
  assertNoMoney(r.body, `GET /api/payment-receipts/customer/${kh}`);

  const ok = await call(seer, 'GET', `/api/payment-receipts/customer/${kh}`);
  assert.equal(ok.status, 200);
  assert.ok(ok.body.settings, 'người có quyền phải thấy ngưỡng công nợ');
});

test('Ghi / sửa / hủy phiếu thanh toán và nợ đầu kỳ: không có quyền → 403, không ghi gì', async () => {
  const writes = [
    ['POST', '/api/payment-receipts', { customer_id: kh, amount: 1000, pay_date: '2026-01-01', method: 'Tiền mặt' }],
    ['PUT', `/api/payment-receipts/${receipt}`, { amount: 9999 }],
    ['POST', `/api/payment-receipts/${receipt}/cancel`, { cancel_reason: 'thử' }],
    ['PUT', `/api/receivables/${kh}/opening`, { cutoff_date: '2025-12-31', total_debt: 1000, paid_before: 0 }],
    ['DELETE', `/api/receivables/${kh}/opening`, undefined],
  ];
  for (const [method, path, body] of writes) {
    const r = await call(blind, method, path, body);
    assert.equal(r.status, 403, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /không có quyền/i);
  }
  // Không được phát sinh chứng từ nào, và phiếu thu cũ không bị đổi
  assert.equal(Number((await db.query(
    `SELECT COUNT(*)::int n FROM payment_receipts WHERE customer_id = $1`, [kh])).rows[0].n), 1);
  const r0 = (await db.query(`SELECT amount::float a, is_cancelled FROM payment_receipts WHERE id = $1`, [receipt])).rows[0];
  assert.deepEqual(r0, { a: 500, is_cancelled: false });
  assert.equal(Number((await db.query(
    `SELECT COUNT(*)::int n FROM customer_opening_balances WHERE customer_id = $1`, [kh])).rows[0].n), 0);
});

// ───────────────────── Dashboard & Báo cáo giám đốc ─────────────────────

test('Dashboard và Báo cáo giám đốc: ẩn hết khối tiền', async () => {
  const d = await call(blind, 'GET', '/api/dashboard');
  assert.equal(d.status, 200);
  assert.equal(d.body.finance, null, 'khối finance phải null');
  assert.deepEqual(d.body.overdue_payments, [], 'không được trả danh sách nợ quá hạn');
  assertNoMoney(d.body, 'GET /api/dashboard');

  const r = await call(blind, 'GET', '/api/reports/director?period=month');
  assert.equal(r.status, 200);
  assert.equal(r.body.receivables, null, 'khối công nợ phải null');
});

// ───────────────────── Thông tin liên hệ khách (core/lib/visibility.js) ─────────────────────

test('Người chỉ XEM đơn: thấy tên khách nhưng không thấy số điện thoại / địa chỉ', async () => {
  // Chỉ quyền xem đơn hàng, không xem danh mục khách, không tạo/sửa đơn, không xem tiền
  const watcher = await makeUser({ permissions: { orders: { view: 'ALLOW' } } });
  const r = await call(watcher, 'GET', '/api/sales-orders');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const row = r.body.data.find((x) => x.id === so);
  assert.ok(row.customer_name, 'vẫn phải thấy TÊN khách');
  assert.equal(row.customer_phone, null, 'không được thấy số điện thoại khách');
});

// ───────────────────── Hiện trạng quyền ghi tiền (liên quan câu hỏi Q2) ─────────────────────

// Audit (06-phan-quyen-bao-mat.md, phát hiện B9): canEditAmounts coi quyền XEM tiền
// (deliveries.view_amounts) là quyền GHI tiền. Nghĩa là ai xem được số tiền thì cũng ghi nhận /
// hủy thanh toán được. Tách hay không tách là câu hỏi Q2, CHƯA chốt — nên chỉ ghi lại hiện trạng.
test('HIỆN TRẠNG: chỉ có quyền XEM tiền là đã ghi được phiếu thanh toán (Q2 chưa chốt)', async () => {
  // Khách riêng để phiếu thu này không trừ vào công nợ của dữ liệu các test khác đang dùng.
  const s = uid();
  const other = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KQ'), `KH Q2 ${s}`])).rows[0].id;
  const r = await call(seer, 'POST', '/api/payment-receipts',
    { customer_id: other, amount: 1000, pay_date: '2026-01-02', method: 'Tiền mặt' });
  assert.ok(r.status < 300 && r.body.receipt_code,
    'Nếu test này đỏ: quyền xem/ghi tiền đã được tách (Q2) — sửa test theo quyết định mới. '
    + `Thực tế: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
});

test('fields.amounts = "view": xem được tiền nhưng KHÔNG ghi được', async () => {
  const ok = await call(viewOnly, 'GET', `/api/deliveries/${note}`);
  assert.equal(ok.status, 200);
  assert.equal(Number(ok.body.total_amount), 1234500, 'amounts = view thì vẫn phải xem được tiền');
  assert.equal(ok.body.can_edit_amounts, false, 'nhưng cờ sửa tiền phải là false');

  const r = await call(viewOnly, 'POST', '/api/payment-receipts',
    { customer_id: kh, amount: 1000, pay_date: '2026-01-03', method: 'Tiền mặt' });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.match(r.body.message, /ghi nhận \/ hủy thanh toán/i);
});

test('Admin xem và ghi được tiền ở mọi màn', async () => {
  for (const p of ['/api/payment-receipts', '/api/receivables', `/api/deliveries/${note}`, '/api/dashboard']) {
    assert.equal((await call(admin, 'GET', p)).status, 200, `GET ${p}`);
  }
  assert.equal((await call(admin, 'GET', '/api/dashboard')).body.finance != null, true);
});
