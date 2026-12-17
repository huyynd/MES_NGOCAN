// [HR-G2] Kiosk chấm công — 2026-10-23, CHƯA PHÁT HÀNH (file mới)
// Helper test kiosk: tạo tablet đã duyệt (kèm token), gọi API kiosk, dựng form chấm công multipart.
const crypto = require('crypto');
const db = require('../../src/core/db');

/** Tablet đã duyệt thuộc orgUnitId. skewMs = độ lệch đồng hồ đã đo (null = chưa đo). Trả { id, token }. */
async function makeDevice(orgUnitId, skewMs = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const { rows: [d] } = await db.query(
    `INSERT INTO kiosk_devices (name, org_unit_id, token_hash, status, approved_at, clock_skew_ms)
     VALUES ('Tablet test', $1, $2, 'Hoạt động', now(), $3) RETURNING id`, [orgUnitId, hash, skewMs]);
  return { id: d.id, token };
}

/** Gọi API kiosk. body là object (JSON) hoặc FormData. Trả { status, body }. */
async function kiosk(base, token, method, path, body, headers = {}) {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const res = await fetch(base + path, {
    method,
    headers: { ...(isForm || body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { 'X-Kiosk-Token': token } : {}), ...headers },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

function punchForm(fields, photo) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  if (photo) f.append('photo', new Blob([photo], { type: 'image/webp' }), 'p.webp');
  return f;
}

module.exports = { makeDevice, kiosk, punchForm };
