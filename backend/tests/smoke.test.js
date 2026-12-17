// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const db = require('../src/core/db');

let srv;
before(async () => { await prepareTestDb(); srv = await startServer(); });
after(async () => { await srv.close(); await db.pool?.end?.(); });

test('health trả ok', async () => {
  const res = await fetch(`${srv.base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('API cần đăng nhập trả 401 khi thiếu token', async () => {
  const res = await fetch(`${srv.base}/api/shifts`);
  assert.equal(res.status, 401);
});
