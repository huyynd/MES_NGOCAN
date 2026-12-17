// Tồn kho theo cuộn — cấp mã khi lưu phân công, Hoàn thành Thổi/Cắt, Hủy hoàn thành (T5, T7, T8, T10).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, rollMap, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');

let srv, admin, editor, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

const line = (stage, qty, extra = {}) => ({ stage, quantity: qty, actual_qty: qty, machine_id: w.machine, assigned_worker: 'CN test', ...extra });
const getTasks = async (po) => (await api(srv.base, admin.token, 'GET', `/api/production-orders/${po.id}/tasks`)).body.data;
const save = async (po, tasks, who = admin) => {
  const r = await api(srv.base, who.token, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return getTasks(po);
};
const complete = async (po, items) => api(srv.base, admin.token, 'POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: items });
const btpLot = (po) => ({ product_id: w.roll, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code });
const tpLot = (po) => ({ product_id: w.bag, location_id: w.tpLoc, spec_key: w.specKey, lot_code: po.order_code });
// Bỏ trường server tự thêm — giống payload app mobile (không biết roll_code)
const asMobile = (rows) => rows.map(({ roll_code, id, created_at, updated_at, machine_name, machine_factory, ...t }) => t);

test('T5/TC1: 2 dòng Thổi + 1 Cắt → _1_001, _1_002, _2_001', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 100), line('Thổi', 80), line('Cắt', 150)]);
  assert.deepEqual(rows.map((t) => t.roll_code), [`${po.order_code}_1_001`, `${po.order_code}_1_002`, `${po.order_code}_2_001`]);
});

test('T5/TC3: lưu lại nhiều lần (payload kiểu mobile, không roll_code) → mã không đổi', async () => {
  const po = await mkOrder(w);
  const first = await save(po, [line('Thổi', 100), line('Cắt', 100)]);
  const again = await save(po, asMobile(first).map((t) => ({ ...t, note: 'sửa' })));
  const third = await save(po, asMobile(again));
  assert.deepEqual(third.map((t) => t.roll_code), first.map((t) => t.roll_code));
  assert.deepEqual(third.map((t) => t.task_code), first.map((t) => t.task_code));
});

test('T5/TC2: xóa _1_003 rồi thêm Thổi → _1_004 (không dùng lại số); client tự gửi roll_code bị bỏ qua', async () => {
  const po = await mkOrder(w);
  const r1 = await save(po, [line('Thổi', 50), line('Thổi', 50), line('Thổi', 50), line('Cắt', 100)]);
  const kept = asMobile(r1).filter((t) => t.stage === 'Cắt' || !r1.find((x) => x.task_code === t.task_code).roll_code.endsWith('_1_003'));
  const r2 = await save(po, [...kept, line('Thổi', 50, { roll_code: `${po.order_code}_1_002` })]);
  assert.deepEqual(r2.map((t) => t.roll_code).sort(),
    [`${po.order_code}_1_001`, `${po.order_code}_1_002`, `${po.order_code}_1_004`, `${po.order_code}_2_001`]);
});

test('T5: đổi công đoạn dòng cũ (Thổi → Cắt) → cấp mã Cắt mới', async () => {
  const po = await mkOrder(w);
  const r1 = await save(po, [line('Thổi', 100), line('Cắt', 100)]);
  const r2 = await save(po, asMobile(r1).map((t) => ({ ...t, stage: 'Cắt' })).concat([line('Thổi', 100)]));
  assert.deepEqual(r2.map((t) => t.roll_code), [`${po.order_code}_2_002`, `${po.order_code}_2_001`, `${po.order_code}_1_002`]);
});

test('T7/TC4: Thổi hoàn thành 100 kg → lô BTP +100, cuộn _1_001 = 100 "Còn"', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 100), line('Cắt', 100, { actual_qty: null })]);
  const r = await complete(po, [{ task_code: rows[0].task_code }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await lotQty(btpLot(po)), 100);
  assert.deepEqual(await rollMap(btpLot(po)), { [`${po.order_code}_1_001`]: [100, 'Còn'] });
});

