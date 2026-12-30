// backend/src/modules/production/scaleController.js — HTTP cho cân cuộn Thổi (logic ở scaleService).
const express = require('express');
const db = require('../../core/db');
const scale = require('./scaleService');
const { clientMessage } = require('../../core/lib/validate');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => UUID_RE.test(String(v || ''));

function fail(res, err, fallback) {
  if (err instanceof scale.ScaleError) return res.status(err.status).json({ message: err.message, ...err.extra });
  if (err && (err.name === 'GateError' || err.name === 'RollTaskError')) return res.status(400).json({ message: err.message });
  console.error(err);
  return res.status(500).json({ message: clientMessage(err, fallback) });
}

/** Chạy fn(client) trong 1 transaction. */
async function inTx(fn) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}

// POST /api/scale-ingest/:code — từ bộ chuyển cân (không qua đăng nhập; xác thực bằng khóa thiết bị X-Scale-Key).
// Thân: text/plain (chuỗi gốc từ cân) hoặc JSON { raw }. Luôn trả 200 khi gói đã được ghi (kể cả bị từ chối)
// để bộ chuyển không gửi lại.
exports.ingest = async (req, res) => {
  const raw = typeof req.body === 'string' ? req.body : (req.body && typeof req.body.raw === 'string' ? req.body.raw : '');
  try {
    const out = await inTx((c) => scale.ingest(c, { code: req.params.code, key: req.get('X-Scale-Key'), raw }));
    res.json(out);
  } catch (e) { fail(res, e, 'Lỗi khi nhận dữ liệu cân'); }
};
exports.ingestBodyParsers = [express.text({ type: 'text/*', limit: '8kb' }), express.json({ limit: '8kb' })];

const withStation = (fn) => async (req, res) => {
  if (!isUuid(req.params.stationId)) return res.status(404).json({ message: 'Không tìm thấy trạm cân' });
  return fn(req, res);
};

exports.list = async (req, res) => {
  try { res.json({ data: await scale.listStations(db) }); } catch (e) { fail(res, e, 'Lỗi khi tải trạm cân'); }
};
exports.live = withStation(async (req, res) => {
  try { res.json(await scale.live(db, req.params.stationId)); } catch (e) { fail(res, e, 'Lỗi khi tải trạm cân'); }
});
exports.bind = withStation(async (req, res) => {
  if (!isUuid(req.body?.production_order_id)) return res.status(400).json({ message: 'Chưa chọn lệnh sản xuất' });
  if (req.body.machine_id && !isUuid(req.body.machine_id)) return res.status(400).json({ message: 'Máy không hợp lệ' });
  try { res.json({ message: 'Đã gắn trạm cân', data: await inTx((c) => scale.bind(c, req.params.stationId, req.body, req.userId)) }); }
  catch (e) { fail(res, e, 'Lỗi khi gắn trạm cân'); }
});
exports.release = withStation(async (req, res) => {
  try { await inTx((c) => scale.release(c, req.params.stationId, req.userId, req.body?.note)); res.json({ message: 'Đã nhả trạm cân' }); }
  catch (e) { fail(res, e, 'Lỗi khi nhả trạm cân'); }
});

exports.pending = async (req, res) => {
  try { res.json({ data: await scale.pending(db) }); } catch (e) { fail(res, e, 'Lỗi khi tải lần cân'); }
};
const readingId = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ message: 'Không tìm thấy lần cân' }); return null; }
  return id;
};
exports.assignReading = async (req, res) => {
  const id = readingId(req, res); if (id === null) return;
  if (!isUuid(req.body?.production_order_id)) return res.status(400).json({ message: 'Chưa chọn lệnh sản xuất' });
  if (req.body.machine_id && !isUuid(req.body.machine_id)) return res.status(400).json({ message: 'Máy không hợp lệ' });
  try { res.json({ message: 'Đã gán lần cân vào lệnh', data: await inTx((c) => scale.assignReading(c, id, req.body, req.userId)) }); }
  catch (e) { fail(res, e, 'Lỗi khi gán lần cân'); }
};
exports.dismissReading = async (req, res) => {
  const id = readingId(req, res); if (id === null) return;
  try { await inTx((c) => scale.dismissReading(c, id, req.userId)); res.json({ message: 'Đã bỏ qua lần cân' }); }
  catch (e) { fail(res, e, 'Lỗi khi bỏ qua lần cân'); }
};

// ── Admin ──
exports.adminList = async (req, res) => {
  try { res.json({ data: await scale.adminList(db) }); } catch (e) { fail(res, e, 'Lỗi khi tải trạm cân'); }
};
exports.create = async (req, res) => {
  try { const out = await scale.createStation(db, req.body || {}); res.status(201).json({ message: 'Đã tạo trạm cân', data: out.station, device_key: out.device_key }); }
  catch (e) { fail(res, e, 'Lỗi khi tạo trạm cân'); }
};
exports.update = withStation(async (req, res) => {
  try { res.json({ message: 'Đã cập nhật trạm cân', data: await scale.updateStation(db, req.params.stationId, req.body || {}) }); }
  catch (e) { fail(res, e, 'Lỗi khi cập nhật trạm cân'); }
});
exports.rotateKey = withStation(async (req, res) => {
  try { res.json({ message: 'Đã cấp khóa mới — chỉ hiện một lần, hãy nhập vào bộ chuyển cân ngay.', device_key: await scale.rotateKey(db, req.params.stationId) }); }
  catch (e) { fail(res, e, 'Lỗi khi cấp khóa'); }
});
exports.rawDebug = withStation(async (req, res) => {
  try { res.json({ data: await scale.rawDebug(db, req.params.stationId) }); } catch (e) { fail(res, e, 'Lỗi khi tải chuỗi gốc'); }
});
