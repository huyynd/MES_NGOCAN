// backend/middleware/requireAuth.js — xác thực Bearer token cho mọi request
const auth = require('../modules/auth/authController');
const { decodeToken, isSessionActive } = auth;
const { calculateEffectivePermissions } = require('../modules/auth/roleController');
const db = require('./db');
const { runWithUser, userName } = require('./requestContext');

const CHANGE_PASSWORD_PATH = '/api/auth/change-password';
/** Request này có đúng là route tự đổi mật khẩu? (so trên đường dẫn đầy đủ, bỏ query) */
function isPasswordChangeRoute(req) {
  return req.method === 'POST'
    && String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '') === CHANGE_PASSWORD_PATH;
}

// Chưa chạy migrate (thiếu cột must_change_password) thì KHÔNG để mọi request lỗi 500 — bỏ chốt
// chặn và cảnh báo 1 lần, giống cách token_version/revoked_tokens đang làm ở authController.
let warnedNoMustChange = false;
const USER_SQL = (extra) => `
  SELECT u.id, u.username, u.full_name, u.status, u.team, u.linked_worker,
         COALESCE(u.permissions, '{}'::jsonb) AS user_permissions,
         ${extra}
         r.id AS role_id, r.name AS role_name,
         COALESCE(r.is_admin, FALSE) AS is_admin,
         -- P2-15: "dấu phiên bản" của bảng roles, lấy KÈM câu này (không thêm lượt gọi CSDL).
         -- md5 trên (id, updated_at, is_deleted) của MỌI dòng — mọi thay đổi đã commit (sửa, thêm,
         -- xóa mềm/cứng, ở BẤT KỲ tiến trình nào) đều đổi dấu. Không dùng max(updated_at): hai giao
         -- dịch chồng nhau có thể commit lệch thứ tự thời gian. updated_at do trigger trg_roles_updated lo.
         (SELECT md5(COALESCE(string_agg(r2.id::text || '|' || r2.updated_at::text || '|' || r2.is_deleted::text,
                                         ',' ORDER BY r2.id), '')) FROM roles r2) AS roles_version
   FROM users u LEFT JOIN roles r ON r.id = u.role_id
   WHERE u.id = $1 AND u.is_deleted = FALSE AND u.status = 'Hoạt động'`;
async function fetchUser(userId) {
  try {
    return await db.query(USER_SQL('COALESCE(u.must_change_password, FALSE) AS must_change_password,'), [userId]);
  } catch (e) {
    if (e.code !== '42703') throw e;
    if (!warnedNoMustChange) {
      warnedNoMustChange = true;
      console.warn('[auth] Chưa migrate must_change_password — chốt bắt đổi mật khẩu đang TẮT. Chạy: npm run migrate');
    }
    return await db.query(USER_SQL(''), [userId]);
  }
}

/**
 * P2-15 — CACHE quyền hiệu lực theo role_id, gắn với "dấu phiên bản" của bảng roles.
 * Dấu đổi → bỏ HẾT cache (vai trò kế thừa nhau: sửa cha thì con cũng đổi) rồi tính lại.
 * KHÔNG dùng kiểu "xóa cache khi lưu quyền": cache nằm trong bộ nhớ TỪNG tiến trình — PRD chạy nhiều
 * tiến trình thì thu hồi quyền ở tiến trình này, tiến trình khác vẫn cho dùng quyền cũ.
 * Bản trong cache không bao giờ bị sửa: phía dưới luôn sao chép trước khi trộn quyền riêng của user.
 * Không có dấu (vd đường chạy cũ) → tính thẳng, không cache.
 */
