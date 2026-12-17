// P2-09 — module Tái chế thành extension `plastic-recycling`, BẬT/TẮT BẰNG CẤU HÌNH.
// Plan: docs/ai/plans/2026-12-08-p2-09-plastic-recycling-extension.md
// Nghiệm thu lộ trình: tắt thì route trả 404, menu ẩn. Mặc định BẬT → chưa ai chỉnh thì như cũ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_ext_recycling';   // DB riêng: test bật/tắt cấu hình
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin;
before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); });
after(async () => {
  await db.query(`DELETE FROM app_settings WHERE key = 'ext_plastic_recycling'`);   // trả về mặc định
  await srv?.close(); await db.pool.end();
});

const datCauHinh = (v) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('ext_plastic_recycling', to_jsonb($1::int))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [v]);
const goi = (method, p, body) => api(srv.base, admin.token, method, p, body);

test('Khóa cấu hình đã khai báo, MẶC ĐỊNH = 1 (bật) → chưa ai chỉnh thì hành vi như cũ', () => {
  const { DEFS } = require('../src/core/lib/settings');
  assert.ok(DEFS.ext_plastic_recycling, 'thiếu khóa ext_plastic_recycling trong DEFS');
  assert.equal(DEFS.ext_plastic_recycling.def, 1, 'mặc định phải BẬT');
  assert.equal(DEFS.ext_plastic_recycling.type, 'int');
});

test('Mặc định (chưa có dòng cấu hình) → API tái chế chạy bình thường', async () => {
  await db.query(`DELETE FROM app_settings WHERE key = 'ext_plastic_recycling'`);
  const r = await goi('GET', '/api/recycling');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
});

test('TẮT (0) → mọi API tái chế trả 404; BẬT lại (1) → chạy ngay, không cần khởi động lại', async () => {
  try {
    await datCauHinh(0);
    for (const [m, p] of [['GET', '/api/recycling'], ['POST', '/api/recycling'],
      ['GET', '/api/recycling/00000000-0000-4000-8000-000000000000']]) {
      const r = await goi(m, p, m === 'POST' ? {} : undefined);
      assert.equal(r.status, 404, `${m} ${p} khi TẮT phải 404, đang là ${r.status}`);
    }
    await datCauHinh(1);
    assert.equal((await goi('GET', '/api/recycling')).status, 200, 'bật lại phải chạy ngay');
  } finally {
    await db.query(`DELETE FROM app_settings WHERE key = 'ext_plastic_recycling'`);
  }
});

test('TẮT tái chế không ảnh hưởng route khác', async () => {
  try {
    await datCauHinh(0);
    assert.equal((await goi('GET', '/api/production-orders')).status, 200, 'route lõi bị ảnh hưởng');
    assert.equal((await goi('GET', '/api/lookups')).status, 200, 'lookups bị ảnh hưởng');
  } finally {
    await db.query(`DELETE FROM app_settings WHERE key = 'ext_plastic_recycling'`);
  }
});

test('TẮT vẫn phải đăng nhập: chưa có token → 401 (cổng không mở lỗ bỏ qua xác thực)', async () => {
  const r = await api(srv.base, null, 'GET', '/api/recycling');
  assert.equal(r.status, 401);
});

test('film-bag KHÔNG có công tắc (tắt nó thì Thổi/Cắt không ghi kho — D20)', () => {
  const { EXTENSIONS } = require('../src/extensions/registry');
  const fb = EXTENSIONS.find((e) => e.name === 'film-bag');
  assert.ok(fb, 'thiếu film-bag');
  assert.equal(fb.settingKey, undefined, 'film-bag không được có khóa bật/tắt khi chưa hỏi chủ dự án');
  const pr = EXTENSIONS.find((e) => e.name === 'plastic-recycling');
  assert.equal(pr?.settingKey, 'ext_plastic_recycling');
});

test('Code tái chế đã rời lõi: không còn modules/recycling, có extensions/plastic-recycling', () => {
  const src = path.join(__dirname, '../src');
  assert.ok(!fs.existsSync(path.join(src, 'modules/recycling')), 'còn modules/recycling trong lõi');
  assert.ok(fs.existsSync(path.join(src, 'extensions/plastic-recycling/recyclingController.js')));
});

test('Web: MesApp không import thẳng màn của extension (đi qua src/extensions/registry)', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../MesApp.jsx'), 'utf8');
  assert.doesNotMatch(app, /import\s+RecyclingModule/, 'MesApp còn import thẳng RecyclingModule');
  assert.match(app, /src\/extensions\/registry/, 'MesApp phải lấy menu/route extension từ registry');
  assert.ok(!fs.existsSync(path.join(__dirname, '../../src/modules/production/RecyclingModule.jsx')), 'màn tái chế còn nằm trong lõi web');
});
