// /reports/output và /reports/director dùng CÙNG periodOutput → cùng kỳ ra cùng số (chốt 2026-11-13).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { vnToday } = require('../src/core/lib/dates');

let srv, admin, noPerm, product;
const orders = [];
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  noPerm = await makeUser({ permissions: { inventory: { view: 'ALLOW' } } });
  product = (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP api kỳ', 'Bán thành phẩm', 'KG') RETURNING id`,
    ['TPA' + Date.now()])).rows[0].id;
  // 1 lệnh cũ còn mở (chuyển kỳ) + 1 lệnh mới
  for (const created of ['2025-06-01', vnToday()]) {
    const id = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit, created_at) VALUES ($1, $2, 800, 'KG', $3::date + time '08:00') RETURNING id`,
      ['TPA' + Date.now() + orders.length, product, created])).rows[0].id;
    orders.push(id);
  }
});
after(async () => {
  await db.query(`DELETE FROM production_orders WHERE id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM products WHERE id = $1`, [product]);
  await srv?.close(); await db.pool.end();
});

test('Báo cáo sản lượng và Báo cáo giám đốc: cùng kỳ ra cùng số', async () => {
  const dir = (await api(srv.base, admin.token, 'GET', '/api/reports/director?period=month')).body;
  const out = await api(srv.base, admin.token, 'GET', `/api/reports/output?from=${dir.from}&to=${dir.to}`);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const s = out.body.summary, o = dir.production.output, c = dir.production.orders;
  assert.deepEqual([s.plan, s.carry_plan, s.new_plan, s.actual, s.remaining], [o.plan, o.carry_plan, o.new_plan, o.actual, o.remaining]);
  assert.deepEqual([s.total, s.running, s.done, s.overdue, s.cancelled], [c.total, c.running, c.done, c.overdue, c.cancelled]);
  const carry = out.body.data.find((r) => r.id === orders[0]);
  assert.equal(carry.period.origin, 'carry');
  assert.ok(carry.product_name && 'assigned_team_display' in carry);
});

test('Lọc theo sản phẩm: tổng chỉ gồm lệnh của sản phẩm đó', async () => {
  const code = (await db.query(`SELECT product_code FROM products WHERE id = $1`, [product])).rows[0].product_code;
  const today = vnToday();
  const r = (await api(srv.base, admin.token, 'GET', `/api/reports/output?from=${today.slice(0, 8)}01&to=${today}&product=${code}`)).body;
  assert.equal(r.summary.total, 2);
  assert.equal(r.summary.plan, 1600);
  assert.equal(r.summary.carry_plan, 800);
});

test('Không có quyền → 403; ngày sai → 400', async () => {
  assert.equal((await api(srv.base, noPerm.token, 'GET', '/api/reports/output?from=2026-11-01&to=2026-11-13')).status, 403);
  assert.equal((await api(srv.base, admin.token, 'GET', '/api/reports/output?from=abc&to=2026-11-13')).status, 400);
});

test('Ngày không tồn tại (2026-13-40) → 400, không phải 500', async () => {
  assert.equal((await api(srv.base, admin.token, 'GET', '/api/reports/output?from=2026-13-40&to=2026-13-41')).status, 400);
});

test('Lọc quá hạn và không có đội: tổng khớp đúng các dòng trả về', async () => {
  const today = vnToday(), from = `${today.slice(0, 8)}01`;
  for (const q of ['status=__overdue__', 'team=__no_team__']) {
    const r = (await api(srv.base, admin.token, 'GET', `/api/reports/output?from=${from}&to=${today}&${q}`)).body;
    const live = r.data.filter((x) => !x.period.cancelled_in_period && !x.period.closed_before);
    assert.equal(r.summary.total, live.length, q);
    if (q.startsWith('status')) assert.ok(r.data.every((x) => x.period.overdue));
  }
});

test('Thẻ thực tế = thành phẩm trong mẫu số tỷ lệ phế (cùng chỉ KG, cùng kỳ)', async () => {
  const dir = (await api(srv.base, admin.token, 'GET', '/api/reports/director?period=month')).body;
  const sum = (await api(srv.base, admin.token, 'GET', `/api/scrap/summary?from=${dir.from}&to=${dir.to}`)).body.data;
  assert.equal(dir.production.output.actual, Math.round(sum.total_finished * 10) / 10);
});
