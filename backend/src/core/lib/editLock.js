// Khóa sửa kiểu SAP dùng chung: mỗi bản ghi chỉ một người ở chế độ Sửa, người khác chỉ xem.
// Quy tắc: docs/specs/khoa-sua-dung-chung.md. Mỗi loại bản ghi khai báo một lần:
//   const lock = editLock({ entity: 'boms', noun: 'định mức', table: 'boms', children: [['bom_lines', 'bom_id']] });
//   lock.mount(router, '/boms/:id', { view, edit })  → GET/POST/PUT/DELETE …/edit-lock, POST …/edit-lock/force-release
//   lock.requireHeld → cửa LƯU của màn sửa;  lock.requireFree → thao tác lẻ (xóa, hủy, giao hàng…), chỉ chặn khi NGƯỜI KHÁC đang sửa.
// Trong transaction thì dùng assertHeld / assertFree SAU khi FOR UPDATE bản ghi: vào Sửa cũng khóa dòng đó nên không ai chen giữa.
const { randomUUID } = require('crypto');
const db = require('../db');
const { getAppSettings } = require('./settings');
const { UUID_RE } = require('./hrScope');

const LIVE_SQL = `(l.seen_at > now() - interval '2 minutes' AND l.active_at > now() - make_interval(mins => l.idle_minutes))`;
const SINCE_SQL = `to_char(l.started_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI')`;

class LockError extends Error { constructor(status, message) { super(message); this.name = 'LockError'; this.status = status; } }
/** Gọi trong catch của controller (sau ROLLBACK): lỗi khóa → trả đúng mã + câu báo, trả true. */
const lockErrorResponse = (res, err) => (err instanceof LockError ? (res.status(err.status).json({ message: err.message }), true) : false);

// Mã khóa client gửi kèm mọi yêu cầu; một cửa sổ có thể giữ vài khóa cùng lúc → nối bằng dấu phẩy
const tokensOf = (req) => String(req.get?.('X-Edit-Lock') || '').split(',').map((t) => t.trim()).filter((t) => UUID_RE.test(t)).slice(0, 20);
const userName = (req) => req.user.full_name || req.user.username;

/**
 * @param entity   khóa của loại bản ghi trong bảng edit_locks
 * @param noun     tên gọi trong câu báo: "Lan đang sửa <noun> này…"
 * @param table    bảng chính (kiểm tồn tại, khóa dòng khi vào Sửa); children: [[bảng con, cột khóa ngoại]]
 * @param idOf     (req) → id bản ghi (mặc định req.params.id); rowId: id → khóa chính của `table` (mặc định chính nó)
 * @param ignore   cột hệ thống tự đổi, không tính là "bản ghi đã bị người khác sửa"
 * @param refuse   (dòng) → câu báo nếu không cho vào Sửa; stamp: (conn, id) → dấu nội dung riêng; fail: hàm tạo lỗi riêng
 */
