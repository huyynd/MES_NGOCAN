// P2-06: một nguồn định nghĩa thông số. Backend giữ SPEC_DEFS; web đọc qua GET /api/specs/definitions.
// Khóa tồn kho (spec_key) KHÔNG được đổi — các chuỗi dưới đây là khóa đang nằm trong CSDL thật.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const specs = require('../src/core/lib/specs');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');

const MAU = { 'Số lớp': '2 lớp', 'Chiều ngang (Rộng)': '50 Cm', 'Chiều dài': '80 Cm', 'Độ dày': '3 dem', 'Màu sắc': 'Trắng' };

test('Khóa tồn kho giữ nguyên: thứ tự Số lớp|Dài|Rộng|Dày|Màu', () => {
  assert.deepEqual(specs.SPEC_NAMES, ['Số lớp', 'Chiều dài', 'Chiều ngang (Rộng)', 'Độ dày', 'Màu sắc']);
  assert.equal(specs.buildSpecKey(MAU), '2 lớp|80 Cm|50 Cm|3 dem|Trắng');
  assert.equal(specs.buildSpecKey({}), '||||');
});

test('SPEC_DEFS theo thứ tự hiển thị, mỗi thông số có kiểu ô nhập và vị trí khóa', () => {
  assert.deepEqual(specs.SPEC_DEFS.map((d) => d.name), ['Số lớp', 'Chiều ngang (Rộng)', 'Chiều dài', 'Độ dày', 'Màu sắc']);
  for (const d of specs.SPEC_DEFS) {
    assert.ok(['text', 'select', 'num', 'numunit'].includes(d.kind), d.name);
    assert.equal(specs.SPEC_NAMES[d.keyIndex], d.name, `keyIndex sai cho ${d.name}`);
  }
  assert.deepEqual(specs.specValuesLabel(MAU), ['2 lớp', '50 Cm', '80 Cm', '3 dem', 'Trắng']);
});

let srv, user;
before(async () => { await prepareTestDb(); srv = await startServer(); user = await makeUser({ permissions: {} }); });
after(async () => { await srv.close(); await db.pool.end(); });

test('GET /api/specs/definitions: chưa đăng nhập → 401', async () => {
  const r = await fetch(`${srv.base}/api/specs/definitions`);
  assert.equal(r.status, 401);
});

test('GET /api/specs/definitions: đã đăng nhập (không cần quyền riêng) → đúng định nghĩa và thứ tự khóa', async () => {
  const r = await api(srv.base, user.token, 'GET', '/api/specs/definitions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.defs, specs.SPEC_DEFS);
  assert.deepEqual(r.body.keyOrder, specs.SPEC_NAMES);
});
