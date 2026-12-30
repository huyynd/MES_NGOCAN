// Cân cuộn Thổi — T5: cửa nhận gói cân POST /api/scale-ingest/:code (khóa thiết bị, không qua đăng nhập).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');
const scale = require('../src/modules/production/scaleService');
const { vnToday } = require('../src/core/lib/dates');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

async function mkStation(cfg = {}) {
  const { station, device_key } = await scale.createStation(db, { code: `SC-${uid()}`, name: 'Trạm test', parser_config: cfg });
  return { ...station, key: device_key };
}
const send = async (st, raw, { key = st.key, json = false } = {}) => {
  const res = await fetch(`${srv.base}/api/scale-ingest/${st.code}`, {
    method: 'POST',
    headers: { 'Content-Type': json ? 'application/json' : 'text/plain', ...(key ? { 'X-Scale-Key': key } : {}) },
    body: json ? JSON.stringify({ raw }) : raw,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const bind = (st, po) => api(srv.base, admin.token, 'POST', `/api/scales/${st.id}/bind`,
  { production_order_id: po.id, machine_id: w.machine, assigned_worker: 'CN cân' });
const readings = async (st) => (await db.query(
  `SELECT result, weight_kg::float8 kg, reject_reason, task_id, raw_frame FROM scale_readings WHERE station_id = $1 ORDER BY id`, [st.id])).rows;
const tasks = async (po) => (await db.query(
  `SELECT task_code, actual_qty::float8 a, quantity::float8 q, status, source, planned_date::text d, machine_id, assigned_worker, roll_code
     FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;

test('T5: trạm gắn LSX, cân gửi 34,5 kg → 1 dòng Thổi chờ, ngày hôm nay, máy + công nhân theo lần gắn', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  assert.equal((await bind(st, po)).status, 200);
  const r = await send(st, 'ST,GS,+0034.50kg\r\n');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result, 'CREATED');
  assert.equal(r.body.roll_code, `${po.order_code}_1_001`);
  const t = await tasks(po);
  assert.equal(t.length, 1);
  assert.deepEqual({ ...t[0], roll_code: undefined }, { task_code: `${po.order_code}-1`, a: 34.5, q: 0, status: 'Chờ', source: 'scale',
    d: vnToday(), machine_id: w.machine, assigned_worker: 'CN cân', roll_code: undefined });
  const rd = await readings(st);
  assert.equal(rd.length, 1); assert.equal(rd[0].result, 'CREATED'); assert.ok(rd[0].task_id);
  assert.equal(rd[0].raw_frame, 'ST,GS,+0034.50kg\r\n');
});

test('T5: gửi dạng JSON { raw } cũng nhận', async () => {
  const st = await mkStation(); const po = await mkOrder(w); await bind(st, po);
  const r = await send(st, 'wn0025.4kg', { json: true });
  assert.equal(r.body.result, 'CREATED', JSON.stringify(r.body));
  assert.equal((await tasks(po))[0].a, 25.4);
});

test('T5 (Q9): bấm cân 2 lần → 2 cuộn', async () => {
  const st = await mkStation(); const po = await mkOrder(w); await bind(st, po);
  await send(st, 'ST,GS,+0034.50kg'); await send(st, 'ST,GS,+0034.50kg');
  assert.deepEqual((await tasks(po)).map((t) => t.roll_code), [`${po.order_code}_1_001`, `${po.order_code}_1_002`]);
});

test('T5: trạm chưa gắn LSX → không tạo cuộn, lưu UNASSIGNED (không mất số)', async () => {
  const st = await mkStation();
  const r = await send(st, 'ST,GS,+0034.50kg');
  assert.equal(r.status, 200); assert.equal(r.body.result, 'UNASSIGNED');
  assert.deepEqual((await readings(st)).map((x) => [x.result, x.kg]), [['UNASSIGNED', 34.5]]);
});

test('T5: chuỗi hỏng → PARSE_ERROR; chưa ổn định (US) / dưới mức tối thiểu → REJECTED; không tạo cuộn', async () => {
  const st = await mkStation(); const po = await mkOrder(w); await bind(st, po);
  assert.equal((await send(st, 'ERR')).body.result, 'PARSE_ERROR');
  assert.equal((await send(st, 'US,GS,+0034.50kg')).body.result, 'REJECTED');
  assert.equal((await send(st, 'ST,GS,+0000.05kg')).body.result, 'REJECTED');
  assert.equal((await send(st, 'ST,GS,-0001.00kg')).body.result, 'REJECTED');
  assert.equal((await tasks(po)).length, 0);
  assert.deepEqual((await readings(st)).map((x) => x.result), ['PARSE_ERROR', 'REJECTED', 'REJECTED', 'REJECTED']);
  assert.ok((await readings(st)).slice(1).every((x) => x.reject_reason));
});

test('T5: vượt trần 150% → REJECTED kèm lý do, số vẫn được lưu', async () => {
  const st = await mkStation(); const po = await mkOrder(w); await bind(st, po); // trần 1500
  await db.query(`UPDATE production_orders SET quantity = 20 WHERE id = $1`, [po.id]); // trần 30
  const r = await send(st, 'ST,GS,+0034.50kg');
  assert.equal(r.body.result, 'REJECTED');
  const rd = await readings(st);
  assert.match(rd[0].reject_reason, /150%/); assert.equal(rd[0].kg, 34.5);
});

test('T5: lệnh đã Hủy → tự nhả trạm, gói thành UNASSIGNED', async () => {
  const st = await mkStation(); const po = await mkOrder(w); await bind(st, po);
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [po.id]);
  const r = await send(st, 'ST,GS,+0034.50kg');
  assert.equal(r.body.result, 'UNASSIGNED');
  const b = (await db.query(`SELECT status, release_reason FROM scale_bindings WHERE station_id = $1`, [st.id])).rows[0];
  assert.deepEqual(b, { status: 'RELEASED', release_reason: 'ORDER_CLOSED' });
});

test('T5: sai khóa / không khóa / mã trạm lạ / trạm tắt → 401, không ghi gì', async () => {
  const st = await mkStation();
  assert.equal((await send(st, 'ST,GS,+1.00kg', { key: 'sai' })).status, 401);
  assert.equal((await send(st, 'ST,GS,+1.00kg', { key: null })).status, 401);
  assert.equal((await send({ ...st, code: 'KHONG-CO' }, 'ST,GS,+1.00kg')).status, 401);
  await db.query(`UPDATE scale_stations SET is_active = FALSE WHERE id = $1`, [st.id]);
  assert.equal((await send(st, 'ST,GS,+1.00kg')).status, 401);
  assert.equal((await readings(st)).length, 0);
});

test('T5: nhận gói → cập nhật last_packet_at; khóa lưu dạng băm, không lưu khóa gốc', async () => {
  const st = await mkStation();
  await send(st, 'ST,GS,+1.00kg');
  const row = (await db.query(`SELECT last_packet_at, device_key_hash FROM scale_stations WHERE id = $1`, [st.id])).rows[0];
  assert.ok(row.last_packet_at);
  assert.ok(row.device_key_hash && row.device_key_hash !== st.key && !row.device_key_hash.includes(st.key));
});
