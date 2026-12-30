// backend/controllers/authController.js — đăng nhập + phiên (token trong bộ nhớ)
const crypto = require('crypto');
const db = require('../../core/db');
const { calculateEffectivePermissions } = require('./roleController');

const jwt = require('jsonwebtoken');
// Bắt buộc có JWT_SECRET ở production — không cho âm thầm dùng fallback yếu (fallback có trong code public).
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET is required in production — hãy đặt biến môi trường JWT_SECRET.');
}
const JWT_SECRET = process.env.JWT_SECRET || 'mes_fallback_secret_key';

// ── Brute-force protection ────────────────────────────────────────────────────
// Đếm lần sai theo 3 khóa (trong cửa sổ 15 phút), chạm ngưỡng nào thì khóa 15 phút:
//  - tài khoản + IP : 5 lần  → người gõ sai chỉ khóa CHÍNH tài khoản đó trên máy đó
//                              (cả xưởng chung 1 Wi-Fi/1 IP không bị khóa lây).
//  - tài khoản      : 20 lần → chặn dò mật khẩu 1 tài khoản bằng cách đổi IP liên tục.
//  - IP             : 50 lần → chặn dò hàng loạt tài khoản từ 1 nơi.
const LOCK_MS = 15 * 60 * 1000; // cửa sổ đếm + thời gian khóa: 15 phút
const LIMITS = { userIp: 5, user: 20, ip: 50 };
const loginAttempts = new Map(); // key → { count, firstAt, lockedUntil }

function attemptKeys(ip, username) {
  const u = String(username || '').trim().toLowerCase();
  return [
    { key: `ui:${u}|${ip}`, max: LIMITS.userIp },
    { key: `u:${u}`,        max: LIMITS.user },
    { key: `ip:${ip}`,      max: LIMITS.ip },
  ];
}
function checkBruteForce(ip, username) {
  const now = Date.now();
  return attemptKeys(ip, username).some(({ key }) => {
    const e = loginAttempts.get(key);
    return !!(e && e.lockedUntil && now < e.lockedUntil);
  });
}
function recordFailedLogin(ip, username) {
  const now = Date.now();
  for (const { key, max } of attemptKeys(ip, username)) {
    let e = loginAttempts.get(key);
    // Hết cửa sổ 15 phút (hoặc hết khóa) → đếm lại từ đầu
    if (!e || (e.lockedUntil ? e.lockedUntil <= now : now - e.firstAt > LOCK_MS)) {
      e = { count: 0, firstAt: now, lockedUntil: null };
    }
    e.count++;
    if (e.count >= max) e.lockedUntil = now + LOCK_MS;
    loginAttempts.set(key, e);
  }
}
function clearFailedLogin(ip, username) {
  // Đăng nhập đúng → xóa đếm của tài khoản này (giữ đếm theo IP để vẫn chặn dò hàng loạt)
  const [ui, u] = attemptKeys(ip, username);
  loginAttempts.delete(ui.key);
  loginAttempts.delete(u.key);
}
// Dọn entries cũ mỗi giờ
setInterval(() => {
  const now = Date.now();
  for (const [key, e] of loginAttempts) {
    if (e.lockedUntil ? e.lockedUntil < now : now - e.firstAt > LOCK_MS) loginAttempts.delete(key);
  }
}, 60 * 60 * 1000).unref(); // [HR-G1] unref: không giữ tiến trình sống (test tự động) — 2026-10-22, CHƯA PHÁT HÀNH

// ── Password helpers ──────────────────────────────────────────────────────────
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = (stored || '').split(':');
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  try { return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(hash, 'hex')); } catch { return false; }
}

// Quy tắc mật khẩu khi người dùng TỰ đổi (chủ dự án chốt 2026-12-02): tối thiểu 8 ký tự,
// phải có cả chữ và số. PUT /users/:id (admin đặt hộ) giữ nguyên tối thiểu 6 — siết chỗ đó là task riêng.
const MIN_NEW_PASSWORD = 8;
exports.passwordRuleError = (pw) => {
  const s = String(pw == null ? '' : pw);
  if (s.length < MIN_NEW_PASSWORD) return `Mật khẩu mới phải có ít nhất ${MIN_NEW_PASSWORD} ký tự`;
  if (s.length > 100) return 'Mật khẩu mới quá dài (tối đa 100 ký tự)';
  if (!/[A-Za-zÀ-ỹ]/.test(s) || !/[0-9]/.test(s)) return 'Mật khẩu mới phải có cả chữ và số';
  return null;
};

