// Khóa sửa dùng chung cho mọi màn (docs/specs/khoa-sua-dung-chung.md) — cơ chế chi tiết đã thử ở orderLock.test.js
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_lock';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

let srv, w, admin, lan, viewer, x = {};
const as = (u, m, p, b, token) => api(srv.base, u.token, m, `/api${p}`, b, token ? { 'X-Edit-Lock': token } : {});
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const post = async (p, b) => ok(await as(admin, 'POST', p, b));

before(async () => {
  await prepareTestDb(); srv = await startServer(); w = await setupRollWorld();
  admin = await makeUser({ isAdmin: true }); lan = await makeUser({ isAdmin: true });
  viewer = await makeUser({ permissions: { orders: { view: 'ALLOW' } } });
  const s = uid(); const prod = (await one('SELECT product_id FROM production_orders LIMIT 1'))?.product_id || (await mkOrder(w)).product_id
    || (await one('SELECT id FROM products LIMIT 1')).id;
  const customer = await post('/customers', { name: `Khách ${s}`, status: 'Hoạt động' });
  const so = await post('/sales-orders', { customer_id: customer.id, order_date: '2026-12-20', items: [{ product_id: prod, quantity: 10, unit: 'KG', unit_price: 5 }] });
  const soItem = await one('SELECT id FROM sales_order_items WHERE sales_order_id = $1', [so.id]);
  const line = { sales_order_item_id: soItem.id, product_id: prod, product_name: 'SP', quantity: 2, unit: 'KG', unit_price: 5 };
  const dn = await post('/deliveries', { customer_id: customer.id, delivery_date: '2026-12-20', items: [line] });
  const pay = await post('/payment-receipts', { customer_id: customer.id, pay_date: '2026-12-20', amount: 7, method: 'Tiền mặt' });
  const bom = await post('/boms', { product_id: prod, name: `BOM ${s}`, status: 'Hoạt động', lines: [] });
  const proc = await post('/processes', { name: `QT ${s}`, product_id: prod, steps: [] });
  const wh = await post('/warehouses', { name: `Kho ${s}`, warehouse_type: 'TP', status: 'Hoạt động' });
  const zone = await post('/zones', { name: `KV ${s}`, warehouse_id: wh.id });
  const loc = await post('/locations', { name: `VT ${s}`, warehouse_id: wh.id });
  const unit = await makeUnit({ kind: 'XUONG' });
  const lt = await post('/hr/leave-types', { code: `L${s}`.slice(0, 12), name: `Nghỉ ${s}`, paid: true, annual_days: 5, count_mode: 'WORKING' }).catch(async () => one('SELECT id FROM leave_types LIMIT 1'));
  const emp = await one('INSERT INTO employees (employee_code, name) VALUES ($1, $2) RETURNING id', [`T-${s}`, `CN ${s}`]);
  const role = await one(`INSERT INTO roles (role_code, name) VALUES ($1, $1) RETURNING id`, [`R${s}`.slice(0, 20)]);
  const user = await makeUser({ permissions: {} });
  const rec = await one(`INSERT INTO recycling_tickets (ticket_code, status, expected_qty) VALUES ($1, 'Đang tái chế', 100) RETURNING id`, [`TC-${s}`]);
  const shift = await one(`INSERT INTO shifts (name, start_time, end_time) VALUES ($1, '06:00', '14:00') RETURNING id`, [`Ca ${s}`]);
  const product = await one(`INSERT INTO products (product_name, product_type, product_types, unit) VALUES ($1, 'Thành phẩm', '["Thành phẩm"]', 'KG') RETURNING id`, [`SP ${s}`]);
  const bal = `/hr/leave-balances/${emp.id}/2026/${lt.id}`; const openP = `/receivables/${customer.id}/opening`;
  // [màn, đường khóa, [các lần LƯU], [thao tác lẻ]]
  x.cases = [
    ['đơn hàng', `/sales-orders/${so.id}`, [['PUT', '', { note: 'a' }]], [['DELETE', '']]],
    ['phiếu giao', `/deliveries/${dn.id}`, [['PUT', '', { note: 'a' }], ['PUT', '/item-notes', { notes: [] }]], [['POST', '/ship', {}], ['POST', '/returns', {}], ['DELETE', '']]],
    ['phiếu thanh toán', `/payment-receipts/${pay.id}`, [['PUT', '', { customer_id: customer.id, pay_date: '2026-12-20', amount: 7, method: 'Tiền mặt', content: 'a' }]], [['POST', '/cancel', { reason: 'x' }]]],
    ['nợ đầu kỳ', openP, [['PUT', '', { cutoff_date: '2026-01-01', total_debt: 5, paid_before: 0 }]], [['DELETE', '']]],
    ['định mức', `/boms/${bom.id}`, [['PUT', '', { note: 'a' }]], [['DELETE', '']]],
    ['quy trình', `/processes/${proc.id}`, [['PUT', '', { note: 'a' }]], [['DELETE', '']]],
    ['sản phẩm', `/products/${product.id}`, [['PUT', '', { product_name: `SP ${s}`, product_types: ['Thành phẩm'], unit: 'KG' }]], [['DELETE', '']]],
    ['khách hàng', `/customers/${customer.id}`, [['PUT', '', { address: 'a' }]], [['DELETE', '']]],
    ['máy', `/machines/${w.machine}`, [['PUT', '', { machine_type: 'a' }]], [['DELETE', '']]],
    ['kho', `/warehouses/${wh.id}`, [['PUT', '', { description: 'a' }]], [['DELETE', '']]],
    ['khu vực', `/zones/${zone.id}`, [['PUT', '', { description: 'a' }]], [['DELETE', '']]],
    ['vị trí', `/locations/${loc.id}`, [['PUT', '', { name: `VT2 ${s}` }]], [['DELETE', '']]],
    ['ca', `/shifts/${shift.id}`, [['PUT', '', { status: 'Hoạt động' }]], [['DELETE', '']]],
    ['ca (nhân sự)', `/hr/shifts/${shift.id}`, [['PUT', '', { name: `Ca ${s}` }]], []],
    ['nhân viên', `/employees/${emp.id}`, [['PUT', '', { phone: '1' }]], [['DELETE', '']]],
    ['tài khoản', `/users/${user.id}`, [['PUT', '', { full_name: 'a' }]], [['DELETE', '']]],
    ['vai trò', `/roles/${role.id}`, [['PUT', '', { description: 'a' }], ['PUT', '/permissions', { permissions: {} }]], [['DELETE', '']]],
    ['đơn vị', `/hr/org-units/${unit}`, [['PUT', '', { status: 'Hoạt động' }], ['PUT', '/managers', { user_ids: [] }]], []],
    ['loại nghỉ', `/hr/leave-types/${lt.id}`, [['PUT', '', { status: 'Hoạt động' }]], []],
    ['số dư phép', bal, [['PUT', '', { adjusted: 1, reason: 'a' }]], []],
    ['cuộn tái chế', `/recycling/${rec.id}`, [['PUT', '/receive', { rolls: [{ weight: 50 }] }]], [['PUT', '/weigh', {}], ['PUT', '/complete', {}]]],
  ];
  Object.assign(x, { prod, customer, so, soItem, bom, proc, emp, unit });
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Mọi màn: người giữ khóa lưu được, người khác bị chặn cả lưu lẫn thao tác lẻ', async (t) => {
  for (const [name, base, saves, quick] of x.cases) await t.test(name, async () => {
    assert.equal((await as(viewer, 'POST', `${base}/edit-lock`, {})).status, 403, 'không có quyền sửa → 403');
    assert.equal((await as({}, 'POST', `${base}/edit-lock`, {})).status, 401);
    for (const [m, p, b] of saves) assert.equal((await as(viewer, m, base + p, b)).status, 403, 'không quyền → 403 trước khi nói tới khóa');
    const l = ok(await as(lan, 'POST', `${base}/edit-lock`, {}));
    const s = ok(await as(admin, 'GET', `${base}/edit-lock`)).lock; assert.ok(s.user_name && s.noun && !s.token);
    assert.match((await as(admin, 'POST', `${base}/edit-lock`, {})).body.message, /đang sửa .+ này từ \d\d:\d\d/);
    for (const [m, p, b] of [...saves, ...quick]) {
      const r = await as(admin, m, base + p, b);
      assert.equal(r.status, 409, `${m} ${p}: ${r.status} ${JSON.stringify(r.body)}`); assert.match(r.body.message, /đang sửa/);
    }
    for (const [m, p, b] of saves) ok(await as(lan, m, base + p, b, `${uidv()},${l.token}`)); // giữ nhiều khóa cùng lúc
    ok(await as(lan, 'DELETE', `${base}/edit-lock`, undefined, l.token));
    for (const [m, p, b] of saves) assert.match((await as(admin, m, base + p, b)).body.message, /bấm Sửa/); // web cũ, không vào Sửa
    const again = ok(await as(admin, 'POST', `${base}/edit-lock`, { stamp: l.stamp }));
    assert.equal(typeof again.changed, 'boolean');
    ok(await as(lan, 'POST', `${base}/edit-lock/force-release`)); // Admin mở khóa giúp
    assert.equal((await as(admin, saves[0][0], base + saves[0][1], saves[0][2], again.token)).status, 409);
  });
});
const uidv = () => require('crypto').randomUUID();

