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

/** fetch JSON có token. Trả { status, body }. */
async function api(base, token, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

module.exports = { testCode, makeUser, makeUnit, makeEmployee, api, uid };
