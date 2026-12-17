// T3: computeConsumption (QT4) + gateMessage (câu QT3) — hàm thuần, không cần DB.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeConsumption, gateMessage, isNewFlow } = require('../src/modules/production/materialGate');

test('TC6: lệnh 1.000, NVL ban đầu 1.100, đã xuất 1.100, đã SX 600 → tiêu hao 660, còn lại 440', () => {
  const r = computeConsumption({ quantity: 1000 },
    [{ product_id: 'A', requested_initial: 1100, issued: 1100, returned: 0 }], 600);
  assert.equal(r.length, 1);
  assert.equal(r[0].product_id, 'A');
  assert.ok(Math.abs(r[0].consumed - 660) < 0.001);
  assert.ok(Math.abs(r[0].remaining - 440) < 0.001);
  assert.equal(r[0].over, false);
});

test('Đã trả một phần được trừ vào còn lại', () => {
  const r = computeConsumption({ quantity: 1000 },
    [{ product_id: 'A', requested_initial: 1100, issued: 1100, returned: 100 }], 600);
  assert.ok(Math.abs(r[0].remaining - 340) < 0.001);
});

test('Tiêu hao vượt đã xuất → còn lại hiện 0 và over = true', () => {
  const r = computeConsumption({ quantity: 1000 },
    [{ product_id: 'A', requested_initial: 1100, issued: 1100, returned: 0 }], 1200);
  assert.equal(r[0].remaining, 0);
  assert.equal(r[0].over, true);
});

test('Lệch trong EPS 0.001 không tính là vượt', () => {
  const r = computeConsumption({ quantity: 3 },
    [{ product_id: 'A', requested_initial: 1, issued: 1, returned: 0 }], 3.000001);
  assert.equal(r[0].over, false);
  assert.equal(r[0].remaining, 0);
});

test('TC12: SL lệnh = 0 hoặc không có NVL → null, không chia 0', () => {
  assert.equal(computeConsumption({ quantity: 0 },
    [{ product_id: 'A', requested_initial: 10, issued: 10, returned: 0 }], 5), null);
  assert.equal(computeConsumption({ quantity: 1000 }, [], 5), null);
  assert.equal(computeConsumption({ quantity: 1000 }, null, 5), null);
});

test('gateMessage trả đúng câu QT3 kèm mã lệnh', () => {
  assert.equal(gateMessage('LSX-001'),
    "Lệnh LSX-001 chưa xuất NVL nên chưa ghi nhận sản lượng được. Vào mục 'Nguyên vật liệu cần cung cấp' → nhập NVL → bấm 'Yêu cầu NVL'. Xuất NVL xong lệnh sẽ chuyển sang 'Đang sản xuất' và bạn ghi nhận tiếp.");
});

test('isNewFlow theo cờ nvl_strict', () => {
  assert.equal(isNewFlow({ nvl_strict: true }), true);
  assert.equal(isNewFlow({ nvl_strict: false }), false);
  assert.equal(isNewFlow({}), false);
  assert.equal(isNewFlow(null), false);
});
