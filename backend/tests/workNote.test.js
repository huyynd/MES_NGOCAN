// Ghi chú cho người thực thi: giữ lưu ý kỹ thuật, bỏ mọi câu nói về giá / tiền
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workNote } = require('../src/modules/production/workNote');

test('Bỏ câu nói về giá, giữ phần kỹ thuật', () => {
  for (const [input, want] of [
    ['pha 3 sủi-7 keo, 30kg/c TTV mượn lõi\ngiá có vat', 'pha 3 sủi-7 keo, 30kg/c TTV mượn lõi'],
    ['pha 6 sủi-4 keo, cho thêm tẩy trắng.\ngiá có vat', 'pha 6 sủi-4 keo, cho thêm tẩy trắng.'],
    ['không lấy dư. giá có vat', 'không lấy dư.'],
    ['giá chưa vat. xuất pp', 'xuất pp'],
    ['8c/kg\ngiá chưa vat', '8c/kg'],
    ['đục 2 lỗ, đơn giá 25.000đ/kg, bo góc', 'đục 2 lỗ, bo góc'],
    ['GIÁ CÓ  VAT', null], ['giá chưa ', null], ['Giá 32,5', null], ['32.500 đ/kg', null], ['bán 45k', null],
    ['thu tiền khi giao', null], ['khách còn công nợ', null], ['gia chua VAT', null],
    ['gia\u0301 25000', null], // chữ có dấu gõ kiểu tách rời
  ]) assert.equal(workNote(input), want, JSON.stringify(input));
});

test('Không bỏ nhầm lưu ý kỹ thuật', () => {
  for (const s of ['PHA CHẾ 100%, KHÔNG THÊM PHỤ GIa, 1 cuộn 48-50kg', '3.5-4z đục 2 lỗ thông hơi góc bao', 'pha 8 sủi -2keo Tồn kho 15kg',
    '100xh mỗi bên 10cm', 'gia công ngoài', 'phụ gia 5%', 'pha 5 sủi-5 keo, 12c/kg', 'túi cắt xì 4 điểm, mỗi điểm 5cm', '700 cái']) assert.equal(workNote(s), s);
  for (const s of [null, undefined, '', '  \n ']) assert.equal(workNote(s), null);
});