// ── User payload (không trả password_hash) ──────────────────────────────────
async function userPayload(id) {
  const { rows } = await db.query(`
    SELECT u.id, u.username, u.full_name, u.status, u.team, u.linked_worker,
           COALESCE(u.must_change_password, FALSE) AS must_change_password,
           e.employee_code,
           r.id AS role_id, r.name AS role_name, COALESCE(r.is_admin, FALSE) AS is_admin, COALESCE(r.permissions, '{}'::jsonb) AS permissions
    FROM users u 
    LEFT JOIN roles r ON r.id = u.role_id
    LEFT JOIN LATERAL (
      SELECT employee_code FROM employees
      WHERE name = u.linked_worker OR employee_code = u.linked_worker
      LIMIT 1
    ) e ON TRUE
    WHERE u.id = $1 AND u.is_deleted = FALSE`, [id]);
  const user = rows[0];
  if (user && user.role_id) {
    user.permissions = await calculateEffectivePermissions(user.role_id);
  }
  return user;
}

// ── Routes ───────────────────────────────────────────────────────────────────
exports.login = async (req, res) => {
  try {
    const ip = req.ip || req.connection.remoteAddress || 'unknown';

    const { username, password } = req.body || {};
    // Validate input cơ bản
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ message: 'Cần nhập tài khoản và mật khẩu' });
    }

    // Kiểm tra brute-force (theo tài khoản + IP, tài khoản, IP)
    if (checkBruteForce(ip, username)) {
      return res.status(429).json({ message: 'Tài khoản tạm thời bị khóa do đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.' });
    }

    const { rows } = await db.query(
      `SELECT * FROM users WHERE username = $1 AND is_deleted = FALSE`,
      [String(username).trim().slice(0, 100)]
    );
    const u = rows[0];
    if (!u || u.status !== 'Hoạt động' || !verifyPassword(password, u.password_hash)) {
      recordFailedLogin(ip, username);
      return res.status(401).json({ message: 'Sai tài khoản hoặc mật khẩu' });
    }

    clearFailedLogin(ip, username);
    // jti: mã riêng của phiên (để đăng xuất thu hồi đúng phiên này); tv: phiên bản mật khẩu (đổi mật khẩu → phiên cũ hết hạn)
    const token = jwt.sign({ userId: u.id, tv: u.token_version || 0, jti: crypto.randomUUID() }, JWT_SECRET, { expiresIn: '8h' });
    res.json({ token, user: await userPayload(u.id) });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi đăng nhập' }); }
};

exports.me = async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const payload = exports.decodeToken(token);
  if (!payload || !(await exports.isSessionActive(payload))) {
    return res.status(401).json({ message: 'Phiên đăng nhập hết hạn' });
  }
  const user = await userPayload(payload.userId);
  if (!user) return res.status(401).json({ message: 'Tài khoản không tồn tại' });
  res.json({ user });
};

// Đăng xuất = thu hồi phiên này (jti) ngay, không đợi hết 8 giờ. Token cũ (trước bản này, không có jti) chỉ hết hạn tự nhiên.
exports.logout = async (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const payload = exports.decodeToken(token);
  if (payload?.jti && payload.exp) {
    try {
      await exports.revokeSession(payload);
      await db.query(`DELETE FROM revoked_tokens WHERE expires_at < now()`); // dọn phiên đã hết hạn
    } catch (e) { console.error('[logout] revoke', e.message); }
  }
  res.json({ message: 'Đã đăng xuất' });
};

// Tự đổi mật khẩu của CHÍNH MÌNH. Cần đăng nhập (requireAuth đặt ở route), không cần quyền gì —
// đây là cách duy nhất để tài khoản bị must_change_password tự thoát ra.
// Đổi xong tăng token_version → MỌI phiên cũ (kể cả phiên đang gọi) hết hiệu lực ngay: nếu mật khẩu
// mặc định đã bị người khác biết và họ đang có phiên, phiên đó chết theo.
exports.changePassword = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { old_password: oldPw, new_password: newPw } = req.body || {};
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };

    const u = (await client.query(
      `SELECT id, password_hash FROM users WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`,
      [req.userId])).rows[0];
    if (!u) return bail(401, 'Tài khoản không tồn tại');

    if (typeof oldPw !== 'string' || typeof newPw !== 'string') {
      return bail(400, 'Cần nhập mật khẩu hiện tại và mật khẩu mới');
    }
    // Kiểm mật khẩu CŨ trước khi xét mật khẩu mới: không để người lạ mượn phiên dò quy tắc mật khẩu.
    if (!verifyPassword(oldPw, u.password_hash)) return bail(401, 'Mật khẩu hiện tại không đúng');

    const ruleErr = exports.passwordRuleError(newPw);
    if (ruleErr) return bail(400, ruleErr);
    if (newPw === oldPw) return bail(400, 'Mật khẩu mới phải khác mật khẩu hiện tại');

    await client.query(
      `UPDATE users SET password_hash = $2, must_change_password = FALSE,
              token_version = COALESCE(token_version, 0) + 1
        WHERE id = $1`,
      [u.id, hashPassword(newPw)]);
    await client.query('COMMIT');
    res.json({ message: 'Đã đổi mật khẩu. Vui lòng đăng nhập lại.' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[changePassword]', err);
    res.status(500).json({ message: 'Lỗi khi đổi mật khẩu' });
  } finally { client.release(); }
};

