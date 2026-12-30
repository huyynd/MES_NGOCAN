// Tablet đội Cắt: bước Thổi phải xong mới được Cắt (chủ dự án chốt 2026-12-17, chỉ khóa trên tablet).
// GET /api/production/execution trả thêm `blow_pending` cho mỗi dòng việc:
//   TRUE  = lệnh còn ít nhất 1 dòng Thổi chưa 'Hoàn thành' (bỏ qua dòng 'Đã hủy')
//   FALSE = mọi dòng Thổi đã xong, hoặc lệnh không có dòng Thổi
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

let seq = 0;
async function addTask(po, stage, status) {
  seq++;
  await db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, status, seq, assigned_worker, source)
     VALUES ($1, $2, $3, 10, $4, $5, 'CN blow test', 'manual')`,
    [po.id, `${po.order_code}-BP${seq}`, stage, status, seq]);
}
async function cutRow(po) {
  const r = await api(srv.base, admin.token, 'GET', `/api/production/execution?worker=${encodeURIComponent('CN blow test')}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.data.find((x) => x.order_code === po.order_code && x.stage === 'Cắt');
  assert.ok(row, 'không thấy dòng Cắt trong danh sách việc');
  return row;
}

test('Thổi còn dòng chưa xong → dòng Cắt có blow_pending = true', async () => {
  const po = await mkOrder(w);
  await addTask(po, 'Thổi', 'Hoàn thành');
  await addTask(po, 'Thổi', 'Đang sản xuất');
  await addTask(po, 'Cắt', 'Chờ');
  assert.equal((await cutRow(po)).blow_pending, true);
});

test('Mọi dòng Thổi Hoàn thành (dòng Đã hủy bỏ qua) → blow_pending = false', async () => {
  const po = await mkOrder(w);
  await addTask(po, 'Thổi', 'Hoàn thành');
  await addTask(po, 'Thổi', 'Đã hủy');
  await addTask(po, 'Cắt', 'Chờ');
  assert.equal((await cutRow(po)).blow_pending, false);
});

test('Lệnh chỉ có Cắt (không có Thổi) → blow_pending = false', async () => {
  const po = await mkOrder(w);
  await addTask(po, 'Cắt', 'Chờ');
  assert.equal((await cutRow(po)).blow_pending, false);
});