let permCache = { version: null, byRole: new Map() };
let permComputed = 0;   // đếm số lần thật sự tính — cho test
async function rolePermsCached(roleId, version) {
  if (!version) { permComputed++; return calculateEffectivePermissions(roleId); }
  if (permCache.version !== version) permCache = { version, byRole: new Map() };
  const hit = permCache.byRole.get(roleId);
  if (hit) return hit;
  permComputed++;
  const perms = await calculateEffectivePermissions(roleId);
  // Chỉ lưu nếu trong lúc tính, cache chưa bị thay bởi phiên bản khác (request song song thấy dấu mới hơn).
  if (permCache.version === version) permCache.byRole.set(roleId, perms);
  return perms;
}

/**
 * Middleware xác thực phiên đăng nhập.
 * Gắn req.userId và req.user vào request nếu token hợp lệ.
 * Trả 401 nếu thiếu/sai/hết hạn token.
 */
module.exports = async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ message: 'Cần đăng nhập để thực hiện thao tác này' });

  const payload = decodeToken(token);
  if (!payload) return res.status(401).json({ message: 'Phiên đăng nhập hết hạn, vui lòng đăng nhập lại' });
  const userId = payload.userId;

  try {
    // Phiên đã đăng xuất / tài khoản đã đổi mật khẩu → hết hiệu lực ngay
    if (!(await isSessionActive(payload))) {
      return res.status(401).json({ message: 'Phiên đăng nhập đã kết thúc, vui lòng đăng nhập lại' });
    }
    const { rows } = await fetchUser(userId);
    if (!rows[0]) return res.status(401).json({ message: 'Tài khoản không tồn tại hoặc đã bị vô hiệu hóa' });

    req.userId = userId;
    req.user   = rows[0];

    // S1-26 — Bắt đổi mật khẩu lần đầu. Chốt ở ĐÂY (backend) nên áp cho MỌI route đi qua
    // requireAuth, kể cả route thêm sau này; không thể lách bằng cách gọi API trực tiếp.
    // Miễn trừ duy nhất: chính route đổi mật khẩu — nếu chặn cả nó thì tài khoản bị khóa chết.
    // (/auth/me và /auth/logout là route công khai, không đi qua requireAuth, nên vẫn gọi được.)
    if (req.user.must_change_password && !isPasswordChangeRoute(req)) {
      return res.status(403).json({
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Bạn phải đổi mật khẩu trước khi sử dụng hệ thống',
      });
    }
    
    // Tính quyền hiệu lực (kế thừa từ role cha) — P2-15: lấy từ cache nếu bảng roles chưa đổi.
    let rolePerms = {};
    if (req.user.role_id) {
      rolePerms = await rolePermsCached(req.user.role_id, req.user.roles_version);
    }
    delete req.user.roles_version;   // chỉ dùng cho cache, không để lọt sang chỗ khác

    // Merge quyền riêng của user (ghi đè/bổ sung lên quyền của role)
    const customPerms = req.user.user_permissions || {};
    const merged = JSON.parse(JSON.stringify(rolePerms));
    
    Object.keys(customPerms).forEach(mod => {
      if (!merged[mod]) merged[mod] = {};
      Object.keys(customPerms[mod]).forEach(act => {
        merged[mod][act] = customPerms[mod][act];
      });
    });
    
    req.user.permissions = merged;
    // K-16: phần còn lại của request chạy trong ngữ cảnh user → sổ cái kho ghi được người thực hiện
    runWithUser({ id: req.user.id, name: userName(req.user) }, next);
  } catch (err) {
    console.error('[requireAuth]', err);
    res.status(500).json({ message: 'Lỗi xác thực, vui lòng thử lại' });
  }
};

/**
 * Middleware phân quyền (RBAC).
 * Cần đặt sau requireAuth.
 * Kiểm tra xem user có phải admin, hoặc có quyền được cấu hình không.
 */
