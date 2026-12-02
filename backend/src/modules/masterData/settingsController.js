const db = require('../../core/db');
const { DEFS, getAppSettings, validateSetting } = require('../../core/lib/settings');

// GET /api/app-settings — danh sách cài đặt (nhãn, kiểu, giới hạn) + giá trị hiện tại. Chỉ Admin (route).
exports.list = async (req, res) => {
  const values = await getAppSettings(db);
  const items = Object.entries(DEFS).map(([key, d]) => ({ key, group: d.group, label: d.label, type: d.type, min: d.min, max: d.max, hint: d.hint || null, default: d.def, value: values[key] }));
  res.json({ data: items });
};

// PUT /api/app-settings  body { values: { key: value, ... } } — kiểm từng giá trị, lưu cả lô trong 1 transaction
exports.save = async (req, res) => {
  const input = req.body?.values;
  if (!input || typeof input !== 'object') return res.status(400).json({ message: 'Thiếu dữ liệu cài đặt' });
  const clean = {}; const errors = [];
  for (const [k, v] of Object.entries(input)) {
    const r = validateSetting(k, v);
    if (r.error) errors.push(r.error); else clean[k] = r.value;
  }
  if (errors.length) return res.status(400).json({ message: errors.join('\n') });
  const byId   = req.user?.id || null;
  const byName = req.user?.full_name || req.user?.username || null;
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    for (const [k, v] of Object.entries(clean)) {
      // Giá trị cũ ĐÃ LƯU (khóa dòng để 2 người lưu cùng lúc không ghi log chồng nhau)
      const prev = await client.query(`SELECT value FROM app_settings WHERE key = $1 FOR UPDATE`, [k]);
      const wasDefault = prev.rowCount === 0;
      // Giá trị cũ HIỆU LỰC: chưa lưu thì đang dùng mặc định của DEFS
      const oldValue = wasDefault ? DEFS[k].def : prev.rows[0].value;
      // Gửi lại đúng giá trị đang dùng → không ghi gì (màn Cài đặt gửi cả lô mỗi lần Lưu)
      if (JSON.stringify(oldValue) === JSON.stringify(v)) continue;
      await client.query(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [k, JSON.stringify(v)]);
      // Lịch sử cấu hình — cùng transaction với lần lưu, chỉ ghi khi giá trị đổi thật
      await client.query(
        `INSERT INTO app_settings_log (key, old_value, new_value, was_default, changed_by, changed_by_name)
         VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6)`,
        [k, JSON.stringify(oldValue), JSON.stringify(v), wasDefault, byId, byName]);
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  res.json({ message: 'Đã lưu cài đặt', values: await getAppSettings(db) });
};

// GET /api/app-settings/log?key=&limit=&offset= — lịch sử đổi cài đặt, mới nhất trước. Chỉ Admin (route).
exports.log = async (req, res) => {
  const key = String(req.query.key || '').trim() || null;
  const limit  = Math.min(Math.max(parseInt(req.query.limit,  10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const total = Number((await db.query(
    `SELECT COUNT(*)::int AS n FROM app_settings_log WHERE ($1::text IS NULL OR key = $1)`, [key])).rows[0].n);
  const { rows } = await db.query(
    `SELECT id, key, old_value, new_value, was_default, changed_by, changed_by_name, changed_at
       FROM app_settings_log
      WHERE ($1::text IS NULL OR key = $1)
      ORDER BY changed_at DESC, id DESC
      LIMIT $2 OFFSET $3`, [key, limit, offset]);
  // Nhãn tiếng Việt của tham số; tham số đã bỏ khỏi DEFS thì trả chính khóa
  res.json({ data: rows.map((r) => ({ ...r, label: DEFS[r.key]?.label || r.key })), total, limit, offset });
};
