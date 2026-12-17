// Vòng sửa lỗi THẤP (review 2026-11-25-nvl-xuat-ngay-lsx): material_id phải là NVL, CHECK requested_initial >= 0,
// không trả err.detail, id không phải UUID → 404, mọi chỗ tạo lệnh mới phải đặt nvl_strict.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, loc, inv;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', delete: 'ALLOW', create: 'ALLOW' } } });
  inv = await makeUser({ permissions: { inv_outbound: { view: 'ALLOW', create: 'ALLOW', confirm: 'ALLOW' }, inv_adjust: { view: 'ALLOW', create: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, p, body) => api(srv.base, editor.token, method, p, body);
const mkBtp = async () => (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
  VALUES ($1, 'BTP test', 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`, [`NB${uid()}`])).rows[0].id;

// ---------- Mục 2: material_id phải là NVL ----------
test('L2: lưu / yêu cầu NVL với sản phẩm không phải NVL → 400, không ghi', async () => {
  const btp = await mkBtp();
  const po = await mkNvlOrder();
  for (const p of ['planned-materials', 'request-materials']) {
    const r = await call('POST', `/api/production-orders/${po.id}/${p}`, { lines: [{ material_id: btp, qty: 10, unit: 'KG' }] });
    assert.equal(r.status, 400, `${p}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /không phải nguyên vật liệu/i);
  }
  const n = (await db.query(`SELECT COUNT(*)::int AS n FROM production_order_materials WHERE production_order_id = $1`, [po.id])).rows[0].n;
  assert.equal(n, 0);
});

test('L2: material_id không phải UUID / không tồn tại → 400', async () => {
  const po = await mkNvlOrder();
  for (const id of ['abc', crypto.randomUUID()]) {
    const r = await call('POST', `/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: id, qty: 10, unit: 'KG' }] });
    assert.equal(r.status, 400, `${id}: ${r.status} ${JSON.stringify(r.body)}`);
  }
});

test('L2: NVL thật vẫn lưu được', async () => {
  const m = await mkMaterial(loc, 0);
  const po = await mkNvlOrder();
  const r = await call('POST', `/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: m, qty: 10, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

// ---------- Mục 3: CHECK requested_initial >= 0 ----------
test('L3: CSDL chặn requested_initial âm (thử trong transaction, ROLLBACK)', async () => {
  const m = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 5 }] });
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await assert.rejects(
      c.query(`UPDATE production_order_materials SET requested_initial = -1 WHERE production_order_id = $1`, [po.id]),
      (e) => e.code === '23514');
  } finally { await c.query('ROLLBACK'); c.release(); }
});