test('Sửa tiếp: chưa ai đổi → giữ phần đang sửa; đã đổi (kể cả dòng con) → báo changed', async () => {
  const p = `/sales-orders/${x.so.id}`;
  const a = ok(await as(lan, 'POST', `${p}/edit-lock`, {})); await db.query('DELETE FROM edit_locks');
  await db.query('UPDATE sales_order_items SET planned_qty = 3 WHERE sales_order_id = $1', [x.so.id]); // hệ thống tự ghi
  const b = ok(await as(lan, 'POST', `${p}/edit-lock`, { stamp: a.stamp })); assert.equal(b.changed, false);
  await db.query('DELETE FROM edit_locks'); await db.query('UPDATE sales_order_items SET quantity = 11 WHERE sales_order_id = $1', [x.so.id]);
  const c = ok(await as(lan, 'POST', `${p}/edit-lock`, { stamp: a.stamp })); assert.equal(c.changed, true);
  await as(lan, 'DELETE', `${p}/edit-lock`, undefined, c.token);
});

test('Lưu đơn đổi thông số khi lệnh SX của đơn đang có người sửa → chặn, không đổi gì', async () => {
  const po = await mkOrder(w); await db.query('UPDATE production_orders SET sales_order_item_id = $1, sales_order_id = $2 WHERE id = $3', [x.soItem.id, x.so.id, po.id]);
  const lp = ok(await as(lan, 'POST', `/production-orders/${po.id}/edit-lock`, {})); const e = ok(await as(admin, 'POST', `/sales-orders/${x.so.id}/edit-lock`, {}));
  const items = [{ id: x.soItem.id, product_id: x.prod, quantity: 12, unit: 'KG', specs: { 'Màu sắc': `Xanh ${uid()}` } }];
  const before = await one('SELECT quantity, spec_key FROM sales_order_items WHERE id = $1', [x.soItem.id]);
  const r = await as(admin, 'PUT', `/sales-orders/${x.so.id}`, { items }, e.token);
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.message, new RegExp(po.order_code));
  assert.deepEqual(await one('SELECT quantity, spec_key FROM sales_order_items WHERE id = $1', [x.soItem.id]), before);
  await as(lan, 'DELETE', `/production-orders/${po.id}/edit-lock`, undefined, lp.token);
  ok(await as(admin, 'PUT', `/sales-orders/${x.so.id}`, { items }, e.token));
  await as(admin, 'DELETE', `/sales-orders/${x.so.id}/edit-lock`, undefined, e.token);
});

