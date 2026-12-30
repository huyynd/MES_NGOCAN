// Cân cuộn Thổi — sửa lỗi từ review T14 (chủ dự án chốt 2026-12-16):
//  1. Mã dòng {LSX}-{n} CHỈ TĂNG, không cấp lại số đã dùng (kể cả sau khi xóa) — trước đây lấy theo số đuôi lớn nhất
//     ĐANG CÓ nên xóa dòng cuối rồi cân thêm → cuộn mới trùng mã dòng cũ → màn đang mở bấm Lưu xóa/ghi đè nhầm cuộn mới.
//     Áp cho cả dòng gõ tay.
//  2. Gán lần cân chưa gán → cuộn mang NGÀY MES NHẬN gói (Q13), không phải ngày gán.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');
const scale = require('../src/modules/production/scaleService');
const { appendRollTask } = require('../src/modules/production/rollTaskService');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

async function scaleRoll(poId, kg) {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const r = await appendRollTask(c, poId, { actual_qty: kg, machine_id: w.machine, assigned_worker: 'CN', planned_date: '2026-12-16', source: 'scale' });
    await c.query('COMMIT'); return r;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const getTasks = async (po) => (await api(srv.base, admin.token, 'GET', `/api/production-orders/${po.id}/tasks`)).body.data;
const strip = (rows) => rows.map(({ id, created_at, updated_at, machine_name, machine_factory, roll_code, ...t }) => t);
const save = async (po, body) => {
  const r = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`, body);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return getTasks(po);
};
const sfx = (code) => Number(/-(\d+)$/.exec(code)[1]);
const manual = (kg) => ({ stage: 'Thổi', quantity: 100, actual_qty: kg, machine_id: w.machine, assigned_worker: 'CN tay' });

test('Lỗi 1 (gõ tay): xóa dòng cuối rồi thêm dòng mới → mã dòng mới KHÔNG dùng lại số đã xóa', async () => {
  const po = await mkOrder(w);
  const r1 = await save(po, { tasks: [manual(10), manual(11)] });            // -1, -2
  const r2 = await save(po, { tasks: strip(r1.slice(0, 1)) });              // lần Lưu 1: xóa -2
  const r3 = await save(po, { tasks: [...strip(r2), manual(12)] });          // lần Lưu sau: thêm dòng mới
  assert.deepEqual(r3.map((t) => sfx(t.task_code)), [1, 3]);
});

test('Lỗi 1 (cân): xóa cuộn cân cuối rồi cân thêm → cuộn mới mang mã dòng mới; màn cũ bấm Lưu không xóa cuộn mới', async () => {
  const po = await mkOrder(w);
  await scaleRoll(po.id, 30); await scaleRoll(po.id, 31);                   // -1, -2
  const formA = await getTasks(po);                                         // màn A mở, thấy -1, -2
  const afterDel = await save(po, { tasks: strip(formA.slice(0, 1)), known_codes: formA.map((t) => t.task_code) }); // nơi khác xóa -2
  assert.equal(afterDel.length, 1);
  const fresh = await scaleRoll(po.id, 40);                                 // cuộn mới
  assert.equal(sfx(fresh.task_code), 3, 'không cấp lại số 2 đã xóa');
  // Màn A (danh sách cũ) cũng bỏ -2 rồi Lưu → cuộn 40 kg phải còn
  await save(po, { tasks: strip(formA.slice(0, 1)), known_codes: formA.map((t) => t.task_code) });
  const kg = (await db.query(`SELECT actual_qty::float8 a FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows.map((x) => x.a);
  assert.deepEqual(kg, [30, 40]);
});

test('Lỗi 1 (dữ liệu cũ): lệnh có sẵn dòng -7 từ trước khi có bộ đếm → dòng mới là -8', async () => {
  const po = await mkOrder(w);
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, status, seq) VALUES ($1, $2, 'Thổi', 100, 'Chờ', 1)`,
    [po.id, `${po.order_code}-7`]);
  assert.equal(sfx((await scaleRoll(po.id, 20)).task_code), 8);
});

test('Lỗi 2: gán lần cân nhận hôm qua → cuộn mang ngày hôm qua (ngày MES nhận gói)', async () => {
  const { station, device_key } = await scale.createStation(db, { code: `RF-${uid()}`, name: 'Trạm' });
  const res = await fetch(`${srv.base}/api/scale-ingest/${station.code}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Scale-Key': device_key }, body: 'ST,GS,+0034.50kg' });
  const { reading_id } = await res.json();
  // Gói nhận lúc 23:50 giờ VN ngày 15/12 (= 16:50 UTC)
  await db.query(`UPDATE scale_readings SET received_at = '2026-12-15T16:50:00Z' WHERE id = $1`, [reading_id]);
  const po = await mkOrder(w);
  const r = await api(srv.base, admin.token, 'POST', `/api/scale-readings/${reading_id}/assign`,
    { production_order_id: po.id, machine_id: w.machine, assigned_worker: 'CN' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = (await db.query(`SELECT planned_date::text d FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0].d;
  assert.equal(d, '2026-12-15');
});