// ---------- Mục 4: không trả err.detail; id không phải UUID ----------
test('L4: PUT lệnh với customer_id không tồn tại → 500 câu chung, không lộ chi tiết CSDL', async () => {
  const po = await mkNvlOrder();
  const r = await call('PUT', `/api/production-orders/${po.id}`, { customer_id: crypto.randomUUID() });
  assert.ok(r.status >= 400, JSON.stringify(r.body));
  assert.doesNotMatch(JSON.stringify(r.body), /Key \(|is not present|violates|constraint/i);
});

test('L4: id không phải UUID → 404 (không 500) ở các route production / inventory', async () => {
  const cases = [
    ['PUT', '/api/production-orders/abc', {}],
    ['PUT', '/api/production-orders/abc/schedule', {}],
    ['PUT', '/api/production-orders/abc/reschedule', {}],
    ['GET', '/api/production-orders/abc/tasks'],
    ['GET', '/api/production-orders/abc/roll-availability'],
    ['POST', '/api/production-orders/abc/complete-tasks', {}],
    ['GET', '/api/production-orders/abc/materials'],
    ['POST', '/api/production-orders/abc/materials', { lines: [] }],
    ['GET', '/api/production-orders/abc/planned-materials'],
    ['POST', '/api/production-orders/abc/planned-materials', { lines: [] }],
    ['POST', '/api/production-orders/abc/finish', {}],
    ['DELETE', '/api/production-orders/abc'],
    ['PUT', '/api/production/tasks/abc', {}],
  ];
  for (const [method, p, body] of cases) {
    const r = await call(method, p, body);
    assert.equal(r.status, 404, `${method} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  for (const [method, p, body] of [
    ['GET', '/api/outbound-slips/abc'], ['POST', '/api/outbound-slips/abc/confirm', {}],
    ['POST', '/api/outbound-slips/abc/cancel', {}], ['DELETE', '/api/inventory/stock/abc'],
  ]) {
    const r = await api(srv.base, inv.token, method, p, body);
    assert.equal(r.status, 404, `${method} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  }
});

test('L4: không còn trả err.detail ra client trong module production / inventory', () => {
  const dirs = ['production', 'inventory'].map((d) => path.join(__dirname, '../src/modules', d));
  const bad = [];
  for (const d of dirs) for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.js'))) {
    fs.readFileSync(path.join(d, f), 'utf8').split('\n').forEach((line, i) => {
      if (/json\(\{\s*message:\s*err\.detail/.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});

// ---------- Mục 5: mọi chỗ tạo lệnh mới phải ghi rõ nvl_strict ----------
test('L5: mọi câu INSERT INTO production_orders trong src đều ghi cột nvl_strict', () => {
  const root = path.join(__dirname, '../src');
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') && files.push(path.join(d, e.name))));
  walk(root);
  const missing = [];
  let found = 0;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const re = /INSERT INTO production_orders\b[^)]*\)/g;
    let m;
    while ((m = re.exec(src))) { found++; if (!/nvl_strict/.test(m[0])) missing.push(path.relative(root, f)); }
  }
  assert.ok(found >= 3, `chỉ thấy ${found} câu INSERT`);
  assert.deepEqual(missing, []);
});

// ---------- Mục 1 (chủ dự án chốt): trần NVL đầu vào ≤ nvl_max_input_percent (105) × SL lệnh, chỉ lệnh nvl_strict đơn vị KG/GRAM ----------
const { stockOf } = require('./helpers/nvl');
const save = (po, lines) => call('POST', `/api/production-orders/${po.id}/planned-materials`, { lines });
const req = (po, lines) => call('POST', `/api/production-orders/${po.id}/request-materials`, lines ? { lines } : {});
const kg = (id, qty, unit = 'KG') => ({ material_id: id, qty, unit });

test('L1: lưu danh sách tổng 1060 kg cho lệnh 1000 KG → 400 nêu tổng và tối đa; 1050 kg → 200', async () => {
  await db.query(`DELETE FROM app_settings WHERE key = 'nvl_max_input_percent'`);
  const a = await mkMaterial(loc, 0); const b = await mkMaterial(loc, 0);
  const po = await mkNvlOrder();
  const r = await save(po, [kg(a, 1000), kg(b, 60)]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /1[.,]?060/); assert.match(r.body.message, /1[.,]?050/);
  assert.equal((await save(po, [kg(a, 1000), kg(b, 50)])).status, 200);
});

test('L1: NVL đơn vị GRAM quy ÷1000; lệnh đơn vị GRAM quy ÷1000', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder();
  assert.equal((await save(po, [kg(a, 1060000, 'GRAM')])).status, 400);
  assert.equal((await save(po, [kg(a, 1040000, 'GRAM')])).status, 200);
  const pg = await mkNvlOrder();
  await db.query(`UPDATE production_orders SET quantity = 1000000, unit = 'GRAM' WHERE id = $1`, [pg.id]);
  assert.equal((await save(pg, [kg(a, 1060)])).status, 400);
  assert.equal((await save(pg, [kg(a, 1040)])).status, 200);
});

test('L1: lệnh đơn vị CÁI / lệnh cũ không bị chặn', async () => {
  const a = await mkMaterial(loc, 0);
  const pc = await mkNvlOrder();
  await db.query(`UPDATE production_orders SET unit = 'CÁI' WHERE id = $1`, [pc.id]);
  assert.equal((await save(pc, [kg(a, 5000)])).status, 200);
  const old = await mkNvlOrder({ strict: false });
  assert.equal((await save(old, [kg(a, 5000)])).status, 200);
});

test('L1: Yêu cầu NVL vượt trần → 400, không trừ tồn; bổ sung vượt trần → 400', async () => {
  const a = await mkMaterial(loc, 3000);
  const po = await mkNvlOrder();
  const r = await req(po, [kg(a, 1100)]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await stockOf(a, loc), 3000);
  assert.equal((await req(po, [kg(a, 1000)])).status, 200);
  const r2 = await req(po, [kg(a, 1080)]);
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
  assert.equal(await stockOf(a, loc), 2000);
});

test('L1: trần đọc từ setting nvl_max_input_percent (110 → 1060 được); 300 bị từ chối', async () => {
  const { validateSetting } = require('../src/core/lib/settings');
  assert.ok(validateSetting('nvl_max_input_percent', 300).error);
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_max_input_percent', to_jsonb(110))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  try {
    const a = await mkMaterial(loc, 0);
    const po = await mkNvlOrder();
    assert.equal((await save(po, [kg(a, 1060)])).status, 200);
  } finally { await db.query(`DELETE FROM app_settings WHERE key = 'nvl_max_input_percent'`); }
});

test('L2: lệnh cũ vẫn lưu được sản phẩm không phải NVL như trước', async () => {
  const btp = await mkBtp();
  const old = await mkNvlOrder({ strict: false });
  assert.equal((await save(old, [kg(btp, 10)])).status, 200);
});

// ---------- Hở 1: đổi SL / đơn vị lệnh cũng kiểm trần ----------
test('L1: PUT giảm SL lệnh nvl_strict làm NVL vượt trần → 400, SL giữ nguyên; lệnh cũ không chặn', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1000 }] });
  const r = await call('PUT', `/api/production-orders/${po.id}`, { quantity: 900 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /vượt mức tối đa/);
  assert.equal(Number((await db.query(`SELECT quantity FROM production_orders WHERE id = $1`, [po.id])).rows[0].quantity), 1000);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}`, { quantity: 960 })).status, 200);
  const r2 = await call('PUT', `/api/production-orders/${po.id}`, { unit: 'GRAM' });
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
  const old = await mkNvlOrder({ strict: false, materials: [{ id: a, qty: 1000 }] });
  assert.equal((await call('PUT', `/api/production-orders/${old.id}`, { quantity: 500 })).status, 200);
});

// ---------- Hở 2: kiểm trần TRƯỚC khi lưu lệnh (màn LSX gọi trước Lưu) ----------
test('L1: POST check-material-cap — lệnh mới (chưa có id) và lệnh đang sửa', async () => {
  const a = await mkMaterial(loc, 0);
  const chk = (body) => call('POST', '/api/production-orders/check-material-cap', body);
  let r = await chk({ quantity: 1000, unit: 'KG', lines: [kg(a, 1060)] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.message, /vượt mức tối đa/);
  r = await chk({ quantity: 1000, unit: 'KG', lines: [kg(a, 1040)] });
  assert.equal(r.body.message, null);
  r = await chk({ quantity: 1000, unit: 'CÁI', lines: [kg(a, 5000)] });
  assert.equal(r.body.message, null);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1000 }] });
  r = await chk({ id: po.id, quantity: 900, unit: 'KG', lines: [kg(a, 1000)] });
  assert.match(r.body.message, /vượt mức tối đa/);
  const old = await mkNvlOrder({ strict: false });
  r = await chk({ id: old.id, quantity: 100, unit: 'KG', lines: [kg(a, 1000)] });
  assert.equal(r.body.message, null);
  assert.equal((await chk({ quantity: 'abc', lines: [] })).status, 400);
});

// ---------- Review: không chặn oan khi SL / đơn vị không đổi ----------
test('L1: lệnh đã vượt trần từ trước — PUT gửi lại cùng SL/đơn vị (kg thường) + ghi chú → 200', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1100 }] }); // dựng sẵn vượt trần (ghi thẳng DB)
  const r = await call('PUT', `/api/production-orders/${po.id}`, { quantity: '1000', unit: 'kg', note: 'sửa ghi chú' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('L1: giảm SL 1000→800 + NVL 1050→840 cùng lần lưu (UI lưu NVL trước rồi mới đổi SL) → lưu được', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1050 }] });
  assert.equal((await save(po, [kg(a, 840)])).status, 200);
  const r = await call('PUT', `/api/production-orders/${po.id}`, { quantity: 800, unit: 'KG' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('L1: check-material-cap cần quyền production:create (lệnh mới) / production:edit (lệnh đang sửa)', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder();
  const viewer = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
  const creator = await makeUser({ permissions: { production: { view: 'ALLOW', create: 'ALLOW' } } });
  const body = { quantity: 1000, unit: 'KG', lines: [kg(a, 10)] };
  const p = '/api/production-orders/check-material-cap';
  assert.equal((await api(srv.base, viewer.token, 'POST', p, body)).status, 403);
  assert.equal((await api(srv.base, creator.token, 'POST', p, body)).status, 200);
  assert.equal((await api(srv.base, creator.token, 'POST', p, { ...body, id: po.id })).status, 403);
  assert.equal((await call('POST', p, { ...body, id: po.id })).status, 200);
});

// ---------- Chủ dự án chốt: lệnh đã vượt trần từ trước — chỉ chặn khi tổng NVL TĂNG ----------
test('L1 vượt sẵn: lưu giữ nguyên 1100 → 200; giảm chưa đủ 1080 → 200; tăng 1120 → 400', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1100 }] }); // dựng sẵn vượt trần (1100 > 1050)
  assert.equal((await save(po, [kg(a, 1100)])).status, 200);
  assert.equal((await save(po, [kg(a, 1080)])).status, 200);
  const r = await save(po, [kg(a, 1120)]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /vượt mức tối đa/);
});

test('L1 vượt sẵn: Yêu cầu NVL giữ nguyên 1100 → 200 (xuất được); xin tăng → 400', async () => {
  const a = await mkMaterial(loc, 3000);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1100 }] });
  const r = await req(po, [kg(a, 1100)]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const r2 = await req(po, [kg(a, 1130)]);
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
  assert.equal(await stockOf(a, loc), 1900);
});

test('L1 vượt sẵn: check-material-cap giữ nguyên / giảm → null; tăng → câu lỗi; đổi SL vẫn kiểm theo trần mới', async () => {
  const a = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: a, qty: 1100 }] });
  const chk = async (body) => (await call('POST', '/api/production-orders/check-material-cap', { id: po.id, unit: 'KG', ...body })).body.message;
  assert.equal(await chk({ quantity: 1000, lines: [kg(a, 1100)] }), null);
  assert.equal(await chk({ quantity: 1000, lines: [kg(a, 1080)] }), null);
  assert.match(await chk({ quantity: 1000, lines: [kg(a, 1120)] }), /vượt mức tối đa/);
  assert.match(await chk({ quantity: 900, lines: [kg(a, 1100)] }), /vượt mức tối đa/); // đổi SL: trần mới 945, không dùng baseline
});
