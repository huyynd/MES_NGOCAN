// Cân cuộn Thổi — T6 (gắn / nhả trạm), T7 (đọc cho Tablet, lần cân chờ xử lý), T8 (quản trị trạm).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

let srv, admin, lead, viewer, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  lead = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });   // tổ trưởng
  viewer = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

const A = (who, m, p, b) => api(srv.base, who.token, m, p, b);
async function mkStation() {
  const r = await A(admin, 'POST', '/api/scale-stations', { code: `SC-${uid()}`, name: 'Trạm' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...r.body.data, key: r.body.device_key };
}
const send = (st, raw) => fetch(`${srv.base}/api/scale-ingest/${st.code}`, {
  method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Scale-Key': st.key }, body: raw }).then((r) => r.json());
const bindBody = (po) => ({ production_order_id: po.id, machine_id: w.machine, assigned_worker: 'CN' });

test('T6: 2 lần gắn đồng thời vào cùng trạm → đúng 1 thành công, 1 nhận 409 kèm lệnh đang giữ', async () => {
  const st = await mkStation(); const p1 = await mkOrder(w); const p2 = await mkOrder(w);
  const [a, b] = await Promise.all([A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p1)), A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p2))]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const lost = a.status === 409 ? a : b;
  assert.match(lost.body.message, /đang gắn với lệnh/);
  assert.ok(lost.body.holder.order_code);
  assert.equal((await db.query(`SELECT COUNT(*)::int n FROM scale_bindings WHERE station_id = $1 AND status = 'ACTIVE'`, [st.id])).rows[0].n, 1);
});

test('T6: nhả trạm → gắn lệnh khác được; nhả khi chưa gắn → 400', async () => {
  const st = await mkStation(); const p1 = await mkOrder(w); const p2 = await mkOrder(w);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p1))).status, 200);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/release`, {})).status, 200);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/release`, {})).status, 400);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p2))).status, 200);
  const rows = (await db.query(`SELECT status, release_reason, released_by FROM scale_bindings WHERE station_id = $1 ORDER BY bound_at`, [st.id])).rows;
  assert.deepEqual(rows.map((r) => [r.status, r.release_reason]), [['RELEASED', 'MANUAL'], ['ACTIVE', null]]);
  assert.equal(rows[0].released_by, lead.id);
});

test('T6: gắn lệnh Đã hủy → 400; lệnh không tồn tại → 404; trạm id lạ → 404', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [po.id]);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(po))).status, 400);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/bind`, { production_order_id: '00000000-0000-4000-8000-000000000000' })).status, 404);
  assert.equal((await A(lead, 'POST', `/api/scales/abc/bind`, bindBody(po))).status, 404);
});

test('T6: lệnh cũ của trạm đã Hủy → gắn lệnh mới được luôn (tự nhả ORDER_CLOSED)', async () => {
  const st = await mkStation(); const p1 = await mkOrder(w); const p2 = await mkOrder(w);
  await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p1));
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [p1.id]);
  assert.equal((await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(p2))).status, 200);
});

test('T6: người chỉ có quyền xem → không gắn / nhả được (403)', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  assert.equal((await A(viewer, 'POST', `/api/scales/${st.id}/bind`, bindBody(po))).status, 403);
  assert.equal((await A(viewer, 'POST', `/api/scales/${st.id}/release`, {})).status, 403);
});

test('T7: live — lệnh đang gắn, tổng cuộn Thổi (gõ tay + cân), 5 lần cân gần nhất kèm mã cuộn', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  await A(admin, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [{ stage: 'Thổi', quantity: 100, actual_qty: 30, machine_id: w.machine, assigned_worker: 'CN tay' }] });
  await A(lead, 'POST', `/api/scales/${st.id}/bind`, bindBody(po));
  await send(st, 'ST,GS,+0034.50kg'); await send(st, 'ERR');
  const r = await A(viewer, 'GET', `/api/scales/${st.id}/live`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.binding.order_code, po.order_code);
  assert.deepEqual(r.body.totals, { rolls: 2, actual_kg: 64.5, scale_rolls: 1, planned_qty: 1000 });
  assert.deepEqual(r.body.recent.map((x) => x.result), ['PARSE_ERROR', 'CREATED']);
  assert.equal(r.body.recent[1].roll_code, `${po.order_code}_1_002`);
  assert.equal(r.body.station.online, true);
  assert.equal(r.body.last_reading_id, r.body.recent[0].id);
  const list = await A(viewer, 'GET', '/api/scales');
  assert.ok(list.body.data.find((s) => s.id === st.id && s.order_code === po.order_code && s.online));
});

test('T7: lần cân chưa gán → tổ trưởng gán vào lệnh → có cuộn; gán lần 2 → 409; bỏ qua lần khác', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  await send(st, 'ST,GS,+0034.50kg'); await send(st, 'ST,GS,+0020.00kg'); await send(st, 'ERR');
  const pend = (await A(lead, 'GET', '/api/scale-readings/pending')).body.data.filter((x) => x.station_code === st.code);
  assert.deepEqual(pend.map((x) => x.weight_kg), [20, 34.5]); // chuỗi hỏng (không có kg) không hiện
  const first = pend.find((x) => x.weight_kg === 34.5);
  const r1 = await A(lead, 'POST', `/api/scale-readings/${first.id}/assign`, bindBody(po));
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.data.roll_code, `${po.order_code}_1_001`);
  assert.equal((await A(lead, 'POST', `/api/scale-readings/${first.id}/assign`, bindBody(po))).status, 409);
  const other = pend.find((x) => x.weight_kg === 20);
  assert.equal((await A(lead, 'POST', `/api/scale-readings/${other.id}/dismiss`, {})).status, 200);
  assert.equal((await A(lead, 'POST', `/api/scale-readings/${other.id}/dismiss`, {})).status, 409);
  const t = (await db.query(`SELECT actual_qty::float8 a, source FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows;
  assert.deepEqual(t, [{ a: 34.5, source: 'scale' }]);
  const rd = (await db.query(`SELECT result, assigned_by FROM scale_readings WHERE id = $1`, [first.id])).rows[0];
  assert.deepEqual(rd, { result: 'CREATED', assigned_by: lead.id });
});