test('Quy trình ↔ định mức ghi chéo: bên kia đang có người sửa thì chặn', async () => {
  const bom = ok(await as(lan, 'POST', `/boms/${x.bom.id}/edit-lock`, {})); const pr = ok(await as(admin, 'POST', `/processes/${x.proc.id}/edit-lock`, {}));
  const link = { linked_bom_id: x.bom.id, steps: [] };
  const r = await as(admin, 'PUT', `/processes/${x.proc.id}`, link, pr.token);
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.message, /định mức/);
  const r2 = await as(lan, 'PUT', `/boms/${x.bom.id}`, { process_id: x.proc.id }, bom.token);
  assert.equal(r2.status, 409, JSON.stringify(r2.body)); assert.match(r2.body.message, /quy trình/);
  await as(lan, 'DELETE', `/boms/${x.bom.id}/edit-lock`, undefined, bom.token);
  ok(await as(admin, 'PUT', `/processes/${x.proc.id}`, link, pr.token));
});

test('Đang sửa hồ sơ nhân viên thì người khác không chuyển tổ được', async () => {
  const l = ok(await as(lan, 'POST', `/employees/${x.emp.id}/edit-lock`, {}));
  assert.equal((await as(admin, 'PUT', `/hr/employees/${x.emp.id}/org-unit`, { org_unit_id: x.unit })).status, 409);
  await as(lan, 'DELETE', `/employees/${x.emp.id}/edit-lock`, undefined, l.token);
});
