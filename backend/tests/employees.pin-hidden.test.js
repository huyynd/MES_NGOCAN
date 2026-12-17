// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeEmployee, api } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, empId;
before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  empId = await makeEmployee();
  await db.query(`UPDATE employees SET pin_hash = 'salt:hash' WHERE id = $1`, [empId]);
});
after(async () => { await srv.close(); await db.pool.end(); });

test('GET /employees và /employees/:id không trả pin_hash', async () => {
  const list = await api(srv.base, admin.token, 'GET', '/api/employees?pageSize=100');
  assert.equal(list.status, 200);
  for (const e of list.body.data) assert.ok(!('pin_hash' in e), 'danh sách lộ pin_hash');
  const one = await api(srv.base, admin.token, 'GET', `/api/employees/${empId}`);
  assert.equal(one.status, 200);
  assert.ok(!('pin_hash' in one.body), 'chi tiết lộ pin_hash');
});

test('PUT /employees/:id không trả pin_hash và không ghi được pin_hash', async () => {
  const r = await api(srv.base, admin.token, 'PUT', `/api/employees/${empId}`, { name: 'Đổi tên', pin_hash: 'hack' });
  assert.equal(r.status, 200);
  assert.ok(!('pin_hash' in r.body));
  const { rows: [e] } = await db.query('SELECT pin_hash FROM employees WHERE id = $1', [empId]);
  assert.equal(e.pin_hash, 'salt:hash');
});