test('T7: gán lần cân vào lệnh vượt trần → 400, lần cân vẫn chờ xử lý', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  await db.query(`UPDATE production_orders SET quantity = 10 WHERE id = $1`, [po.id]);
  await send(st, 'ST,GS,+0034.50kg');
  const id = (await A(lead, 'GET', '/api/scale-readings/pending')).body.data.find((x) => x.station_code === st.code).id;
  const r = await A(lead, 'POST', `/api/scale-readings/${id}/assign`, bindBody(po));
  assert.equal(r.status, 400); assert.match(r.body.message, /150%/);
  assert.equal((await db.query(`SELECT result FROM scale_readings WHERE id = $1`, [id])).rows[0].result, 'UNASSIGNED');
});

test('T8: chỉ Admin quản trị trạm; khóa chỉ hiện 1 lần, cấp lại thì khóa cũ hết hiệu lực', async () => {
  assert.equal((await A(lead, 'POST', '/api/scale-stations', { code: `X-${uid()}`, name: 'x' })).status, 403);
  assert.equal((await A(lead, 'GET', '/api/scale-stations')).status, 403);
  const st = await mkStation();
  const list = (await A(admin, 'GET', '/api/scale-stations')).body.data;
  const row = list.find((s) => s.id === st.id);
  assert.ok(row && !('device_key_hash' in row) && !('device_key' in row));
  const rot = await A(admin, 'POST', `/api/scale-stations/${st.id}/rotate-key`, {});
  assert.ok(rot.body.device_key && rot.body.device_key !== st.key);
  const old = await fetch(`${srv.base}/api/scale-ingest/${st.code}`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Scale-Key': st.key }, body: '1' });
  assert.equal(old.status, 401);
  assert.equal((await send({ ...st, key: rot.body.device_key }, 'ST,GS,+1.00kg')).result, 'UNASSIGNED');
});

test('T8: sửa trạm (kiểu đọc chuỗi, mức tối thiểu); dữ liệu sai → 400; trùng mã → 409', async () => {
  const st = await mkStation(); const st2 = await mkStation();
  const r = await A(admin, 'PUT', `/api/scale-stations/${st.id}`, { parser_config: { mode: 'REVERSED' }, min_weight_kg: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.parser_config.mode, 'REVERSED'); assert.equal(r.body.data.min_weight_kg, 2);
  assert.equal((await A(admin, 'PUT', `/api/scale-stations/${st.id}`, { parser_config: { mode: 'XYZ' } })).status, 400);
  assert.equal((await A(admin, 'PUT', `/api/scale-stations/${st.id}`, { parser_config: { mode: 'CUSTOM_REGEX', regex: '(' } })).status, 400);
  assert.equal((await A(admin, 'PUT', `/api/scale-stations/${st.id}`, { min_weight_kg: -1 })).status, 400);
  assert.equal((await A(admin, 'PUT', `/api/scale-stations/${st.id}`, { code: st2.code })).status, 409);
  assert.equal((await A(admin, 'POST', '/api/scale-stations', { code: 'có dấu cách', name: 'x' })).status, 400);
});

test('T8: xem 20 chuỗi gốc gần nhất (để dò định dạng cân)', async () => {
  const st = await mkStation();
  for (let i = 0; i < 22; i++) await send(st, `RAW-${i}`);
  const r = await A(admin, 'GET', `/api/scale-stations/${st.id}/raw`);
  assert.equal(r.body.data.length, 20);
  assert.equal(r.body.data[0].raw_frame, 'RAW-21');
  assert.equal((await A(lead, 'GET', `/api/scale-stations/${st.id}/raw`)).status, 403);
});
