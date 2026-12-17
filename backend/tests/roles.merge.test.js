// Sửa lỗi có sẵn (2026-10-26): mergePermissions bỏ mất action không nằm trong danh sách cứng (publish / request / confirm)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { calculateEffectivePermissions } = require('../src/modules/auth/roleController');

before(prepareTestDb);
after(() => db.pool.end());

async function role(perms, parentId = null) {
  const s = uid();
  const { rows: [r] } = await db.query(
    'INSERT INTO roles (role_code, name, permissions, parent_id) VALUES ($1, $2, $3, $4) RETURNING id', [`RM${s}`, `Role ${s}`, perms, parentId]);
  return r.id;
}

test('mọi action trên giao diện phân quyền đều được giữ khi gộp vai trò', async () => {
  const id = await role({ plans: { view: 'ALLOW', publish: 'ALLOW', request: 'ALLOW', confirm: 'ALLOW' } });
  const p = await calculateEffectivePermissions(id);
  for (const a of ['view', 'publish', 'request', 'confirm']) assert.equal(p.plans?.[a], 'ALLOW', a);
});

test('vai trò con ghi đè cha; INHERIT giữ của cha; fields vẫn gộp như cũ', async () => {
  const parent = await role({ plans: { publish: 'ALLOW', confirm: 'ALLOW', fields: { price: 'ALLOW' } } });
  const child = await role({ plans: { publish: 'DENY', confirm: 'INHERIT', fields: { cost: 'DENY' } } }, parent);
  const p = await calculateEffectivePermissions(child);
  assert.equal(p.plans.publish, 'DENY');
  assert.equal(p.plans.confirm, 'ALLOW');
  assert.deepEqual(p.plans.fields, { price: 'ALLOW', cost: 'DENY' });
});