async function blowAndCut(blows, cut, cutExtra = {}) {
  const po = await mkOrder(w);
  const rows = await save(po, [...blows.map((q) => line('Thổi', q)), line('Cắt', cut)]);
  const r = await complete(po, rows.map((t) => ({ task_code: t.task_code, ...(t.stage === 'Cắt' ? cutExtra : {}) })));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { po, rows: await getTasks(po) };
}

test('T8/TC5+TC7: cuộn 100 + 80, Cắt 130 → 001 Hết, 002 Đang cắt dở 50, lô 50; TP +130 cuộn _2_001', async () => {
  const { po, rows } = await blowAndCut([100, 80], 130);
  const c = po.order_code;
  assert.deepEqual(await rollMap(btpLot(po)), { [`${c}_1_001`]: [0, 'Hết'], [`${c}_1_002`]: [50, 'Đang cắt dở'] });
  assert.equal(await lotQty(btpLot(po)), 50);
  assert.equal(await lotQty(tpLot(po)), 130);
  assert.deepEqual(await rollMap(tpLot(po)), { [`${c}_2_001`]: [130, 'Còn'] });
  const cut = rows.find((t) => t.stage === 'Cắt');
  const usage = (await db.query(`SELECT roll_code, qty_used::float8 AS q FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2 ORDER BY roll_code`,
    [po.id, cut.task_code])).rows;
  assert.deepEqual(usage, [{ roll_code: `${c}_1_001`, q: 100 }, { roll_code: `${c}_1_002`, q: 30 }]);
});

test('T8/Q2: "đã hết cuộn" → mọi cuộn còn lại của lô về 0 (Hết)', async () => {
  const { po } = await blowAndCut([100, 80], 130, { roll_finish_lots: [] });
  // lô của chính lệnh khác: tạo lệnh mới đánh dấu hết cuộn
  const po2 = await mkOrder(w);
  const rows = await save(po2, [line('Thổi', 60), line('Cắt', 40)]);
  const r = await complete(po2, rows.map((t) => ({ task_code: t.task_code, ...(t.stage === 'Cắt' ? { roll_finish_lots: [po2.order_code] } : {}) })));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await rollMap(btpLot(po2)), { [`${po2.order_code}_1_001`]: [0, 'Hết'] });
  assert.equal(await lotQty(btpLot(po2)), 0);
  assert.equal(await lotQty(btpLot(po)), 50); // lô khác không bị đụng
});