module.exports.requirePerm = (permString) => {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Chưa xác thực' });
    if (req.user.is_admin) return next();
    
    // permString format: "module:action" e.g., "engineering:edit" or "products:edit"
    // Backward compatibility: map old string to new apps if needed
    let moduleKey = permString;
    let action = 'view';
    
    if (permString.includes(':')) {
      const parts = permString.split(':');
      moduleKey = parts[0];
      action = parts[1];
    }
    
    // Map old backend perm strings to new frontend app keys
    const appMap = {
      'engineering': ['products', 'bom', 'process'],
      'sales':       ['orders', 'deliveries'],
      'production':  ['production', 'planning', 'workschedule', 'work_schedules', 'execution', 'orderstatus', 'prod_output'],
      'inventory':   ['inventory', 'inv_inbound', 'inv_outbound', 'inv_transfer', 'inv_adjust'],
      'trace':       ['qrscan', 'trace_lot'],
      'reports':     ['reports', 'rep_inv'],
      // Danh mục: mỗi module có key riêng; 'sys' map toàn bộ danh mục
      'sys':         ['md_machines', 'md_employees', 'md_shifts', 'md_warehouses', 'md_locations', 'md_customers', 'md_roles', 'masterdata'],
      // Alias trực tiếp (khi backend dùng key cụ thể)
      'md_machines':  ['md_machines'],
      'md_employees': ['md_employees'],
      'md_shifts':    ['md_shifts'],
      'md_warehouses':['md_warehouses'],
      'md_locations': ['md_locations'],
      'md_customers': ['md_customers'],
      'md_roles':     ['md_roles'],
    };
    
    const possibleModules = appMap[moduleKey] || [moduleKey];
    
    let hasPerm = false;
    for (const mod of possibleModules) {
       const modPerms = req.user.permissions && req.user.permissions[mod];
       if (modPerms) {
           // New format: modPerms[action] is an object { status: 'ALLOW', scope: '...' }
           // Intermediate format: modPerms[action] is 'ALLOW', 'DENY', 'INHERIT'
           // Old format: modPerms[action] is boolean true/false
           const pval = modPerms[action];
           if (pval) {
             if (typeof pval === 'object' && pval.status === 'ALLOW') {
               hasPerm = true;
               break;
             } else if (pval === 'ALLOW' || pval === true) {
               hasPerm = true;
               break;
             }
           }
       }
    }
    // Backward comp fallback: if user has literal permission
    if (!hasPerm && req.user.permissions && req.user.permissions[permString] === true) {
       hasPerm = true;
    }

    if (hasPerm) return next();
    res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này' });
  };
};

/**
 * Có quyền `action` trên đúng app key của web (vd 'md_customers', 'orders') không — cùng cách
 * frontend `can(app, action)` trong src/perm.jsx (admin luôn có; 'ALLOW' | true | {status:'ALLOW'}).
 */
function hasAppPerm(req, app, action) {
  if (req.user?.is_admin) return true;
  const v = req.user?.permissions?.[app]?.[action];
  return v === 'ALLOW' || v === true || v?.status === 'ALLOW';
}
module.exports.hasAppPerm = hasAppPerm;

/**
 * Middleware: cho qua nếu có ÍT NHẤT MỘT cặp [app, action]. Dùng app key của web (khớp menu / nút).
 * vd requireAnyPerm(['orders', 'view'], ['deliveries', 'view'])
 */
module.exports.requireAnyPerm = (...pairs) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ message: 'Chưa xác thực' });
  if (pairs.some(([app, action]) => hasAppPerm(req, app, action))) return next();
  res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này' });
};

// Mật khẩu / PIN và phiên riêng (tablet chấm công, máy chung của tổ): module khác lấy qua cửa này, không gọi thẳng module auth.
for (const k of ['hashPassword', 'verifyPassword', 'loginGuard', 'decodeToken', 'isSessionActive', 'signScoped', 'decodeScoped', 'revokeSession']) {
  module.exports[k] = auth[k];
}

/** CHỈ DÙNG TRONG TEST (P2-15): số lần thật sự tính quyền + phiên bản cache hiện tại. */
module.exports._permCacheStats = () => ({ computed: permComputed, version: permCache.version, roles: permCache.byRole.size });
