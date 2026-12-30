// Ghi chú lệnh cho người thực thi (app tổ trưởng + máy chung của tổ): giữ lưu ý kỹ thuật, bỏ câu nói về giá / tiền.
// Lọc ở máy chủ để giá không ra tới máy của xưởng. Chủ dự án chốt 2026-12-30: người thực thi không được xem giá.
const PRICE = new RegExp([
  '(?<!\\p{L})(giá|vat|tiền|thanh toán|công nợ|chiết khấu|đặt cọc|vnđ|vnd)(?!\\p{L})',
  '(?<!\\p{L})(?<!phụ )gia\\s*:?\\s*\\d',              // "gia 25000" gõ thiếu dấu, trừ "phụ gia 5%"
  '\\d\\s*(đ|đồng|vnđ|vnd|k)(?!\\p{L})',               // 32.500 đ/kg, 45k — không dính "2keo", "15kg"
].join('|'), 'iu');

/** Ghi chú đã bỏ các câu nói về giá; không còn gì → null. Câu = ngăn bởi xuống dòng, hoặc . ; , có khoảng trắng theo sau. */
function workNote(note) {
  const lines = String(note || '').normalize('NFC').split(/\r?\n/).map((line) => {
    const parts = line.split(/(?<=[.;,])\s+/);
    const kept = parts.filter((p) => !PRICE.test(p));
    return kept.length === parts.length ? line.trim() : kept.join(' ').trim().replace(/[,;]$/, '');
  });
  return lines.filter(Boolean).join('\n') || null;
}

module.exports = { workNote };