test('T8/TC6: lô cũ không cuộn → Cắt trừ lô như cũ, không tạo cuộn ảo ở BTP', async () => {
  // Lô của lệnh khác (dữ liệu cũ, không cuộn) — dùng thông số riêng để Cắt chỉ thấy lô này
  const old = await mkOrder(w);
  const specs = { 'Màu sắc': `${w.specs['Màu sắc']}OLD` }, specKey = `||||${w.specs['Màu sắc']}OLD`;
  await db.query(`UPDATE production_orders SET specs = $2::jsonb, spec_key = $3 WHERE id = $1`, [old.id, JSON.stringify(specs), specKey]);
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await applyStock(c, { product_id: w.roll, location_id: w.btpLoc, delta: 200, unit: 'kg', specs, lot_code: 'CU-' + old.order_code, trx_type: 'Nhập' });
    await c.query('COMMIT');
  } finally { c.release(); }
  const rows = await save(old, [line('Cắt', 120)]);
  const r = await complete(old, [{ task_code: rows[0].task_code }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const legacy = { product_id: w.roll, location_id: w.btpLoc, spec_key: specKey, lot_code: 'CU-' + old.order_code };
  assert.equal(await lotQty(legacy), 80);
  assert.deepEqual(await rollMap(legacy), {});
  const usage = (await db.query(`SELECT roll_code, qty_used::float8 AS q FROM production_roll_usage WHERE production_order_id = $1`, [old.id])).rows;
  assert.deepEqual(usage, [{ roll_code: null, q: 120 }]);
});

test('T10/TC11: không phải Admin gọi Hủy hoàn thành → 403', async () => {
  const { rows } = await blowAndCut([100], 60);
  const r = await api(srv.base, editor.token, 'POST', `/api/production/tasks/${rows[1].id}/reopen`);
  assert.equal(r.status, 403);
});

test('T10/TC9: Admin Hủy hoàn thành Cắt → hoàn đúng cuộn; cuộn TP _2_xxx bị bỏ', async () => {
  const { po, rows } = await blowAndCut([100, 80], 130);
  const cut = rows.find((t) => t.stage === 'Cắt');
  const r = await api(srv.base, admin.token, 'POST', `/api/production/tasks/${cut.id}/reopen`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = po.order_code;
  assert.deepEqual(await rollMap(btpLot(po)), { [`${c}_1_001`]: [100, 'Còn'], [`${c}_1_002`]: [80, 'Còn'] });
  assert.equal(await lotQty(btpLot(po)), 180);
  assert.deepEqual(await rollMap(tpLot(po)), {});
  assert.equal(await lotQty(tpLot(po)), 0);
  // Hoàn thành lại → tạo lại cuộn TP cùng mã
  assert.equal((await complete(po, [{ task_code: cut.task_code }])).status, 200);
  assert.deepEqual(await rollMap(tpLot(po)), { [`${c}_2_001`]: [130, 'Còn'] });
});

test('T10/TC10: Hủy hoàn thành Thổi khi cuộn đã bị cắt → chặn', async () => {
  const { rows } = await blowAndCut([100, 80], 130);
  const r = await api(srv.base, admin.token, 'POST', `/api/production/tasks/${rows[0].id}/reopen`);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Hủy hoàn thành" dòng Cắt trước/);
});

test('T10/TC10: cuộn đã cắt một phần (lô vẫn đủ số) → vẫn chặn', async () => {
  const { rows } = await blowAndCut([100, 80], 20); // 001 còn 80, lô 160 ≥ 80 của dòng 002
  const r = await api(srv.base, admin.token, 'POST', `/api/production/tasks/${rows[0].id}/reopen`);
  assert.equal(r.status, 400);
});

test('T10/Q5: Hủy hoàn thành Thổi cuộn còn nguyên → bỏ cuộn, mã giữ trên dòng; hoàn thành lại tạo lại cuộn cùng mã', async () => {
  const { po, rows } = await blowAndCut([100, 80], 50); // cắt 50 từ 001 → 002 còn nguyên
  const t2 = rows[1];
  const r = await api(srv.base, admin.token, 'POST', `/api/production/tasks/${t2.id}/reopen`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const c = po.order_code;
  assert.deepEqual(await rollMap(btpLot(po)), { [`${c}_1_001`]: [50, 'Đang cắt dở'] });
  assert.equal(await lotQty(btpLot(po)), 50);
  assert.equal((await getTasks(po))[1].roll_code, `${c}_1_002`);
  assert.equal((await complete(po, [{ task_code: t2.task_code }])).status, 200);
  assert.deepEqual(await rollMap(btpLot(po)), { [`${c}_1_001`]: [50, 'Đang cắt dở'], [`${c}_1_002`]: [80, 'Còn'] });
});

// ── Lô tồn âm từ dữ liệu cũ PRD (review 2026-11-16, mục CAO) ─────────────────────────────────────────────
// DB test có CHECK (quantity >= 0) nên phải tạm DROP để dựng lô âm. Không dùng BEGIN…ROLLBACK được vì luồng đi
// qua API (server tự mở transaction riêng) → tạm gỡ CHECK, dựng dòng âm, chạy, rồi dọn dòng âm của SP test và
// gắn lại CHECK trong finally (test chạy --test-concurrency=1 nên không file nào khác thấy lúc CHECK bị gỡ).
const NONNEG = 'inventory_stock_quantity_nonneg';
async function withNegativeLot(lots, fn) {
  const had = (await db.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [NONNEG])).rowCount > 0;
  await db.query(`ALTER TABLE inventory_stock DROP CONSTRAINT IF EXISTS ${NONNEG}`);
  try {
    for (const { lot, qty } of lots) {
      await db.query(`INSERT INTO inventory_stock (product_id, location_id, specs, spec_key, lot_code, quantity, unit)
                      VALUES ($1, $2, $3::jsonb, $4, $5, $6, 'kg')`,
        [lot.product_id, lot.location_id, JSON.stringify(w.specs), lot.spec_key, lot.lot_code, qty]);
    }
    await fn();
  } finally {
    await db.query(`UPDATE inventory_stock SET quantity = 0 WHERE quantity < 0 AND product_id = ANY($1::uuid[])`, [[w.roll, w.bag]]);
    if (had) await db.query(`ALTER TABLE inventory_stock ADD CONSTRAINT ${NONNEG} CHECK (quantity >= 0)`);
  }
}
const rollSum = async (lot) => Object.values(await rollMap(lot)).reduce((s, [q]) => s + q, 0);

test('Lô âm cũ: lô BTP −50, Thổi 100 → cuộn ≤ lô 50; Cắt 50 → usage 50; Hủy Cắt → BTP về 50 (không tồn ảo 100)', async () => {
  const po = await mkOrder(w);
  await withNegativeLot([{ lot: btpLot(po), qty: -50 }], async () => {
    const rows = await save(po, [line('Thổi', 100), line('Cắt', 50)]);
    const [blow, cut] = rows;
    assert.equal((await complete(po, [{ task_code: blow.task_code }])).status, 200);
    assert.equal(await lotQty(btpLot(po)), 50);
    const rollsAfterBlow = await rollSum(btpLot(po)); // kiểm ở cuối để thấy hệ quả nghiệp vụ (usage, tồn ảo) trước

    const r = await complete(po, [{ task_code: cut.task_code }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await lotQty(btpLot(po)), 0);
    const used = (await db.query(`SELECT COALESCE(SUM(qty_used + qty_written_off), 0)::float8 AS q FROM production_roll_usage
                                   WHERE production_order_id = $1 AND task_code = $2`, [po.id, cut.task_code])).rows[0].q;
    assert.equal(used, 50, 'usage không được vượt số thật bị trừ');

    const re = await api(srv.base, admin.token, 'POST', `/api/production/tasks/${cut.id}/reopen`);
    assert.equal(re.status, 200, JSON.stringify(re.body));
    assert.equal(await lotQty(btpLot(po)), 50);
    assert.ok(await rollSum(btpLot(po)) <= 50);
    assert.ok(rollsAfterBlow <= 50, `sau Thổi: tổng cuộn ${rollsAfterBlow} > lô 50`);
  });
});

test('Lô âm cũ: lô BTP −50, Thổi 100 rồi chuyển kho 50 → kho đích cuộn ≤ lô 50', async () => {
  const po = await mkOrder(w);
  await withNegativeLot([{ lot: btpLot(po), qty: -50 }], async () => {
    const rows = await save(po, [line('Thổi', 100), line('Cắt', 50, { actual_qty: null })]);
    assert.equal((await complete(po, [{ task_code: rows[0].task_code }])).status, 200);
    const r = await api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
      product_id: w.roll, from_location_id: w.btpLoc, to_location_id: w.btpLoc2,
      quantity: 50, unit: 'KG', lot_code: po.order_code, spec_key: w.specKey });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const dst = { ...btpLot(po), location_id: w.btpLoc2 };
    assert.equal(await lotQty(dst), 50);
    assert.ok(await rollSum(dst) <= 50, `kho đích: tổng cuộn ${await rollSum(dst)} > lô 50`);
    assert.ok(await rollSum(btpLot(po)) <= 0);
  });
});

test('Lô âm cũ ở kho đích: đích −50, chuyển cuộn 100 sang → đích lô 50, cuộn ≤ 50', async () => {
  const po = await mkOrder(w);
  const dst = { ...btpLot(po), location_id: w.btpLoc2 };
  await withNegativeLot([{ lot: dst, qty: -50 }], async () => {
    const rows = await save(po, [line('Thổi', 100), line('Cắt', 50, { actual_qty: null })]);
    assert.equal((await complete(po, [{ task_code: rows[0].task_code }])).status, 200);
    const r = await api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
      product_id: w.roll, from_location_id: w.btpLoc, to_location_id: w.btpLoc2,
      quantity: 100, unit: 'KG', lot_code: po.order_code, spec_key: w.specKey });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await lotQty(dst), 50);
    assert.ok(await rollSum(dst) <= 50, `kho đích: tổng cuộn ${await rollSum(dst)} > lô 50`);
  });
});

