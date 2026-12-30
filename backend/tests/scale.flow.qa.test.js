// Cân cuộn Thổi — T15: QA TOÀN LUỒNG (API, DB test) — gắn trạm → cân 3 lần → tổ trưởng sửa / xóa (có cuộn mới đến
// giữa lúc đang sửa) → Hoàn thành hàng loạt → tồn kho theo cuộn và Σ khớp một lệnh gõ tay cùng số kg;
// màn cũ (không gửi known_codes) bấm Lưu → cuộn cân còn nguyên.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_scale';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, rollMap, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');
const scale = require('../src/modules/production/scaleService');

let srv, admin, leader, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  leader = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } }); // tổ trưởng: quyền sẵn có
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

async function mkStation() {
  const { station, device_key } = await scale.createStation(db, { code: `QA-${uid()}`, name: 'Trạm QA' });
  return { ...station, key: device_key };
}
const press = async (st, kg) => {
  const res = await fetch(`${srv.base}/api/scale-ingest/${st.code}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Scale-Key': st.key },
    body: `ST,GS,+${kg.toFixed(2).padStart(7, '0')}kg\r\n`,
  });
  const body = await res.json();
  assert.equal(body.result, 'CREATED', JSON.stringify(body));
  return body;
};
const getTasks = async (po, who = leader) => (await api(srv.base, who.token, 'GET', `/api/production-orders/${po.id}/tasks`)).body.data;
const save = async (po, tasks, knownCodes) => {
  const r = await api(srv.base, leader.token, 'PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks, ...(knownCodes ? { known_codes: knownCodes } : {}) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return getTasks(po);
};
const complete = async (po, codes) => {
  const r = await api(srv.base, leader.token, 'POST', `/api/production-orders/${po.id}/complete-tasks`,
    { tasks: codes.map((task_code) => ({ task_code })) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
// Lô nhập kho thật của lệnh (kho / SP do luồng Hoàn thành cũ chọn — cân không đụng tới): tìm theo mã lô = mã lệnh.
const outLot = async (po) => (await db.query(`SELECT product_id, location_id, spec_key, lot_code FROM inventory_stock WHERE lot_code = $1`, [po.order_code])).rows[0];
const strip = (rows) => rows.map(({ id, created_at, updated_at, machine_name, machine_factory, ...t }) => t); // payload kiểu màn hình
const tail = (code) => code.slice(code.lastIndexOf('_1_'));
const orderSums = async (po) => (await db.query(
  `SELECT COALESCE(SUM(actual_qty),0)::float8 AS act, COUNT(*)::int AS n FROM production_tasks WHERE production_order_id = $1 AND stage = 'Thổi'`,
  [po.id])).rows[0];

test('T15: gắn → cân 3 lần → tổ trưởng sửa/xóa (cuộn thứ 4 đến lúc đang sửa) → Hoàn thành hàng loạt → kho khớp lệnh gõ tay', async () => {
  const st = await mkStation();
  const po = await mkOrder(w);
  const r = await api(srv.base, leader.token, 'POST', `/api/scales/${st.id}/bind`,
    { production_order_id: po.id, machine_id: w.machine, assigned_worker: 'CN cân' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // Công nhân bấm cân 3 lần
  for (const kg of [34.5, 30.2, 28]) await press(st, kg);
  const loaded = await getTasks(po); // tổ trưởng mở màn LSX
  assert.deepEqual(loaded.map((t) => [tail(t.roll_code), Number(t.actual_qty), t.source, t.status]),
    [['_1_001', 34.5, 'scale', 'Chờ'], ['_1_002', 30.2, 'scale', 'Chờ'], ['_1_003', 28, 'scale', 'Chờ']]);
  const known = loaded.map((t) => t.task_code);

  // Trong lúc tổ trưởng đang sửa, công nhân bấm cân thêm 1 cuộn
  await press(st, 31.4);

  // Tổ trưởng: sửa cuộn 1 thành 35 kg, xóa cuộn 3 (cân nhầm), Lưu (màn mới gửi known_codes)
  const edited = strip(loaded).filter((t) => !t.roll_code.endsWith('_1_003'))
    .map((t) => (t.roll_code.endsWith('_1_001') ? { ...t, actual_qty: 35 } : t));
  const afterSave = await save(po, edited, known);
  assert.deepEqual(afterSave.map((t) => [tail(t.roll_code), Number(t.actual_qty), t.source]),
    [['_1_001', 35, 'scale'], ['_1_002', 30.2, 'scale'], ['_1_004', 31.4, 'scale']],
    'cuộn 3 bị xóa có chủ ý; cuộn 4 đến sau khi tải vẫn còn');

  // Lần cân của cuộn đã xóa: không quay lại danh sách chờ xử lý (task_id → NULL, vẫn CREATED)
  const rd3 = (await db.query(`SELECT result, task_id FROM scale_readings WHERE station_id = $1 AND weight_kg = 28`, [st.id])).rows[0];
  assert.deepEqual(rd3, { result: 'CREATED', task_id: null });

  // Hoàn thành hàng loạt (luồng cũ)
  await complete(po, afterSave.map((t) => t.task_code));
  const done = await getTasks(po);
  assert.ok(done.every((t) => t.status === 'Hoàn thành'), JSON.stringify(done.map((t) => t.status)));

  // Lệnh đối chứng gõ tay cùng số kg
  const manual = await mkOrder(w);
  const mRows = await save(manual, [35, 30.2, 31.4].map((kg) => ({ stage: 'Thổi', quantity: 0, actual_qty: kg, machine_id: w.machine, assigned_worker: 'CN tay' })));
  await complete(manual, mRows.map((t) => t.task_code));

  // Tồn kho theo cuộn + Σ lô khớp nhau và khớp Σ dòng
  const scaleRolls = Object.fromEntries(Object.entries(await rollMap(await outLot(po))).map(([k, v]) => [tail(k), v]));
  const manualRolls = Object.values(await rollMap(await outLot(manual)));
  assert.deepEqual(scaleRolls, { _1_001: [35, 'Còn'], _1_002: [30.2, 'Còn'], _1_004: [31.4, 'Còn'] });
  assert.deepEqual(Object.values(scaleRolls).map(([q]) => q).sort(), manualRolls.map(([q]) => q).sort());
  const sLot = await lotQty(await outLot(po)); const mLot = await lotQty(await outLot(manual));
  assert.ok(Math.abs(sLot - 96.6) < 1e-6, `lô cân ${sLot}`);
  assert.ok(Math.abs(sLot - mLot) < 1e-6, `lô cân ${sLot} ≠ lô gõ tay ${mLot}`);
  assert.equal((await orderSums(po)).act, (await orderSums(manual)).act);

  // Tiến độ lệnh (recompute) giống nhau giữa lệnh cân và lệnh gõ tay
  const ord = async (p) => (await db.query(`SELECT status FROM production_orders WHERE id = $1`, [p.id])).rows[0];
  assert.deepEqual(await ord(po), await ord(manual));
});

test('T15: màn cũ (không gửi known_codes) bấm Lưu → cuộn cân vẫn còn, kể cả khi màn chưa từng thấy', async () => {
  const st = await mkStation(); const po = await mkOrder(w);
  await api(srv.base, leader.token, 'POST', `/api/scales/${st.id}/bind`, { production_order_id: po.id, machine_id: w.machine });
  const manualOnly = await save(po, [{ stage: 'Thổi', quantity: 100, actual_qty: 20, machine_id: w.machine }]);
  await press(st, 25); await press(st, 26);
  // Màn cũ chỉ biết dòng gõ tay, sửa ghi chú rồi Lưu — không gửi known_codes
  const rows = await save(po, strip(manualOnly).map((t) => ({ ...t, note: 'sửa' })));
  assert.deepEqual(rows.map((t) => [t.source, Number(t.actual_qty)]), [['manual', 20], ['scale', 25], ['scale', 26]]);
  assert.equal(rows[0].note, 'sửa');
});