// Phiên còn hiệu lực: chưa bị thu hồi (đăng xuất) và đúng phiên bản mật khẩu hiện tại.
// Gộp 1 truy vấn; dùng chung cho /auth/me và middleware requireAuth.
let warnedNoMigration = false;
exports.isSessionActive = async (payload, client = db) => {
  let rows;
  try {
    ({ rows } = await client.query(
      `SELECT u.token_version,
              EXISTS (SELECT 1 FROM revoked_tokens r WHERE r.jti = $2) AS revoked
       FROM users u WHERE u.id = $1`, [payload.userId, payload.jti || '']));
  } catch (e) {
    // Chưa chạy migrate (thiếu cột token_version / bảng revoked_tokens) → không chặn ai, chỉ cảnh báo 1 lần
    if (e.code === '42703' || e.code === '42P01') {
      if (!warnedNoMigration) { warnedNoMigration = true; console.warn('[auth] Chưa migrate token_version/revoked_tokens — thu hồi phiên đang TẮT. Chạy: npm run migrate'); }
      return true;
    }
    throw e;
  }
  if (!rows[0]) return false;
  if (rows[0].revoked) return false;
  return (Number(payload.tv) || 0) === (Number(rows[0].token_version) || 0);
};

exports.hashPassword = hashPassword;
// [HR-MOBILE] Dùng chung cho chấm công bằng tài khoản trên tablet của tổ (kioskController.identifyAccount):
// cùng cách kiểm mật khẩu + cùng bộ đếm sai/khóa với màn đăng nhập.
exports.verifyPassword = verifyPassword;
exports.loginGuard = { checkBruteForce, recordFailedLogin, clearFailedLogin };

// Giải mã + kiểm chữ ký/hạn token → payload { userId, tv, jti, exp } hoặc null
exports.decodeToken = (token) => {
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    return payload && payload.userId && !payload.scope ? payload : null; // mã có scope (máy chung của tổ) không phải phiên đăng nhập
  } catch (err) {
    return null;
  }
};

// Phiên giới hạn của máy chung (scope 'station' | 'worker'): chỉ stationAuth.js nhận, mọi API thường từ chối.
exports.signScoped = (payload, expiresIn) => jwt.sign(payload, JWT_SECRET, { expiresIn });
exports.decodeScoped = (token, scope) => {
  try {
    const p = jwt.verify(token, JWT_SECRET);
    return p && p.userId && p.scope === scope ? p : null;
  } catch { return null; }
};
/** Thu hồi mọi mã mang jti này (đăng xuất, thoát chế độ công nhân). */
exports.revokeSession = (payload) => db.query(
  `INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, to_timestamp($3)) ON CONFLICT (jti) DO NOTHING`,
  [payload.jti, payload.userId || null, payload.exp]);

// Verify token helper (giữ cho tương thích) → userId hoặc null
exports.verifyToken = (token) => exports.decodeToken(token)?.userId || null;

// Tạo tài khoản admin mặc định nếu DB chưa có user nào (kể cả chưa bị xóa)
// conn: cho test chạy trong transaction rồi ROLLBACK (không để lại dữ liệu rác). Mặc định dùng pool.
exports.ensureSeedAdmin = async (conn = db) => {
  try {
    const { rows } = await conn.query(`SELECT COUNT(*)::int AS n FROM users WHERE is_deleted = FALSE`);
    if (rows[0].n > 0) return;
    const role = (await conn.query(`SELECT id FROM roles WHERE is_admin = TRUE LIMIT 1`)).rows[0];
    // must_change_password = TRUE: mật khẩu mặc định có trong mã nguồn public nên BẮT đổi ngay
    // lần đăng nhập đầu (S1-26). Chốt chặn thật nằm ở requireAuth, không chỉ ẩn trên UI.
    await conn.query(
      `INSERT INTO users (username, password_hash, full_name, role_id, must_change_password)
       VALUES ($1,$2,$3,$4,TRUE)`,
      ['admin', hashPassword('admin123'), 'Quản trị viên', role?.id || null]
    );
    console.log('✅ Đã tạo tài khoản mặc định: admin / admin123 — PHẢI đổi mật khẩu ngay khi đăng nhập lần đầu mới dùng được hệ thống');
  } catch (e) { console.error('Seed admin lỗi:', e.message); }
};