// ── Cổng B 2026-11-17 (câu 1, QA NN-3 / NN-4): Hủy hoàn thành chỉ khi cuộn còn NGUYÊN ở đúng vị trí đã nhập ─────────
const reopen = (t) => api(srv.base, admin.token, 'POST', `/api/production/tasks/${t.id}/reopen`);
const transfer = (po, qty, from = w.btpLoc, to = w.btpLoc2) => api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
  product_id: w.roll, from_location_id: from, to_location_id: to, quantity: qty, unit: 'KG', lot_code: po.order_code, spec_key: w.specKey });

test('NN-3: Hủy hoàn thành Thổi khi cuộn đã chuyển kho một phần → chặn, kho không đổi', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 100), line('Thổi', 80), line('Cắt', 50, { actual_qty: null })]);
  assert.equal((await complete(po, rows.filter((t) => t.stage === 'Thổi').map((t) => ({ task_code: t.task_code })))).status, 200);
  assert.equal((await transfer(po, 30)).status, 201); // 30 kg của _1_001 sang kho 2
  const r = await reopen(rows[0]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /không còn nguyên/);
  const c = po.order_code, dst = { ...btpLot(po), location_id: w.btpLoc2 };
  assert.equal(await lotQty(btpLot(po)), 150);
  assert.deepEqual(await rollMap(btpLot(po)), { [`${c}_1_001`]: [70, 'Còn'], [`${c}_1_002`]: [80, 'Còn'] });
  assert.deepEqual(await rollMap(dst), { [`${c}_1_001`]: [30, 'Còn'] });
});

