// Cân cuộn Thổi — T4: bộ đọc chuỗi cân (cấu hình theo trạm, không sửa code khi đổi loại cân). Không cần DB.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseFrame } = require('../src/modules/production/scaleParser');

const ok = (raw, cfg, kg, stable = null) => {
  const r = parseFrame(raw, cfg);
  assert.equal(r.ok, true, `${JSON.stringify(raw)} → ${JSON.stringify(r)}`);
  assert.equal(r.weight_kg, kg);
  if (stable !== null) assert.equal(r.stable, stable);
};
const bad = (raw, cfg) => assert.equal(parseFrame(raw, cfg).ok, false, JSON.stringify(raw));

test('T4: STANDARD — chuỗi có cờ ST/US và đơn vị', () => {
  ok('ST,GS,+0034.50kg\r\n', {}, 34.5, true);
  ok('US,GS,+0034.55kg\r\n', {}, 34.55, false);
  ok('ST,NT,-0000.20kg', {}, -0.2, true);
});

test('T4: STANDARD — chuỗi chỉ có số (wn0025.4kg, "=  34.50", ký tự điều khiển)', () => {
  ok('wn0025.4kg', {}, 25.4);
  ok('=  34.50', {}, 34.5);
  ok('\x02  34.5 kg\x03', {}, 34.5);
});

test('T4: đơn vị g → đổi ra kg', () => {
  ok('ST,GS,+34500g', {}, 34.5);
  ok('+34500', { unit: 'g' }, 34.5);
});

test('T4: số không có dấu chấm + decimals cấu hình', () => {
  ok('+003450', { decimals: 2 }, 34.5);
  ok('+0345', { decimals: 1 }, 34.5);
});

test('T4: REVERSED — đầu cân gửi ngược ký tự (=05.4300 → 0034.50)', () => {
  ok('=05.4300', { mode: 'REVERSED' }, 34.5);
  ok('=4.52000\r\n', { mode: 'REVERSED' }, 25.4);
});

test('T4: CUSTOM_REGEX — nhóm bắt số theo cấu hình', () => {
  ok('W:12.34;X', { mode: 'CUSTOM_REGEX', regex: 'W:([-+]?\\d+(?:\\.\\d+)?)' }, 12.34);
  bad('khác', { mode: 'CUSTOM_REGEX', regex: 'W:(\\d+)' });
});

test('T4: nhiều dòng trong một gói → lấy dòng hợp lệ cuối cùng', () => {
  ok('ST,GS,+0010.00kg\r\nST,GS,+0034.50kg\r\n', {}, 34.5);
});

test('T4: chuỗi hỏng / rỗng / số vô lý → không đoán', () => {
  bad('', {}); bad('\r\n', {}); bad('ERR', {}); bad('OL', {});
  bad('ST,GS,+9999999kg', {});
  bad(null, {});
  bad('W:1', { mode: 'CUSTOM_REGEX', regex: '(' }); // regex cấu hình sai → lỗi đọc, không ném lỗi
});
