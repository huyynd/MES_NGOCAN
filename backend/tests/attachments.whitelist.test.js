// P2-17 — CHỈ NHẬN LOẠI TỆP ĐÍNH KÈM AN TOÀN; loại không xem trực tiếp được thì TẢI VỀ.
//
// Tài liệu sản phẩm lưu dạng chuỗi `data:<loại>;base64,…`, web mở trong iframe. Trước đây nhận MỌI
// loại → tải lên một tệp HTML / SVG (có thể chứa script) là được lưu và mở ra trong app.
// Hai chỗ khai loại tệp — trường content_type VÀ loại nằm trong chuỗi data: — đều do phía gửi điền,
// nên phải kiểm CẢ HAI và chúng phải khớp nhau.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, prodId;
before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  prodId = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, 'SP tài liệu', 'Thành phẩm', '["Thành phẩm"]', 'KG') RETURNING id`, [testCode('PA')])).rows[0].id;
});
after(async () => { await srv.close(); await db.pool.end(); });

const b64 = (s) => Buffer.from(s).toString('base64');
const tai = (content_type, data, name = 'tep') => api(srv.base, admin.token, 'POST', `/api/products/${prodId}/attachments`, { name, content_type, data });
const dem = async () => Number((await db.query(`SELECT COUNT(*) FROM product_attachments WHERE product_id = $1`, [prodId])).rows[0].count);

test('Tải lên HTML → 400, không lưu (nghiệm thu lộ trình)', async () => {
  const truoc = await dem();
  const r = await tai('text/html', `data:text/html;base64,${b64('<script>alert(1)</script>')}`, 'x.html');
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await dem(), truoc, 'bị chặn mà vẫn lưu');
});

test('SVG (ảnh nhưng có thể chứa script) → 400', async () => {
  const r = await tai('image/svg+xml', `data:image/svg+xml;base64,${b64('<svg onload="alert(1)"/>')}`, 'x.svg');
  assert.equal(r.status, 400);
});

test('Khai content_type là ảnh nhưng RUỘT chuỗi data: là HTML → 400 (không tin trường content_type)', async () => {
  const r = await tai('image/png', `data:text/html;base64,${b64('<script>alert(1)</script>')}`, 'gia.png');
  assert.equal(r.status, 400, 'chỉ kiểm trường content_type là lọt');
});

test('data không phải chuỗi data:<loại>;base64,… → 400', async () => {
  assert.equal((await tai('image/png', 'javascript:alert(1)')).status, 400);
  assert.equal((await tai('image/png', `data:image/png,${'x'}`)).status, 400, 'thiếu ;base64');
});

test('Loại hợp lệ vẫn tải lên được: PNG, JPEG, PDF, Excel, Word', async () => {
  for (const t of ['image/png', 'image/jpeg', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) {
    const r = await tai(t, `data:${t};base64,${b64('noi dung')}`);
    assert.equal(r.status, 201, `${t} bị chặn oan: ${JSON.stringify(r.body)}`);
  }
});

test('Lấy tệp: máy chủ báo tệp nào XEM TRỰC TIẾP được (inline_ok) — ảnh/PDF thì được, Excel thì tải về', async () => {
  const png = (await tai('image/png', `data:image/png;base64,${b64('a')}`)).body.id;
  const xlsx = (await tai('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64('a')}`)).body.id;
  const lay = (id) => api(srv.base, admin.token, 'GET', `/api/products/${prodId}/attachments/${id}/file`);
  assert.equal((await lay(png)).body.inline_ok, true);
  assert.equal((await lay(xlsx)).body.inline_ok, false);
});

test('Dữ liệu CŨ đã lỡ lưu HTML (trước bản này) → inline_ok = false: web tải về, KHÔNG mở ra', async () => {
  const id = (await db.query(
    `INSERT INTO product_attachments (product_id, name, content_type, is_image, data) VALUES ($1, 'cu.html', 'text/html', FALSE, $2) RETURNING id`,
    [prodId, `data:text/html;base64,${b64('<script>alert(1)</script>')}`])).rows[0].id;
  const r = await api(srv.base, admin.token, 'GET', `/api/products/${prodId}/attachments/${id}/file`);
  assert.equal(r.status, 200);
  assert.equal(r.body.inline_ok, false, 'tệp HTML cũ vẫn được mở trực tiếp');
});

test('Tệp cũ khai content_type ảnh nhưng ruột HTML → inline_ok = false (xét theo RUỘT chuỗi data:)', async () => {
  const id = (await db.query(
    `INSERT INTO product_attachments (product_id, name, content_type, is_image, data) VALUES ($1, 'gia.png', 'image/png', TRUE, $2) RETURNING id`,
    [prodId, `data:text/html;base64,${b64('<b>x</b>')}`])).rows[0].id;
  const r = await api(srv.base, admin.token, 'GET', `/api/products/${prodId}/attachments/${id}/file`);
  assert.equal(r.body.inline_ok, false);
});