function editLock({ entity, noun, table, children = [], ignore = [], idOf = (req) => req.params.id, rowId = (id) => id, refuse, stamp, fail }) {
  const err = fail || ((status, message) => new LockError(status, message));
  const skip = ['updated_at', ...ignore];

  /** Khóa còn hiệu lực: { user_id, user_name, since, mine } hoặc null. */
  async function current(conn, req, id) {
    const { rows: [l] } = await conn.query(
      `SELECT l.user_id, l.user_name, ${SINCE_SQL} AS since, l.token = ANY($3::uuid[]) AS mine
         FROM edit_locks l WHERE l.entity = $1 AND l.record_id = $2 AND ${LIVE_SQL}`, [entity, String(id), tokensOf(req)]);
    return l || null;
  }

  /** label: gọi rõ bản ghi nào khi thao tác từ màn khác, vd "lệnh LSX-0012". */
  async function assertFree(conn, req, id, label = `${noun} này`) {
    const l = await current(conn, req, id);
    if (!l || l.mine) return;
    throw err(409, l.user_id === req.user?.id
      ? `Bạn đang mở sửa ${label} ở một cửa sổ khác từ ${l.since}. Hãy lưu hoặc thoát ở đó trước.`
      : `${l.user_name} đang sửa ${label} từ ${l.since}. Hãy chờ người đó lưu hoặc thoát rồi thử lại.`);
  }

  /** Gia hạn khóa đang giữ; active = có thao tác (đang lưu cũng là thao tác). */
  const renew = async (conn, req, id, active) => (await conn.query(
    `UPDATE edit_locks l SET seen_at = now(), active_at = CASE WHEN $4 THEN now() ELSE active_at END
      WHERE l.entity = $1 AND l.record_id = $2 AND l.token = ANY($3::uuid[]) AND ${LIVE_SQL}`, [entity, String(id), tokensOf(req), active])).rowCount > 0;

  async function assertHeld(conn, req, id, active = true) {
    if (await renew(conn, req, id, active)) return;
    await assertFree(conn, req, id);
    const { rows: [row] } = await conn.query(`SELECT * FROM ${table} WHERE id = $1`, [rowId(id)]);
    if (!row || row.is_deleted) throw err(404, `Không tìm thấy ${noun}`);
    throw err(409, `Bạn chưa vào chế độ Sửa hoặc đã hết quyền sửa ${noun} này. Hãy bấm Sửa rồi lưu lại (không thấy thì tải lại trang).`);
  }

  /** Dấu vân tay nội dung — biết bản ghi có bị đổi trong lúc mất khóa không. */
  async function defaultStamp(conn, id) {
    const parts = [`(SELECT (to_jsonb(t) - $2::text[])::text FROM ${table} t WHERE t.id = $1)`,
      ...children.map(([c, fk]) => `(SELECT jsonb_agg(to_jsonb(c) - $2::text[] ORDER BY c::text)::text FROM ${c} c WHERE c.${fk} = $1)`)];
    return (await conn.query(`SELECT md5(concat_ws('~', ${parts.join(', ')})) AS s`, [rowId(id), skip])).rows[0].s;
  }

  /** Vào Sửa. prevStamp: dấu lúc giữ khóa lần trước (Sửa tiếp) → changed = bản ghi đã bị đổi trong lúc mất khóa. */
  async function acquire(req, id, prevStamp) {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [row] } = await client.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [rowId(id)]);
      if (!row || row.is_deleted) throw err(404, `Không tìm thấy ${noun}`);
      const no = refuse?.(row);
      if (no) throw err(400, no);
      await assertFree(client, req, id);
      const { edit_lock_idle_min: idle } = await getAppSettings(client);
      const token = randomUUID();
      // Hai người vào cùng lúc khi chưa có dòng khóa: FOR UPDATE ở trên bắt họ lần lượt
      await client.query(
        `INSERT INTO edit_locks (entity, record_id, token, user_id, user_name, idle_minutes) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (entity, record_id) DO UPDATE SET token = EXCLUDED.token, user_id = EXCLUDED.user_id, user_name = EXCLUDED.user_name,
           idle_minutes = EXCLUDED.idle_minutes, started_at = now(), seen_at = now(), active_at = now()`,
        [entity, String(id), token, req.user.id, userName(req), idle]);
      const now = await (stamp || defaultStamp)(client, id);
      await client.query('COMMIT');
      return { token, stamp: now, idle_minutes: idle, changed: !!prevStamp && prevStamp !== now };
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }

  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res, next); } catch (e) { if (e.status) res.status(e.status).json({ message: e.message }); else next(e); }
  };
  const requireFree = wrap(async (req, _res, next) => { await assertFree(db, req, idOf(req)); next(); });
  const requireHeld = wrap(async (req, _res, next) => { await assertHeld(db, req, idOf(req)); next(); });

  /** view / edit: middleware quyền của chính màn đó. */
  function mount(router, base, { view, edit }) {
    const p = `${base}/edit-lock`;
    router.get(p, view, wrap(async (req, res) => { // ai đang sửa (không trả mã khóa)
      const l = await current(db, req, idOf(req));
      res.json({ lock: l && { user_name: l.user_name, since: l.since, mine: l.mine, same_user: l.user_id === req.user.id, noun } });
    }));
    router.post(p, edit, wrap(async (req, res) => { res.json(await acquire(req, idOf(req), req.body?.stamp)); })); // vào Sửa / Sửa tiếp
    router.put(p, edit, wrap(async (req, res) => { // tín hiệu mỗi 30 giây; active = có thao tác kể từ lần trước
      await assertHeld(db, req, idOf(req), req.body?.active === true);
      res.json({ ok: true });
    }));
    router.delete(p, edit, wrap(async (req, res) => { // thoát Sửa: chỉ nhả khóa của chính mình
      await db.query('DELETE FROM edit_locks WHERE entity = $1 AND record_id = $2 AND token = ANY($3::uuid[])', [entity, String(idOf(req)), tokensOf(req)]);
      res.json({ ok: true });
    }));
    router.post(`${p}/force-release`, wrap(async (req, res) => { // Admin mở khóa giúp, có ghi lại
      if (!req.user?.is_admin) throw err(403, 'Chỉ Admin được mở khóa.');
      const { rows: [r] } = await db.query(
        `WITH l AS (DELETE FROM edit_locks l WHERE l.entity = $1 AND l.record_id = $2 AND ${LIVE_SQL} RETURNING *)
         INSERT INTO edit_unlock_log (entity, record_id, locked_user_id, locked_user_name, locked_since, unlocked_by, unlocked_by_name)
         SELECT entity, record_id, user_id, user_name, started_at, $3, $4 FROM l RETURNING locked_user_name`,
        [entity, String(idOf(req)), req.user.id, userName(req)]);
      if (!r) throw err(404, 'Mục này không còn bị khóa.');
      res.json({ message: `Đã mở khóa — ${r.locked_user_name} không lưu được phần đang sửa nữa.` });
    }));
  }

  return { entity, assertFree, assertHeld, requireFree, requireHeld, mount };
}

module.exports = { editLock, LockError, lockErrorResponse };