test('NN-3: cuộn Thổi đã chuyển kho HẾT (lô vẫn đủ số nhờ cuộn khác) → chặn', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 100), line('Thổi', 150), line('Cắt', 50, { actual_qty: null })]);
  assert.equal((await complete(po, rows.filter((t) => t.stage === 'Thổi').map((t) => ({ task_code: t.task_code })))).status, 200);
  assert.equal((await transfer(po, 100)).status, 201); // _1_001 rời hẳn kho 1; lô kho 1 còn 150 ≥ 100
  const r = await reopen(rows[0]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await lotQty(btpLot(po)), 150);
  assert.deepEqual(await rollMap(btpLot(po)), { [`${po.order_code}_1_002`]: [150, 'Còn'] });
});

test('NN-4: Hủy hoàn thành Cắt A khi cuộn TP của A đã xuất một phần → chặn; Cắt B còn nguyên → hủy được, không đụng cuộn A', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 200), line('Cắt', 100), line('Cắt', 80)]);
  assert.equal((await complete(po, rows.map((t) => ({ task_code: t.task_code })))).status, 200);
  const c = po.order_code;
  assert.deepEqual(await rollMap(tpLot(po)), { [`${c}_2_001`]: [100, 'Còn'], [`${c}_2_002`]: [80, 'Còn'] });
  const out = await api(srv.base, admin.token, 'POST', '/api/inventory/adjust', { trx_type: 'Xuất', location_id: w.tpLoc,
    lines: [{ product_id: w.bag, spec_key: w.specKey, lot_code: c, quantity: 30, unit: 'KG' }] });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  const [cutA, cutB] = (await getTasks(po)).filter((t) => t.stage === 'Cắt');
  const r = await reopen(cutA);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /không còn nguyên/);
  assert.equal(await lotQty(tpLot(po)), 150);
  assert.deepEqual(await rollMap(tpLot(po)), { [`${c}_2_001`]: [70, 'Đang cắt dở'], [`${c}_2_002`]: [80, 'Còn'] });
  const rb = await reopen(cutB);
  assert.equal(rb.status, 200, JSON.stringify(rb.body));
  assert.equal(await lotQty(tpLot(po)), 70);
  assert.deepEqual(await rollMap(tpLot(po)), { [`${c}_2_001`]: [70, 'Đang cắt dở'] });
});

