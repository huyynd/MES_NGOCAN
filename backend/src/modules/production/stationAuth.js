// Phiên của MÁY CHUNG CỦA TỔ (docs/specs/may-chung-che-do-cong-nhan.md):
//  - 'station': máy đang ở chế độ công nhân — chỉ xem tên trong tổ, chấm công, kiểm PIN;
//  - 'worker' : công nhân đã nhập đúng PIN — chỉ xem / ghi việc của chính mình.
// Hai loại dùng chung jti: tổ trưởng thoát chế độ là mọi phiên trên máy hết hiệu lực.
const crypto = require('crypto');
const db = require('../../core/db');
const { runWithUser } = require('../../core/requestContext');
const { signScoped, decodeScoped, isSessionActive } = require('../../core/requireAuth');

const STATION_TTL = '30d';
const WORKER_TTL = '2h';
const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

const issueStation = (session, unitId) =>
  signScoped({ scope: 'station', userId: session.userId, tv: session.tv, jti: crypto.randomUUID(), unit: unitId }, STATION_TTL);
const issueWorker = (station, employeeId) =>
  signScoped({ scope: 'worker', userId: station.userId, tv: station.tv, jti: station.jti, unit: station.unit, emp: employeeId }, WORKER_TTL);

/** Middleware: nhận đúng loại phiên; tổ trưởng đã bật máy phải còn hoạt động và còn quản lý tổ đó. */
const stationAuth = (scope) => async (req, res, next) => {
  // code: app phân biệt hết phiên với sai PIN (cùng 401)
  const expired = (message) => res.status(401).json({ code: scope === 'worker' ? 'WORKER_EXPIRED' : 'STATION_EXPIRED', message });
  try {
    const p = decodeScoped(bearer(req), scope);
    if (!p || !(await isSessionActive(p))) return expired(scope === 'worker' ? 'Hết phiên làm việc — hãy bấm tên và nhập lại PIN' : 'Chế độ công nhân đã hết hạn — nhờ tổ trưởng đăng nhập lại');
    const { rows: [u] } = await db.query(
      `SELECT u.id, u.username, u.full_name, o.id AS unit_id, o.name AS unit_name, o.stage
         FROM users u JOIN org_unit_managers m ON m.user_id = u.id JOIN org_units o ON o.id = m.org_unit_id
        WHERE u.id = $1 AND o.id = $2 AND u.is_deleted = FALSE AND u.status = 'Hoạt động'
          AND o.kind = 'TO' AND o.is_deleted = FALSE AND o.status = 'Hoạt động' AND o.stage IS NOT NULL`, [p.userId, p.unit]);
    if (!u) return expired('Máy này không còn thuộc tổ nào — nhờ tổ trưởng đăng nhập lại');
    // Không mang quyền của tổ trưởng: không admin, không quyền ứng dụng, không phải tổ trưởng
    req.user = { id: u.id, username: u.username, full_name: u.full_name, is_admin: false, permissions: {} };
    req.userId = u.id;
    req.station = p;
    req.stationUnit = { id: u.unit_id, name: u.unit_name };
    req.stageScope = { stages: [u.stage], leaderUnitIds: [] };
    let name = u.full_name || u.username;
    if (scope === 'worker') {
      const { rows: [e] } = await db.query(
        `SELECT id, name FROM employees WHERE id = $1 AND org_unit_id = $2 AND is_deleted = FALSE AND status = 'Hoạt động'`, [p.emp, p.unit]);
      if (!e) return expired('Bạn không còn trong tổ này — hãy báo tổ trưởng');
      req.stationWorker = e;
      name = `${e.name.trim()} (máy chung ${u.unit_name})`; // sổ kho ghi đúng người đã nhập PIN
    }
    return runWithUser({ id: u.id, name }, next);
  } catch (err) { return next(err); }
};

module.exports = { stationAuth, issueStation, issueWorker, bearer };
