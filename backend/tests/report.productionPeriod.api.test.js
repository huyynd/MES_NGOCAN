// Báo cáo tab Sản xuất theo kỳ (chủ dự án duyệt 2026-12-21): GET /api/reports/production-period?from=&to= | ?period=week|month
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_prod_period';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, nobody, kpiUser, director, mBlow, mCut, mIdle, kgProduct, pcsProduct;
const orders = [], code = uid();
const Q = '/api/reports/production-period';
const get = (who, q) => api(srv.base, who.token, 'GET', `${Q}${q}`);

const mkMachine = async (n) => (await db.query(`INSERT INTO machines (machine_code, name, factory) VALUES ($1, $2, 'Nhà máy thổi') RETURNING id`, [`MT-${code}-${n}`, `Máy ${n}`])).rows[0].id;
const mkOrder = async (product, unit, created) => {
  const id = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit, status, created_at) VALUES ($1, $2, 1000, $3, 'Đang sản xuất', $4::timestamptz) RETURNING id`,
    [`LT-${uid()}`, product, unit, created])).rows[0].id;
  orders.push(id);
  return id;
};
// at: giờ Việt Nam
const mkTask = (order, stage, machine, qty, at, status = 'Hoàn thành') => db.query(
  `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, machine_id, status, seq, updated_at)
   VALUES ($1, $2, $3, $4, $4, $5, $6, 1, $7::timestamptz)`, [order, `T-${uid()}`, stage, qty, machine, status, `${at}+07`]);

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  nobody = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
  kpiUser = await makeUser({ permissions: { reports: { view: 'ALLOW' } } });
  director = await makeUser({ permissions: { rep_director: { view: 'ALLOW' } } });
  const mkP = async (unit, n) => (await db.query(`INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP kỳ SX', 'Bán thành phẩm', $2) RETURNING id`, [`SPT-${code}-${n}`, unit])).rows[0].id;
  kgProduct = await mkP('KG', 1); pcsProduct = await mkP('CÁI', 2);
  mBlow = await mkMachine('thổi'); mCut = await mkMachine('cắt'); mIdle = await mkMachine('nghỉ');
  const kg = await mkOrder(kgProduct, 'KG', '2024-03-01 08:00+07');
  await mkTask(kg, 'Thổi', mBlow, 500, '2024-03-02 09:00');
  await mkTask(kg, 'Cắt', mCut, 100, '2024-02-29 23:59');           // ngay trước kỳ
  await mkTask(kg, 'Cắt', mCut, 200, '2024-03-01 00:30');           // mép đầu (giờ UTC vẫn là 29/02)
  await mkTask(kg, 'Cắt', mCut, 150, '2024-03-31 23:30');           // mép cuối
  await mkTask(kg, 'Cắt', mCut, 70, '2024-04-01 00:10');            // ngay sau kỳ
  await mkTask(kg, 'Cắt', mCut, 999, '2024-03-15 09:00', 'Đang sản xuất'); // chưa xong → không tính
  const pcs = await mkOrder(pcsProduct, 'CÁI', '2024-03-05 08:00+07');
  await mkTask(pcs, 'Cắt', mCut, 5000, '2024-03-10 09:00');         // đơn vị cái → đếm việc, không cộng kg
});
after(async () => {
  await db.query(`DELETE FROM production_tasks WHERE production_order_id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM production_orders WHERE id = ANY($1)`, [orders]);
  await db.query(`DELETE FROM machines WHERE id = ANY($1)`, [[mBlow, mCut, mIdle]]);
  await db.query(`DELETE FROM products WHERE id = ANY($1)`, [[kgProduct, pcsProduct]]);
  await srv?.close(); await db.pool.end();
});

test('Từng máy: chỉ việc hoàn thành trong kỳ (giờ VN), kg không cộng lẫn đơn vị khác', async () => {
  const r = await get(admin, '?from=2024-03-01&to=2024-03-31');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pick = (id) => { const m = r.body.machines.find((x) => x.id === id); return [m.tasks_done, m.output_kg]; };
  assert.deepEqual(pick(mCut), [3, 350]);
  assert.deepEqual(pick(mBlow), [1, 500]);
  assert.deepEqual(pick(mIdle), [0, 0]);
  const mine = r.body.machines.filter((m) => [mBlow, mCut, mIdle].includes(m.id)).map((m) => m.id);
  assert.deepEqual(mine, [mBlow, mCut, mIdle]); // làm nhiều xếp trước
});

test('Thành phẩm, phế, lệnh của kỳ = Báo cáo giám đốc cùng kỳ', async () => {
  for (const q of ['?from=2024-03-01&to=2024-03-31', '?period=month']) {
    const a = (await get(admin, q)).body, d = (await api(srv.base, admin.token, 'GET', `/api/reports/director${q}`)).body;
    assert.deepEqual([a.from, a.to], [d.from, d.to]);
    assert.deepEqual([a.output.actual, a.output.scrap, a.output.scrap_rate], [d.production.output.actual, d.production.output.scrap, d.production.output.scrap_rate]);
    assert.deepEqual(a.orders, d.production.orders);
  }
});

test('Theo ngày: tới 31 ngày thì từng ngày, dài hơn thì gộp tháng; tổng không đổi', async () => {
  const day = (await get(admin, '?from=2024-03-01&to=2024-03-31')).body.series;
  assert.equal(day.unit, 'day');
  assert.deepEqual(day.rows.map((x) => [x.date, x.finished]), [['2024-03-01', 200], ['2024-03-31', 150]]);
  const mon = (await get(admin, '?from=2024-02-01&to=2024-04-30')).body.series;
  assert.equal(mon.unit, 'month');
  assert.deepEqual(mon.rows.map((x) => [x.date, x.finished]), [['2024-02', 100], ['2024-03', 350], ['2024-04', 70]]);
});

test('Ngày sai / thiếu / ngược → 400', async () => {
  for (const q of ['?from=2024-02-30&to=2024-03-31', '?from=2024-03-01', '?from=2024-03-31&to=2024-03-01']) assert.equal((await get(admin, q)).status, 400, q);
});

test('Quyền: không có quyền báo cáo → 403; Báo cáo KPI hoặc Báo cáo giám đốc → 200', async () => {
  assert.equal((await get(nobody, '')).status, 403);
  assert.equal((await api(srv.base, '', 'GET', Q)).status, 401);
  assert.equal((await get(kpiUser, '')).status, 200);
  assert.equal((await get(director, '')).status, 200);
});
