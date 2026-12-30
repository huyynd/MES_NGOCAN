// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
// tests/helpers/fixtures.js — tạo dữ liệu test (role/user/đơn vị/nhân viên) + token đăng nhập.
// Tên trung tính, mã có hậu tố ngẫu nhiên để test chạy lại không đụng nhau.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('../../src/core/db');

const uid = () => crypto.randomBytes(4).toString('hex');

/**
 * Mã chứng từ cho DỮ LIỆU TEST. Luôn có dấu '-' nên KHÔNG BAO GIỜ khớp dạng <tiền tố><chỉ số>
 * mà trigger gen_code_trg của CSDL dùng để tính mã kế tiếp.
 * Tiền tố CSDL đang tự cấp số: PG (phiếu giao) · PTT (phiếu thanh toán) · LSX · DH · KH · SP ·
 * NV · BOM · VT · MC · K · CA · QT. Đừng đặt mã test dạng '<các tiền tố này>' + toàn chữ số.
 * LỖI ĐÃ GẶP: mã test 'PG<8 ký tự hex>' — khi hex tình cờ toàn chữ số thì nó thành mã lớn nhất,
 * phiếu giao do app tạo sau đó bị trùng note_code → lỗi 500 "already exists", test đỏ CHẬP CHỜN.
 */
const testCode = (prefix) => `${prefix}-${uid()}`;

/** Tạo role + user. permissions dạng { hr_config: { view: 'ALLOW', edit: 'ALLOW' } }. Trả { id, token }. */
async function makeUser({ permissions = {}, isAdmin = false } = {}) {
  const s = uid();
  const { rows: [r] } = await db.query(
    `INSERT INTO roles (role_code, name, permissions, is_admin) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`R${s}`, `Role ${s}`, permissions, isAdmin]);
  const { rows: [u] } = await db.query(
    `INSERT INTO users (username, password_hash, full_name, role_id) VALUES ($1, 'x:x', $2, $3) RETURNING id, token_version`,
    [`u_${s}`, `User ${s}`, r.id]);
  const token = jwt.sign({ userId: u.id, tv: u.token_version || 0, jti: crypto.randomUUID() }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { id: u.id, token };
}

async function makeUnit({ kind = 'TO', parentId = null, name } = {}) {
  const s = uid();
  const { rows: [u] } = await db.query(
    `INSERT INTO org_units (code, name, kind, parent_id) VALUES ($1, $2, $3, $4) RETURNING id`,
    [`U${s}`, name || `Đơn vị ${s}`, kind, parentId]);
  return u.id;
}

async function makeEmployee({ orgUnitId = null, name } = {}) {
  const s = uid();
  const { rows: [e] } = await db.query(
    `INSERT INTO employees (employee_code, name, org_unit_id) VALUES ($1, $2, $3) RETURNING id`,
    [`E${s}`, name || `Nhân viên ${s}`, orgUnitId]);
  return e.id;
}

/**
 * fetch JSON có token. Trả { status, body }.
 * Màn có khóa sửa (docs/specs/khoa-sua-dung-chung.md): bài test không tự gửi headers thì được làm như web — bị báo "chưa bấm Sửa"
 * thì vào Sửa → lưu lại → thoát. Bài test chính cơ chế khóa truyền headers (kể cả {}) để thấy đúng câu trả lời gốc.
 */
async function api(base, token, method, path, body, headers) {
  const r = await call(base, token, method, path, body, headers);
  if (headers || r.status !== 409 || !/Hãy bấm Sửa rồi lưu lại/.test(r.body?.message)) return r;
  const parts = path.split('?')[0].split('/');
  for (const p of [parts.join('/'), parts.slice(0, -1).join('/')]) {
    const l = await call(base, token, 'POST', `${p}/edit-lock`);
    if (l.status === 404) continue;
    if (l.status !== 200) return l;
    const h = { 'X-Edit-Lock': l.body.token };
    const saved = await call(base, token, method, path, body, h);
    await call(base, token, 'DELETE', `${p}/edit-lock`, undefined, h);
    return saved;
  }
  return r;
}

async function call(base, token, method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

/** Lưu bảng phân công như màn web: vào Sửa (lấy khóa) → lưu → thoát. */
async function saveTasksLocked(base, token, poId, tasks) {
  const p = `/api/production-orders/${poId}`;
  const l = await api(base, token, 'POST', `${p}/edit-lock`);
  if (l.status !== 200) return l;
  const h = { 'X-Edit-Lock': l.body.token };
  const r = await api(base, token, 'PUT', `${p}/tasks`, { tasks }, h);
  await api(base, token, 'DELETE', `${p}/edit-lock`, undefined, h);
  return r;
}

module.exports = { saveTasksLocked, testCode, makeUser, makeUnit, makeEmployee, api, uid };
