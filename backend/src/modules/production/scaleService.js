// backend/src/modules/production/scaleService.js — CÂN CUỘN THỔI (spec docs/ai/specs/2026-12-16-can-cuon-thoi.md).
// Cân gửi 1 gói khi công nhân bấm nút → ingest() → LSX đang gắn với trạm → appendRollTask (dòng Thổi "Chờ").
// Mọi gói đều ghi vào scale_readings (kể cả hỏng / chưa gán / bị từ chối) để không mất số cân.
// Cân CHỈ thay việc gõ tay: tổng / tồn / hoàn thành vẫn đi luồng cũ (rollTaskService, completeTasks).
const crypto = require('crypto');
const { parseFrame } = require('./scaleParser');
const { appendRollTask } = require('./rollTaskService');
const { isNewFlow } = require('./materialGate');
const { vnToday } = require('../../core/lib/dates');

class ScaleError extends Error {
  constructor(status, message, extra = {}) { super(message); this.name = 'ScaleError'; this.status = status; this.extra = extra; }
}

const ONLINE_MS = 5 * 60 * 1000; // có gói trong 5 phút → coi là "đang kết nối" (chỉ để hiển thị)
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
const newKey = () => crypto.randomBytes(24).toString('base64url');
function keyMatches(key, hash) {
  if (!key || !hash) return false;
  const a = Buffer.from(hashKey(key), 'hex'); const b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Lệnh không còn nhận cuộn từ cân: đã xóa / Đã hủy / lệnh luồng mới đã Hoàn thành ("Kết thúc lệnh"). */
function orderClosed(po) {
  return !po || po.is_deleted || po.status === 'Đã hủy' || (isNewFlow(po) && po.status === 'Hoàn thành');
}

async function releaseBinding(conn, bindingId, { userId = null, reason, note = null }) {
  await conn.query(
    `UPDATE scale_bindings SET status = 'RELEASED', released_by = $2, released_at = now(), release_reason = $3, release_note = $4
      WHERE id = $1 AND status = 'ACTIVE'`, [bindingId, userId, reason, note]);
}

/** Lần gắn ACTIVE của trạm (khóa FOR UPDATE). Lệnh đã đóng → tự nhả (ORDER_CLOSED), trả null. */
async function activeBinding(conn, stationId) {
  const b = (await conn.query(
    `SELECT b.*, po.order_code, po.status AS po_status, po.is_deleted, po.nvl_strict
       FROM scale_bindings b JOIN production_orders po ON po.id = b.production_order_id
      WHERE b.station_id = $1 AND b.status = 'ACTIVE' FOR UPDATE OF b`, [stationId])).rows[0];
  if (!b) return null;
  if (orderClosed({ is_deleted: b.is_deleted, status: b.po_status, nvl_strict: b.nvl_strict })) {
    await releaseBinding(conn, b.id, { reason: 'ORDER_CLOSED' });
    return null;
  }
  return b;
}

async function logReading(conn, r) {
  return (await conn.query(
    `INSERT INTO scale_readings (station_id, binding_id, weight_kg, raw_frame, result, reject_reason, task_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [r.station_id, r.binding_id || null, r.weight_kg ?? null, r.raw_frame, r.result, r.reject_reason || null, r.task_id || null])).rows[0].id;
}

/** Tạo cuộn từ một số cân cho một lần gắn / một LSX — dùng chung cho ingest và "gán lần cân chưa gán".
 * receivedAt: lúc MES nhận gói → cột Ngày của cuộn = ngày VN của lúc đó (Q13), kể cả khi tổ trưởng gán hôm sau. */
async function createRollFromWeight(client, target, kg, receivedAt = new Date()) {
  await client.query('SAVEPOINT scale_roll');
  try {
    const row = await appendRollTask(client, target.production_order_id, {
      actual_qty: kg, machine_id: target.machine_id, assigned_worker: target.assigned_worker,
      assigned_worker_id: target.assigned_worker_id, planned_date: vnToday(new Date(receivedAt)), source: 'scale',
    });
    await client.query('RELEASE SAVEPOINT scale_roll');
    return { row };
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT scale_roll');
    if (e.name === 'RollTaskError' || e.name === 'GateError') return { reason: e.message };
    throw e;
  }
}

/**
 * Nhận một gói từ cân. client: ĐANG trong transaction. Trả { result, reading_id, roll_code?, reason? }.
 * Sai mã trạm / khóa / trạm tắt → ScaleError 401 (không ghi gì, không lộ trạm nào tồn tại).
 */
async function ingest(client, { code, key, raw }) {
  const st = (await client.query(
    `SELECT id, is_active, device_key_hash, parser_config, min_weight_kg FROM scale_stations WHERE code = $1 FOR UPDATE`, [String(code || '')])).rows[0];
  if (!st || !st.is_active || !keyMatches(key, st.device_key_hash)) throw new ScaleError(401, 'Trạm cân hoặc khóa thiết bị không hợp lệ');
  await client.query(`UPDATE scale_stations SET last_packet_at = now() WHERE id = $1`, [st.id]);
  const rawFrame = typeof raw === 'string' ? raw.slice(0, 2000) : '';
  const base = { station_id: st.id, raw_frame: rawFrame };

  const p = parseFrame(rawFrame, st.parser_config || {});
  if (!p.ok) {
    const id = await logReading(client, { ...base, result: 'PARSE_ERROR', reject_reason: p.error });
    return { result: 'PARSE_ERROR', reading_id: id, reason: p.error };
  }
  const kg = p.weight_kg;
  const b = await activeBinding(client, st.id);
  let reason = null;
  if (p.stable === false) reason = 'Cân chưa ổn định (cờ US) — bấm lại khi số đã đứng.';
  else if (!(kg >= Number(st.min_weight_kg)) || kg <= 0) reason = `Khối lượng ${kg} kg dưới mức tối thiểu ${Number(st.min_weight_kg)} kg.`;
  if (reason) {
    const id = await logReading(client, { ...base, binding_id: b?.id, weight_kg: kg, result: 'REJECTED', reject_reason: reason });
    return { result: 'REJECTED', reading_id: id, reason };
  }
  if (!b) {
    const id = await logReading(client, { ...base, weight_kg: kg, result: 'UNASSIGNED' });
    return { result: 'UNASSIGNED', reading_id: id };
  }
  const made = await createRollFromWeight(client, b, kg);
  if (!made.row) {
    const id = await logReading(client, { ...base, binding_id: b.id, weight_kg: kg, result: 'REJECTED', reject_reason: made.reason });
    return { result: 'REJECTED', reading_id: id, reason: made.reason };
  }
  const id = await logReading(client, { ...base, binding_id: b.id, weight_kg: kg, result: 'CREATED', task_id: made.row.id });
  return { result: 'CREATED', reading_id: id, roll_code: made.row.roll_code, task_code: made.row.task_code, weight_kg: kg };
}

// ── Gắn / nhả trạm ───────────────────────────────────────────────────────────
async function bind(client, stationId, body, userId) {
  const st = (await client.query(`SELECT id, is_active FROM scale_stations WHERE id = $1`, [stationId])).rows[0];
  if (!st) throw new ScaleError(404, 'Không tìm thấy trạm cân');
  if (!st.is_active) throw new ScaleError(400, 'Trạm cân đang tắt');
  const po = (await client.query(
    `SELECT id, order_code, status, is_deleted, nvl_strict FROM production_orders WHERE id = $1`, [body.production_order_id])).rows[0];
  if (!po || po.is_deleted) throw new ScaleError(404, 'Không tìm thấy lệnh sản xuất');
  if (orderClosed(po)) throw new ScaleError(400, `Lệnh ${po.order_code} đang "${po.status}" — không gắn cân được.`);
  await activeBinding(client, stationId); // lệnh cũ của trạm đã đóng → nhả trước
  await client.query('SAVEPOINT bind');
  try {
    const row = (await client.query(
      `INSERT INTO scale_bindings (station_id, production_order_id, machine_id, assigned_worker, assigned_worker_id, bound_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [stationId, po.id, body.machine_id || null, body.assigned_worker || null, body.assigned_worker_id || null, userId])).rows[0];
    await client.query('RELEASE SAVEPOINT bind');
    return row;
  } catch (e) {
    await client.query('ROLLBACK TO SAVEPOINT bind');
    if (e.code !== '23505') throw e;
    const h = (await client.query(
      `SELECT po.order_code, u.full_name AS bound_by_name, b.bound_at
         FROM scale_bindings b JOIN production_orders po ON po.id = b.production_order_id LEFT JOIN users u ON u.id = b.bound_by
        WHERE b.station_id = $1 AND b.status = 'ACTIVE'`, [stationId])).rows[0] || {};
    throw new ScaleError(409, `Trạm cân đang gắn với lệnh ${h.order_code || '?'} — nhả trạm trước khi gắn lệnh khác.`, { holder: h });
  }
}

async function release(client, stationId, userId, note) {
  const b = (await client.query(`SELECT id FROM scale_bindings WHERE station_id = $1 AND status = 'ACTIVE' FOR UPDATE`, [stationId])).rows[0];
  if (!b) throw new ScaleError(400, 'Trạm cân chưa gắn lệnh nào');
  await releaseBinding(client, b.id, { userId, reason: 'MANUAL', note: note || null });
}

// ── Đọc cho Tablet ───────────────────────────────────────────────────────────
async function listStations(conn) {
  const rows = (await conn.query(
    `SELECT s.id, s.code, s.name, s.is_active, s.last_packet_at,
            b.id AS binding_id, b.production_order_id, po.order_code, po.status AS po_status
       FROM scale_stations s
       LEFT JOIN scale_bindings b ON b.station_id = s.id AND b.status = 'ACTIVE'
       LEFT JOIN production_orders po ON po.id = b.production_order_id
      ORDER BY s.code`)).rows;
  const now = Date.now();
  return rows.map((r) => ({ ...r, online: !!r.last_packet_at && now - new Date(r.last_packet_at).getTime() < ONLINE_MS }));
}

async function live(conn, stationId) {
  const st = (await conn.query(`SELECT id, code, name, is_active, last_packet_at FROM scale_stations WHERE id = $1`, [stationId])).rows[0];
  if (!st) throw new ScaleError(404, 'Không tìm thấy trạm cân');
  const b = (await conn.query(
    `SELECT b.id, b.production_order_id, b.machine_id, b.assigned_worker, b.bound_at, po.order_code, po.quantity::float8 AS planned_qty,
            po.unit, p.product_code, p.product_name, m.machine_code, m.name AS machine_name
       FROM scale_bindings b JOIN production_orders po ON po.id = b.production_order_id
       JOIN products p ON p.id = po.product_id LEFT JOIN machines m ON m.id = b.machine_id
      WHERE b.station_id = $1 AND b.status = 'ACTIVE'`, [stationId])).rows[0] || null;
  let totals = null;
  if (b) {
    // Cùng nguồn với "Σ thực tế / kế hoạch" ở màn LSX: các dòng Thổi của lệnh (gõ tay + cân).
    totals = (await conn.query(
      `SELECT COUNT(*)::int AS rolls, COALESCE(SUM(actual_qty), 0)::float8 AS actual_kg,
              COUNT(*) FILTER (WHERE source = 'scale')::int AS scale_rolls
         FROM production_tasks WHERE production_order_id = $1 AND stage = 'Thổi' AND actual_qty IS NOT NULL`, [b.production_order_id])).rows[0];
    totals.planned_qty = b.planned_qty;
  }
  const recent = (await conn.query(
    `SELECT r.id, r.weight_kg::float8 AS weight_kg, r.result, r.reject_reason, r.received_at, t.roll_code, t.task_code
       FROM scale_readings r LEFT JOIN production_tasks t ON t.id = r.task_id
      WHERE r.station_id = $1 ORDER BY r.id DESC LIMIT 5`, [stationId])).rows;
  const online = !!st.last_packet_at && Date.now() - new Date(st.last_packet_at).getTime() < ONLINE_MS;
  return { station: { ...st, online }, binding: b, totals, recent, last_reading_id: recent[0]?.id || null };
}

// ── Tổ trưởng: lần cân chưa gán / bị từ chối ─────────────────────────────────
async function pending(conn) {
  return (await conn.query(
    `SELECT r.id, r.weight_kg::float8 AS weight_kg, r.result, r.reject_reason, r.received_at, r.raw_frame, s.code AS station_code, s.name AS station_name
       FROM scale_readings r JOIN scale_stations s ON s.id = r.station_id
      WHERE r.result IN ('UNASSIGNED', 'REJECTED') AND r.weight_kg > 0
      ORDER BY r.id DESC LIMIT 200`)).rows;
}

async function lockPendingReading(client, readingId) {
  const r = (await client.query(`SELECT * FROM scale_readings WHERE id = $1 FOR UPDATE`, [readingId])).rows[0];
  if (!r) throw new ScaleError(404, 'Không tìm thấy lần cân');
  if (!['UNASSIGNED', 'REJECTED'].includes(r.result) || !(Number(r.weight_kg) > 0)) {
    throw new ScaleError(409, 'Lần cân này đã được xử lý hoặc không có số kg hợp lệ.');
  }
  return r;
}

async function assignReading(client, readingId, body, userId) {
  const r = await lockPendingReading(client, readingId);
  const po = (await client.query(`SELECT id, order_code, status, is_deleted, nvl_strict FROM production_orders WHERE id = $1`, [body.production_order_id])).rows[0];
  if (!po || po.is_deleted) throw new ScaleError(404, 'Không tìm thấy lệnh sản xuất');
  const made = await createRollFromWeight(client, {
    production_order_id: po.id, machine_id: body.machine_id || null, assigned_worker: body.assigned_worker || null,
    assigned_worker_id: body.assigned_worker_id || null,
  }, Number(r.weight_kg), r.received_at);
  if (!made.row) throw new ScaleError(400, made.reason);
  await client.query(
    `UPDATE scale_readings SET result = 'CREATED', task_id = $2, reject_reason = NULL, assigned_by = $3, assigned_at = now() WHERE id = $1`,
    [r.id, made.row.id, userId]);
  return made.row;
}

async function dismissReading(client, readingId, userId) {
  const r = await lockPendingReading(client, readingId);
  await client.query(`UPDATE scale_readings SET result = 'DISMISSED', assigned_by = $2, assigned_at = now() WHERE id = $1`, [r.id, userId]);
}

// ── Quản trị trạm (Admin) ───────────────────────────────────────────────────
const PARSER_MODES = new Set(['STANDARD', 'REVERSED', 'CUSTOM_REGEX']);
function cleanStation(b, partial = false) {
  const out = {};
  if (!partial || b.code !== undefined) {
    const code = String(b.code || '').trim();
    if (!/^[A-Za-z0-9_-]{1,30}$/.test(code)) throw new ScaleError(400, 'Mã trạm chỉ gồm chữ, số, "-" hoặc "_" (tối đa 30 ký tự).');
    out.code = code;
  }
  if (!partial || b.name !== undefined) {
    const name = String(b.name || '').trim();
    if (!name) throw new ScaleError(400, 'Thiếu tên trạm cân.');
    out.name = name.slice(0, 100);
  }
  if (b.parser_config !== undefined) {
    const c = b.parser_config || {};
    if (c.mode && !PARSER_MODES.has(c.mode)) throw new ScaleError(400, 'Kiểu đọc chuỗi không hợp lệ.');
    if (c.mode === 'CUSTOM_REGEX') { try { new RegExp(c.regex || ''); } catch { throw new ScaleError(400, 'Regex không hợp lệ.'); } }
    out.parser_config = { mode: c.mode || 'STANDARD', regex: c.regex || undefined, unit: c.unit || undefined, decimals: c.decimals ?? undefined };
  }
  if (b.min_weight_kg !== undefined) {
    const v = Number(b.min_weight_kg);
    if (!(v >= 0)) throw new ScaleError(400, 'Khối lượng tối thiểu phải ≥ 0.');
    out.min_weight_kg = v;
  }
  if (b.is_active !== undefined) out.is_active = !!b.is_active;
  return out;
}

const STATION_COLS = 'id, code, name, is_active, parser_config, min_weight_kg::float8 AS min_weight_kg, last_packet_at, created_at';

async function createStation(conn, body) {
  const s = cleanStation(body);
  const key = newKey();
  try {
    const station = (await conn.query(
      `INSERT INTO scale_stations (code, name, parser_config, min_weight_kg, is_active, device_key_hash)
       VALUES ($1, $2, $3, COALESCE($4, 0.1), COALESCE($5, TRUE), $6) RETURNING ${STATION_COLS}`,
      [s.code, s.name, s.parser_config || {}, s.min_weight_kg ?? null, s.is_active ?? null, hashKey(key)])).rows[0];
    return { station, device_key: key };
  } catch (e) {
    if (e.code === '23505') throw new ScaleError(409, `Mã trạm ${s.code} đã tồn tại.`);
    throw e;
  }
}

async function updateStation(conn, id, body) {
  const s = cleanStation(body, true);
  const keys = Object.keys(s);
  if (!keys.length) throw new ScaleError(400, 'Không có gì để cập nhật.');
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  try {
    const row = (await conn.query(`UPDATE scale_stations SET ${sets}, updated_at = now() WHERE id = $1 RETURNING ${STATION_COLS}`,
      [id, ...keys.map((k) => s[k])])).rows[0];
    if (!row) throw new ScaleError(404, 'Không tìm thấy trạm cân');
    return row;
  } catch (e) {
    if (e.code === '23505') throw new ScaleError(409, `Mã trạm ${s.code} đã tồn tại.`);
    throw e;
  }
}

async function rotateKey(conn, id) {
  const key = newKey();
  const r = await conn.query(`UPDATE scale_stations SET device_key_hash = $2, updated_at = now() WHERE id = $1`, [id, hashKey(key)]);
  if (!r.rowCount) throw new ScaleError(404, 'Không tìm thấy trạm cân');
  return key;
}

async function adminList(conn) {
  return (await conn.query(`SELECT ${STATION_COLS} FROM scale_stations ORDER BY code`)).rows;
}

async function rawDebug(conn, id) {
  return (await conn.query(
    `SELECT id, received_at, raw_frame, result, weight_kg::float8 AS weight_kg, reject_reason
       FROM scale_readings WHERE station_id = $1 ORDER BY id DESC LIMIT 20`, [id])).rows;
}

module.exports = {
  ScaleError, ingest, bind, release, listStations, live, pending, assignReading, dismissReading,
  createStation, updateStation, rotateKey, adminList, rawDebug, orderClosed, hashKey,
};
