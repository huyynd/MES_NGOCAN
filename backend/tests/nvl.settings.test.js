// T2: setting nvl_shortfall_percent (Sản xuất, 0–50, mặc định 2).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFS, getAppSettings, validateSetting } = require('../src/core/lib/settings');

test('Khai báo nvl_shortfall_percent nhóm Sản xuất, 0–50, mặc định 2', () => {
  const d = DEFS.nvl_shortfall_percent;
  assert.ok(d, 'chưa khai báo');
  assert.equal(d.group, 'Sản xuất');
  assert.equal(d.min, 0);
  assert.equal(d.max, 50);
  assert.equal(d.def, 2);
});

test('Chưa lưu trong DB → đọc ra 2', async () => {
  const fake = { query: async () => ({ rows: [] }) };
  assert.equal((await getAppSettings(fake)).nvl_shortfall_percent, 2);
});

test('60 bị từ chối, 2.5 hợp lệ, chữ bị từ chối', () => {
  assert.ok(validateSetting('nvl_shortfall_percent', 60).error);
  assert.ok(validateSetting('nvl_shortfall_percent', -1).error);
  assert.ok(validateSetting('nvl_shortfall_percent', 'abc').error);
  assert.deepEqual(validateSetting('nvl_shortfall_percent', 2.5), { value: 2.5 });
});
