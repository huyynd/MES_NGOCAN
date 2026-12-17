// tests/helpers/race.js — dựng tình huống CHẠY ĐỒNG THỜI một cách CHẮC CHẮN (không dựa vào may rủi).
//
// Cách làm: test tự giữ khóa cấp mã chứng từ (`code:<bảng>`, xem core/lib/codes.js) trong một
// transaction của riêng nó, bắn các request ra cùng lúc, đợi tới khi thấy đủ `n` phiên đang CHỜ khóa
// trên DB test, rồi mới COMMIT để nhả. Nhờ vậy mọi request đều đã vào tới vùng tranh chấp trước khi
// bất kỳ request nào kịp xong — thiếu khóa dòng (FOR UPDATE) là lộ ra ngay.
//
// Nguyên bản nằm trong tests/nvl.request.race.test.js (khóa `code:outbound_slips`); tách ra đây để
// closing.race.test.js (khóa `code:inventory_transactions`) dùng cùng MỘT cách dựng, không nhân bản.
const db = require('../../src/core/db');

/**
 * @param {string} table  tên bảng của khóa cấp mã mà các request sẽ phải chờ (vd 'outbound_slips')
 * @param {Array<() => Promise<any>>} fns  các request, gọi gần như cùng lúc
 * @param {number} n  số phiên phải đang chờ khóa trước khi nhả (thường = fns.length)
 */
async function raceUnderCodeLock(table, fns, n = fns.length) {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`code:${table}`]);
    const pending = fns.map((f) => f());
    for (let i = 0; i < 200; i++) {
      // phiên đang chờ khóa (khóa dòng hoặc khóa cấp mã) trên DB test này
      const w = Number((await c.query(`SELECT COUNT(DISTINCT pid) AS n FROM pg_locks
        WHERE NOT granted AND pid <> pg_backend_pid()
          AND (database IS NULL OR database = (SELECT oid FROM pg_database WHERE datname = current_database()))`)).rows[0].n);
      if (w >= n) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await c.query('COMMIT');
    return await Promise.all(pending);
  } finally { c.release(); }
}

/**
 * Dựng race khi một bên KHÔNG lấy khóa cấp mã nào (vd xóa lệnh, sửa lệnh): test tự giữ
 * `FOR UPDATE` trên chính dòng bị tranh chấp, bắn các request, đợi tới khi thấy đủ `n` phiên đang
 * CHỜ khóa rồi mới nhả.
 *
 * Bên nào có khóa dòng sẽ phải CHỜ; bên nào thiếu khóa thì chạy thẳng tới cùng — nên thiếu khóa là
 * lộ ra ngay (đọc trạng thái cũ, ghi lên dữ liệu người khác vừa đổi).
 *
 * @param {string} table  bảng của dòng bị tranh chấp (vd 'production_orders')
 * @param {string} id     id của dòng
 * @param {Array<() => Promise<any>>} fns  các request
 * @param {{stagger?: boolean, n?: number}} opts
 *   stagger (mặc định true): bắn LẦN LƯỢT — chỉ bắn request sau khi request trước đã thật sự vào
 *     hàng chờ khóa. Nhờ vậy thứ tự xếp hàng ĐÚNG như thứ tự trong `fns` (khóa dòng của Postgres
 *     cấp theo thứ tự tới, còn thứ tự tới qua HTTP thì không đoán được). Request nào KHÔNG lấy khóa
 *     thì không bao giờ vào hàng chờ — chờ ~1,5 giây rồi bắn tiếp, và nó đã chạy xong từ trước:
 *     chính là lỗi cần bắt.
 *   n: số phiên phải đang chờ trước khi nhả (mặc định = số request); chỉ dùng khi stagger = false.
 */
async function raceUnderRowLock(table, id, fns, opts = {}) {
  const { stagger = true, n = fns.length } = opts;
  const c = await db.pool.connect();
  const waiters = async () => Number((await c.query(`SELECT COUNT(DISTINCT pid) AS n FROM pg_locks
    WHERE NOT granted AND pid <> pg_backend_pid()
      AND (database IS NULL OR database = (SELECT oid FROM pg_database WHERE datname = current_database()))`)).rows[0].n);
  try {
    await c.query('BEGIN');
    await c.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
    const pending = [];
    if (stagger) {
      for (const f of fns) {
        const before = await waiters();
        pending.push(f());
        for (let i = 0; i < 60; i++) {            // ~1,5 giây
          if (await waiters() > before) break;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
    } else {
      pending.push(...fns.map((f) => f()));
      for (let i = 0; i < 200; i++) {
        if (await waiters() >= n) break;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    await c.query('COMMIT');
    return await Promise.all(pending);
  } finally { c.release(); }
}

module.exports = { raceUnderCodeLock, raceUnderRowLock };