test('NN-4: cuộn TP đã chuyển kho một phần → Hủy hoàn thành Cắt bị chặn', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 200), line('Cắt', 100), line('Cắt', 80)]);
  assert.equal((await complete(po, rows.map((t) => ({ task_code: t.task_code })))).status, 200);
  const tp2 = await require('./helpers/rolls').mkWarehouse('TP');
  const tr = await api(srv.base, admin.token, 'POST', '/api/inventory/transfer', {
    product_id: w.bag, from_location_id: w.tpLoc, to_location_id: tp2, quantity: 30, unit: 'KG', lot_code: po.order_code, spec_key: w.specKey });
  assert.equal(tr.status, 201, JSON.stringify(tr.body));
  const cutA = (await getTasks(po)).find((t) => t.stage === 'Cắt');
  const r = await reopen(cutA);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await lotQty(tpLot(po)), 150);
});

// ── Cổng B câu 2: dòng cũ (trước cập nhật, roll_code NULL) — lưu lại không cấp mã; khi hoàn thành thì cấp mã
//    rồi tạo cuộn (d0cb2dd: postTaskStock cấp mã cho dòng cũ để cuộn luôn có mã) ──
test('Câu 2: dòng cũ roll_code NULL → lưu lại không cấp mã; hoàn thành thì cấp mã và tạo đúng 1 cuộn', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Thổi', 100), line('Cắt', 50, { actual_qty: null })]);
  await db.query(`UPDATE production_tasks SET roll_code = NULL WHERE production_order_id = $1`, [po.id]); // giả lập dòng trước deploy
  const again = await save(po, asMobile(rows));
  assert.deepEqual(again.map((t) => t.roll_code), [null, null]);
  assert.equal((await complete(po, [{ task_code: again[0].task_code }])).status, 200);
  assert.equal(await lotQty(btpLot(po)), 100);
  const code = (await db.query(`SELECT roll_code FROM production_tasks WHERE task_code = $1`, [again[0].task_code])).rows[0].roll_code;
  assert.ok(code, 'hoàn thành phải cấp mã cuộn cho dòng cũ');
  assert.deepEqual(await rollMap(btpLot(po)), { [code]: [100, 'Còn'] });
});

// ── Cổng B câu 4 (QA NN-2): công đoạn ngoài Thổi / Cắt khi lưu phân công → 400 (trước đây 500) ──
test('NN-2: công đoạn lạ khi lưu phân công → 400', async () => {
  const po = await mkOrder(w);
  const r = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks: [line('Thổi', 100), line('Gấp túi', 100)] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /Gấp túi/);
});
