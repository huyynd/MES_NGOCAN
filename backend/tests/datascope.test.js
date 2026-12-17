// S1-15 (docs/specs/01-execution-roadmap.md) — PHẠM VI DỮ LIỆU (ai thấy dữ liệu nhà máy / kho nào).
//
// MỤC ĐÍCH KHÁC CÁC FILE TEST KHÁC: ở đây ghi lại HÀNH VI HIỆN TẠI, kể cả những chỗ đang THOÁNG,
// chứ không phải hành vi mong muốn. Audit 06 chấm 2 điểm:
//   • B1 — phạm vi dữ liệu chỉ được áp ở 6 chỗ gọi, các màn khác xem được hết.
//   • B2 — "mở khi thiếu cấu hình": chọn FACTORY/WAREHOUSE mà bỏ trống giá trị, hoặc chọn CUSTOM,
//          thì trả về 1=1 (thấy tất cả) thay vì chặn.
// CẬP NHẬT 2026-12-05 — Q1 ĐÃ CHỐT: "có chặn theo phạm vi; CHƯA CẤU HÌNH thì CHO QUA (thấy hết)".
//   • B2 (mở khi thiếu cấu hình) → GIỮ NGUYÊN, đây là quyết định, không phải nợ kỹ thuật.
//   • B1 (phạm vi chỉ áp ở 6 chỗ) → vẫn là nợ, sẽ siết ở S1-21 (chờ 1 câu chốt: lệnh CHƯA gán nhà
//     máy thì người có phạm vi có thấy không).
//   • S1-20 đã làm phần an toàn SQL: giá trị đi qua THAM SỐ, không ghép chuỗi (luật 4).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { getDataScope } = require('../src/core/dataScope');
const { vnToday } = require('../src/core/lib/dates');

// Q1 ĐÃ CHỐT 2026-12-05: "chưa cấu hình thì CHO QUA (thấy hết)". Các kỳ vọng B2 dưới đây KHÔNG
// phải nợ kỹ thuật — chúng là quyết định của chủ dự án. Lộ trình S1-20 bản cũ ghi "mặc định chặn
// (1=0)" là NGƯỢC lại; đừng siết theo lộ trình mà chưa hỏi. Chi tiết: D9... xem docs/audit §Q1 và
// docs/ai/plans/2026-12-05-q1-pham-vi-du-lieu.md §1.
const DA_CHOT_CHO_QUA = ' — kỳ vọng này LÀ quyết định Q1 (cho qua khi chưa cấu hình), không phải nợ kỹ thuật. Nếu đỏ: ai đó đã siết thành chặn, phải hỏi chủ dự án trước.';

// req giả: chỉ cần req.user như requireAuth dựng ra.
const reqOf = (permissions, is_admin = false) => ({ user: { id: 'u', is_admin, permissions } });
const scope = (permissions, opts = {}) =>
  getDataScope(reqOf(permissions), 'production', 'view', { factoryCol: 'po.assigned_team', ...opts });

// ───────────────────── Phần 1: hàm getDataScope (thuần, không cần CSDL) ─────────────────────

test('Chưa đăng nhập hoặc không có quyền → chặn hết (1=0)', () => {
  assert.equal(getDataScope({}, 'production', 'view'), '1=0', 'không có user phải chặn');
  assert.equal(scope({}), '1=0', 'không có quyền module phải chặn');
  assert.equal(scope({ production: {} }), '1=0', 'có module nhưng không có hành động phải chặn');
  assert.equal(scope({ production: { view: false } }), '1=0');
  assert.equal(scope({ production: { edit: 'ALLOW' } }), '1=0', 'quyền hành động KHÁC không mở được view');
});

test('Admin và quyền toàn phần → thấy tất cả (1=1)', () => {
  assert.equal(getDataScope(reqOf({}, true), 'production', 'view'), '1=1', 'admin thấy tất cả');
  assert.equal(scope({ production: { view: 'ALLOW' } }), '1=1');
  assert.equal(scope({ production: { view: true } }), '1=1', 'dữ liệu boolean cũ = toàn quyền');
  assert.equal(scope({ production: { view: { status: 'ALLOW' } } }), '1=1', 'không ghi scope = ALL');
  assert.equal(scope({ production: { view: { status: 'ALLOW', scope: 'ALL' } } }), '1=1');
});

test('Phạm vi theo nhà máy / kho → ra đúng điều kiện SQL (dạng tham số)', () => {
  const pf = [];
  assert.equal(
    getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: 'Nhà máy thổi' } } }),
      'production', 'view', { factoryCol: 'po.assigned_team', params: pf }),
    `(po.assigned_team = $1 OR NULLIF(po.assigned_team, '') IS NULL)`);  // S1-21: kèm nhánh chưa gán
  assert.deepEqual(pf, ['Nhà máy thổi']);

  const pw = [];
  assert.equal(
    getDataScope(reqOf({ inventory: { view: { status: 'ALLOW', scope: 'WAREHOUSE', scopeValue: 'Kho NVL' } } }),
      'inventory', 'view', { warehouseCol: 'w.name', params: pw }),
    'w.name = $1');  // KHÔNG có nhánh "chưa gán": câu hỏi cho KHO chưa được chốt, xem dataScope.js
  assert.deepEqual(pw, ['Kho NVL']);
});

// Test cũ "Dấu nháy trong tên nhà máy được nhân đôi" ĐÃ BỎ, cố ý: nó khóa hành vi tự nhân đôi dấu
// nháy rồi ghép vào chuỗi SQL — chính cái mà S1-20 (Q1, 2026-12-05) đã bỏ để dùng tham số. Việc
// chống chèn SQL giờ do driver pg lo, và được khóa bởi 2 test S1-20 bên dưới ("dấu nháy KHÔNG còn
// bị nhân đôi" + "câu chèn SQL kinh điển nằm trọn trong tham số"). Không khôi phục test này.

test('Thiếu params mà phạm vi cần giá trị → NÉM LỖI, không lặng lẽ sinh SQL sai', () => {
  assert.throws(
    () => getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: 'NM A' } } }),
      'production', 'view', { factoryCol: 'po.assigned_team' }),   // cố tình không truyền params
    /BẮT BUỘC truyền config\.params/,
    'quên truyền params phải lỗi ngay, vì SQL sinh ra sẽ sai âm thầm');
});

test('Q1 (B2): chọn phạm vi mà bỏ trống giá trị → MỞ HẾT (chủ dự án chốt: cho qua)', () => {
  for (const sc of ['FACTORY', 'WAREHOUSE']) {
    for (const val of [undefined, null, '']) {
      assert.equal(scope({ production: { view: { status: 'ALLOW', scope: sc, scopeValue: val } } }), '1=1',
        `scope ${sc} + scopeValue ${JSON.stringify(val)} đang trả 1=1${DA_CHOT_CHO_QUA}`);
    }
  }
});

test('Q1 (B2): phạm vi CUSTOM chưa làm → MỞ HẾT (chủ dự án chốt: cho qua)', () => {
  assert.equal(scope({ production: { view: { status: 'ALLOW', scope: 'CUSTOM', scopeValue: 'bất kỳ' } } }), '1=1',
    `CUSTOM đang trả 1=1${DA_CHOT_CHO_QUA}`);
});

test('Trạng thái quyền khác ALLOW, hoặc scope lạ → chặn', () => {
  assert.equal(scope({ production: { view: { status: 'DENY' } } }), '1=0');
  assert.equal(scope({ production: { view: { status: 'ALLOW', scope: 'KHONG_CO_THAT' } } }), '1=0',
    'scope không biết thì phải chặn, không được mở');
});

// ───────── S1-20 (Q1 chốt 2026-12-05): giá trị đi qua THAM SỐ, không ghép vào chuỗi SQL ─────────
// Luật 4: SQL luôn dùng tham số ($1, $2), không nối chuỗi. Trước bản này dataScope.js tự nhân đôi
// dấu nháy rồi ghép vào chuỗi — tự viết lại việc của driver pg, và 9 câu truy vấn nhúng chuỗi từ
// MỘT hàm, sai một lần là sai cả 9 chỗ.
// Cách gọi mới: truyền mảng params của chính câu truy vấn, hàm tự push giá trị và trả $n đúng vị
// trí. KHÔNG bắt chỗ gọi tự tính offset — tính offset bằng tay là đúng loại lỗi đã mắc ở D7.

test('S1-20: giá trị nhà máy đi qua THAM SỐ, không nhúng vào chuỗi SQL', () => {
  const params = [];
  const sql = getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: 'Nhà máy thổi' } } }),
    'production', 'view', { factoryCol: 'po.assigned_team', params });
  // S1-21 thêm nhánh "lệnh chưa gán nhà máy cũng thấy" → SQL là (cột = $1 OR NULLIF(cột,'') IS NULL).
  assert.equal(sql, `(po.assigned_team = $1 OR NULLIF(po.assigned_team, '') IS NULL)`,
    `sql phải dùng tham số + nhánh chưa gán, đang là: ${sql}`);
  assert.deepEqual(params, ['Nhà máy thổi'], 'giá trị phải nằm trong params');
  assert.ok(!/= *'/.test(sql), 'giá trị không được nhúng vào chuỗi');
});

test('S1-20: $n đánh đúng vị trí khi câu truy vấn ĐÃ có tham số trước đó', () => {
  const params = ['abc', 42];               // câu truy vấn đã dùng $1, $2
  const sql = getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: 'NM A' } } }),
    'production', 'view', { factoryCol: 'po.assigned_team', params });
  assert.ok(sql.includes('$3') && !sql.includes('$1'), `phải là $3, không phải $1 — đang là: ${sql}`);
  assert.deepEqual(params, ['abc', 42, 'NM A']);
});

test('S1-20: kho cũng đi qua tham số', () => {
  const params = [];
  const sql = getDataScope(reqOf({ inventory: { view: { status: 'ALLOW', scope: 'WAREHOUSE', scopeValue: 'Kho NVL' } } }),
    'inventory', 'view', { warehouseCol: 'w.name', params });
  assert.equal(sql, 'w.name = $1');
  assert.deepEqual(params, ['Kho NVL']);
});

test('S1-20: dấu nháy KHÔNG còn bị nhân đôi — driver lo việc đó', () => {
  const params = [];
  const sql = getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: "Nhà máy O'Brien" } } }),
    'production', 'view', { factoryCol: 'po.assigned_team', params });
  assert.ok(sql.includes('$1'), 'phải dùng tham số');
  assert.ok(!sql.includes("O'Brien"), 'giá trị KHÔNG được xuất hiện trong chuỗi SQL');
  assert.deepEqual(params, ["Nhà máy O'Brien"], 'giá trị phải NGUYÊN VĂN trong params, không nhân đôi nháy');
});

test('S1-20: câu chèn SQL kinh điển nằm trọn trong tham số, không thành điều kiện', () => {
  const params = [];
  const sql = getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: "x' OR '1'='1" } } }),
    'production', 'view', { factoryCol: 'po.assigned_team', params });
  assert.ok(sql.includes('$1'), 'phải dùng tham số');
  assert.ok(!sql.includes("OR '1'"), `câu chèn KHÔNG được lọt vào SQL, đang là: ${sql}`);
  assert.deepEqual(params, ["x' OR '1'='1"]);
});

test('S1-20: các nhánh 1=1 / 1=0 KHÔNG thêm tham số nào', () => {
  for (const perms of [
    {},                                                                   // không quyền  → 1=0
    { production: { view: 'ALLOW' } },                                    // toàn quyền   → 1=1
    { production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: '' } } },  // bỏ trống → 1=1 (Q1: cho qua)
    { production: { view: { status: 'ALLOW', scope: 'CUSTOM' } } },       // CUSTOM       → 1=1 (Q1: cho qua)
    { production: { view: { status: 'DENY' } } },                         // bị từ chối   → 1=0
  ]) {
    const params = [];
    const sql = getDataScope(reqOf(perms), 'production', 'view', { factoryCol: 'po.assigned_team', params });
    assert.ok(sql === '1=1' || sql === '1=0', `phải là 1=1 hoặc 1=0, đang là ${sql}`);
    assert.deepEqual(params, [], `nhánh ${sql} không được thêm tham số`);
  }
});

test('S1-20: không còn escapeSql trong dataScope.js (nghiệm thu roadmap)', () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/core/dataScope.js'), 'utf8');
  assert.ok(!src.includes('escapeSql'), 'escapeSql phải bị xóa — driver pg lo việc thoát giá trị');
  assert.ok(!/=s*'${/.test(src), 'không được ghép giá trị vào chuỗi SQL');
});

// ───────────────────── Phần 2: áp vào API thật ─────────────────────

let srv, boss, factoryUser, kh;
const TEAM_A = 'Nhà máy A (test scope)';
const TEAM_B = 'Nhà máy B (test scope)';
let poA, poB;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  const s = uid();
  kh = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KD'), `KH scope ${s}`])).rows[0].id;
  const prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, $2, 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`,
    [testCode('SD'), `SP scope ${s}`])).rows[0].id;
  const mkPo = async (team) => (await db.query(
    `INSERT INTO production_orders (order_code, product_id, quantity, unit, status, assigned_team, customer_id)
     VALUES ($1, $2, 100, 'KG', 'Đang sản xuất', $3, $4) RETURNING id, order_code`,
    [testCode('LS'), prod, team, kh])).rows[0];
  poA = await mkPo(TEAM_A);
  poB = await mkPo(TEAM_B);

  boss = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', close_period: 'ALLOW' } } });
  factoryUser = await makeUser({ permissions: {
    production: {
      view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: TEAM_A },
      edit: 'ALLOW', close_period: 'ALLOW',
    },
  } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, path) => api(srv.base, who.token, 'GET', path);
const codesIn = (body) => new Set((body.data || []).map((r) => r.order_code));

test('Danh sách lệnh sản xuất CÓ áp phạm vi: chỉ thấy lệnh của nhà máy mình', async () => {
  const all = await call(boss, '/api/production-orders');
  assert.equal(all.status, 200, JSON.stringify(all.body).slice(0, 200));
  const seenAll = codesIn(all.body);
  assert.ok(seenAll.has(poA.order_code) && seenAll.has(poB.order_code), 'người toàn quyền phải thấy cả 2');

  const mine = await call(factoryUser, '/api/production-orders');
  assert.equal(mine.status, 200);
  const seen = codesIn(mine.body);
  assert.ok(seen.has(poA.order_code), 'phải thấy lệnh nhà máy mình');
  assert.ok(!seen.has(poB.order_code), 'KHÔNG được thấy lệnh nhà máy khác');
});

test('Danh sách chốt lệnh cuối tháng CÓ áp phạm vi', async () => {
  // Mở khoảng ngày chốt để API trả danh sách
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb(1))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const r = await call(factoryUser, '/api/production/closing/orders');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const seen = codesIn(r.body);
  assert.ok(!seen.has(poB.order_code), 'danh sách chốt KHÔNG được lọt lệnh nhà máy khác');
});

// B1 ĐÃ SIẾT (S1-21, 2026-12-05). Test cũ khóa hiện trạng "chi tiết lệnh KHÔNG áp phạm vi — xem
// được lệnh nhà máy khác"; kỳ vọng đã ĐẢO: giờ phải 404. Lý do ghi ở D10 + nghiệm thu roadmap
// S1-21 ("phạm vi A gọi id B → 404"). KHÔNG khôi phục kỳ vọng 200.
test('B1 đã siết: CHI TIẾT một lệnh CÓ áp phạm vi — lệnh nhà máy khác → 404', async () => {
  const r = await call(factoryUser, `/api/production-orders/${poB.id}`);
  assert.equal(r.status, 404, `chi tiết lệnh phải áp phạm vi (S1-21), đang là ${r.status}`);
  assert.ok(!JSON.stringify(r.body).includes(poB.order_code),
    'câu trả lời không được để lộ mã lệnh ngoài phạm vi');
});

test('Phạm vi dữ liệu KHÔNG thay cho chốt quyền: không có quyền xem thì chặn hẳn', async () => {
  const nobody = await makeUser({ permissions: {} });
  const r = await call(nobody, '/api/production-orders');
  // Không có quyền → getDataScope trả 1=0 → danh sách rỗng (hoặc bị chặn hẳn ở route)
  if (r.status === 200) {
    assert.deepEqual(r.body.data, [], 'không có quyền thì danh sách phải rỗng');
  } else {
    assert.ok([401, 403].includes(r.status), `phải 403 hoặc danh sách rỗng, đang là ${r.status}`);
  }
});

test('Bỏ trống giá trị nhà máy trên API → thấy HẾT (cùng hiện trạng B2)', async () => {
  const loose = await makeUser({ permissions: {
    production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: '' }, edit: 'ALLOW' },
  } });
  const seen = codesIn((await call(loose, '/api/production-orders')).body);
  assert.ok(seen.has(poA.order_code) && seen.has(poB.order_code),
    `chọn phạm vi nhà máy mà bỏ trống giá trị đang cho thấy hết${DA_CHOT_CHO_QUA}`);
});

// ───────── S1-20: LƯỚI CHẶN cho 6 chỗ gọi KHÔNG có test trước đây ─────────
// S1-20 sửa thứ tự tham số ở 9 câu truy vấn. Trước bản này chỉ 2 chỗ (danh sách lệnh, danh sách
// chốt) có test phạm vi; 6 chỗ còn lại (tồn kho gộp, lịch sử kho, phiếu xuất, chi tiết tồn, báo
// cáo sản lượng) KHÔNG có lưới nào — đánh lệch $n thì hoặc lỗi SQL, hoặc tệ hơn là LỌC SAI mà
// vẫn trả 200. Các test dưới đây khóa đúng chỗ đó.

let whUser, whA, whB, prodInv;

before(async () => {
  // Hai kho khác nhau, mỗi kho một dòng tồn → người có phạm vi kho A chỉ được thấy kho A.
  const s2 = uid();
  const mkWh = async (ten) => {
    const w = (await db.query(`INSERT INTO warehouses (warehouse_code, name, warehouse_type) VALUES ($1, $2, 'NVL') RETURNING id, name`,
      [testCode('WS'), ten])).rows[0];
    const loc = (await db.query(`INSERT INTO locations (warehouse_id, location_code, name) VALUES ($1, $2, $3) RETURNING id`,
      [w.id, testCode('LS'), `VT ${ten}`])).rows[0].id;
    return { ...w, loc };
  };
  whA = await mkWh(`Kho A scope ${s2}`);
  whB = await mkWh(`Kho B scope ${s2}`);
  prodInv = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, $2, 'Nguyên vật liệu', '["Nguyên vật liệu"]', 'KG') RETURNING id`,
    [testCode('PS'), `NVL scope ${s2}`])).rows[0].id;
  for (const w of [whA, whB]) {
    await db.query(`INSERT INTO inventory_stock (product_id, location_id, quantity, unit, spec_key, lot_code)
      VALUES ($1, $2, 50, 'KG', '||||', $3)`, [prodInv, w.loc, `LOT-${w.name.slice(-6)}`]);
    await db.query(`INSERT INTO inventory_transactions (product_id, location_id, trx_type, quantity, unit, ref_code)
      VALUES ($1, $2, 'Nhập', 50, 'KG', $3)`, [prodInv, w.loc, `REF-${w.name.slice(-6)}`]);
  }
  whUser = await makeUser({ permissions: {
    inventory: { view: { status: 'ALLOW', scope: 'WAREHOUSE', scopeValue: whA.name } },
  } });
});

const whNames = (rows, key) => new Set((rows || []).map((r) => r[key]).filter(Boolean));

test('S1-20: tồn kho gộp (/api/inventory) lọc đúng kho trong phạm vi', async () => {
  const r = await call(whUser, '/api/inventory');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const seen = whNames(r.body.data, 'warehouse_name');
  assert.ok(seen.has(whA.name), `phải thấy ${whA.name}, đang thấy: ${[...seen].join(' | ')}`);
  assert.ok(!seen.has(whB.name), 'KHÔNG được thấy kho ngoài phạm vi');
});

test('S1-20: tồn kho gộp + bộ lọc q (có tham số trước) vẫn lọc đúng kho — khóa thứ tự $n', async () => {
  // Bộ lọc q push $1,$2… TRƯỚC điều kiện phạm vi: nếu $n của phạm vi bị lệch thì test này đỏ.
  const r = await call(whUser, `/api/inventory?q=${encodeURIComponent('NVL scope')}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const seen = whNames(r.body.data, 'warehouse_name');
  // PHẢI kiểm cả hai chiều: chỉ kiểm "không thấy B" thì kết quả RỖNG cũng thỏa, mà lệch $n chính
  // là làm truy vấn trả rỗng → lưới hóa vô dụng. Đã kiểm ngược: bỏ dòng dưới là test không bắt lỗi.
  assert.ok(seen.has(whA.name), `lệch tham số: tìm kiếm khớp mà vẫn không thấy ${whA.name}`);
  assert.ok(!seen.has(whB.name), 'lọc kèm tìm kiếm vẫn không được lọt kho ngoài phạm vi');
});

test('S1-20: lịch sử kho (/api/inventory/transactions) lọc đúng kho, kể cả khi có bộ lọc', async () => {
  for (const path of ['/api/inventory/transactions', `/api/inventory/transactions?q=${encodeURIComponent('NVL scope')}`]) {
    const r = await call(whUser, path);
    assert.equal(r.status, 200, `${path} → ${JSON.stringify(r.body).slice(0, 300)}`);
    const seen = whNames(r.body.data, 'warehouse_name');
    assert.ok(seen.has(whA.name), `${path}: lệch tham số — không thấy cả ${whA.name}`);
    assert.ok(!seen.has(whB.name), `${path} lọt kho ngoài phạm vi`);
  }
});

test('S1-20: danh sách phiếu xuất (/api/outbound-slips) chạy được với phạm vi kho + bộ lọc status', async () => {
  // Chỗ này trước S1-20 đặt điều kiện phạm vi TRƯỚC bộ lọc status → đổi thứ tự là lệch $n.
  for (const path of ['/api/outbound-slips', '/api/outbound-slips?status=Nháp']) {
    const r = await call(whUser, path);
    assert.equal(r.status, 200, `${path} → ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.ok(Array.isArray(r.body.data), `${path} phải trả mảng`);
  }
});

test('S1-20: chi tiết tồn (/api/inventory/detail) chạy được với phạm vi kho', async () => {
  const r = await call(whUser, `/api/inventory/detail?product_id=${prodInv}&warehouse_id=${whA.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.ok(r.body.warehouse, 'kho TRONG phạm vi phải trả về được');

  const out = await call(whUser, `/api/inventory/detail?product_id=${prodInv}&warehouse_id=${whB.id}`);
  assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 300));
  assert.equal(out.body.warehouse, null, 'kho NGOÀI phạm vi phải không trả thông tin kho');
});

test('S1-20: báo cáo sản lượng (/api/reports/output) lọc đúng nhà máy — khóa $n của periodOutput', async () => {
  // periodOutput dùng $1=from, $2=to; giá trị phạm vi phải vào $3. Lệch là lỗi SQL hoặc lọc sai.
  const today = vnToday();
  const r = await call(factoryUser, `/api/reports/output?from=${today}&to=${today}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const codes = new Set((r.body.data || []).map((x) => x.order_code));
  assert.ok(!codes.has(poB.order_code), 'báo cáo sản lượng lọt lệnh nhà máy khác');
});

// ───────── S1-21 (chốt 2026-12-05): LỆNH CHƯA GÁN NHÀ MÁY thì VẪN THẤY ─────────
// Chủ dự án chốt: lệnh chưa gán nhà máy (assigned_team để trống) thì người có phạm vi nhà máy
// VẪN THẤY — để lệnh mới tạo không "mất tích" khỏi mọi màn, xưởng vẫn thấy để làm.
// Trước bản này getDataScope trả "cột = $n" trần nên lệnh chưa gán BỊ ẨN — đó là lỗi ĐANG CHẠY,
// không phải việc tương lai. Dữ liệu cũ có thể lưu chuỗi RỖNG thay vì NULL nên phải tính cả hai.

test('S1-21: điều kiện phạm vi nhà máy phải cho lệnh CHƯA GÁN đi qua', () => {
  const params = [];
  const sql = getDataScope(reqOf({ production: { view: { status: 'ALLOW', scope: 'FACTORY', scopeValue: 'NM A' } } }),
    'production', 'view', { factoryCol: 'po.assigned_team', params });
  assert.deepEqual(params, ['NM A'], 'giá trị vẫn đi qua tham số');
  assert.match(sql, /IS NULL/, `phải có nhánh cho lệnh chưa gán, đang là: ${sql}`);
  assert.ok(sql.includes('$1'), `vẫn phải dùng tham số, đang là: ${sql}`);
  // Không đòi "sạch mọi dấu nháy": NULLIF(col, '') có nháy của chuỗi RỖNG HẰNG, vô hại. Điều cần
  // khóa là GIÁ TRỊ của người dùng không được nhúng vào SQL — tức không có mẫu `= '…`.
  assert.ok(!/= *'/.test(sql), `giá trị không được nhúng vào chuỗi, đang là: ${sql}`);
  assert.ok(!sql.includes('NM A'), 'tên nhà máy không được xuất hiện trong SQL');
});

let poKhongTeam;
before(async () => {
  // Lệnh KHÔNG gán nhà máy (assigned_team NULL) và lệnh gán chuỗi RỖNG (dữ liệu cũ).
  const prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, $2, 'Bán thành phẩm', '["Bán thành phẩm"]', 'KG') RETURNING id`,
    [testCode('SN'), `SP chua gan ${uid()}`])).rows[0].id;
  const mk = (team) => db.query(
    `INSERT INTO production_orders (order_code, product_id, quantity, unit, status, assigned_team, customer_id)
     VALUES ($1, $2, 100, 'KG', 'Đang sản xuất', $3, $4) RETURNING id, order_code`,
    [testCode('LN'), prod, team, kh]).then((r) => r.rows[0]);
  poKhongTeam = { nullTeam: await mk(null), emptyTeam: await mk('') };
});

test('S1-21: danh sách lệnh — người có phạm vi nhà máy A VẪN THẤY lệnh chưa gán nhà máy', async () => {
  const seen = codesIn((await call(factoryUser, '/api/production-orders')).body);
  assert.ok(seen.has(poA.order_code), 'tiền đề: phải thấy lệnh nhà máy mình');
  assert.ok(!seen.has(poB.order_code), 'tiền đề: không thấy lệnh nhà máy khác');
  assert.ok(seen.has(poKhongTeam.nullTeam.order_code),
    'lệnh CHƯA GÁN nhà máy (NULL) đang bị ẩn — chủ dự án chốt là phải THẤY');
  assert.ok(seen.has(poKhongTeam.emptyTeam.order_code),
    'lệnh gán chuỗi RỖNG (dữ liệu cũ) đang bị ẩn — cũng tính là chưa gán');
});

test('S1-21: danh sách chốt cuối tháng — cũng thấy lệnh chưa gán nhà máy', async () => {
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb(1))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const seen = codesIn((await call(factoryUser, '/api/production/closing/orders')).body);
  assert.ok(seen.has(poKhongTeam.nullTeam.order_code), 'danh sách chốt đang ẩn lệnh chưa gán nhà máy');
  assert.ok(!seen.has(poB.order_code), 'vẫn không được lọt lệnh nhà máy khác');
});

// ───────── S1-21: ÁP PHẠM VI CHO CÁC ĐƯỜNG ĐỌC CÒN THIẾU ─────────
// Audit 06 B1: phạm vi chỉ được áp ở 6 chỗ gọi. Mọi đường đọc theo :id và vài danh sách KHÔNG áp
// → ai biết id là xem được dữ liệu nhà máy khác. Nghiệm thu roadmap S1-21: "phạm vi A gọi id B →
// 404". Dùng 404 chứ không 403 để KHÔNG tiết lộ là lệnh đó có tồn tại.

// Các đường đọc theo :id của MỘT lệnh.
const DUONG_DOC_THEO_ID = (id) => [
  `/api/production-orders/${id}`,
  `/api/production-orders/${id}/tasks`,
  `/api/production-orders/${id}/materials`,
  `/api/production-orders/${id}/planned-materials`,
  `/api/production-orders/${id}/material-returns`,
  `/api/production-orders/${id}/roll-availability`,
];

test('S1-21: mọi đường đọc theo :id — phạm vi A gọi lệnh B → 404', async () => {
  for (const path of DUONG_DOC_THEO_ID(poB.id)) {
    const r = await call(factoryUser, path);
    assert.equal(r.status, 404, `${path} → ${r.status}: lệnh nhà máy khác phải 404`);
  }
});

test('S1-21: cùng các đường đó với lệnh CỦA MÌNH → vẫn 200 (không chặn oan)', async () => {
  for (const path of DUONG_DOC_THEO_ID(poA.id)) {
    const r = await call(factoryUser, path);
    assert.equal(r.status, 200, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('S1-21: lệnh CHƯA GÁN nhà máy — các đường đọc theo :id vẫn 200 (chủ dự án chốt: cho thấy)', async () => {
  for (const path of DUONG_DOC_THEO_ID(poKhongTeam.nullTeam.id)) {
    const r = await call(factoryUser, path);
    assert.equal(r.status, 200, `${path} → ${r.status}: lệnh chưa gán nhà máy phải xem được`);
  }
});

test('S1-21: người TOÀN QUYỀN vẫn xem được mọi lệnh (không chặn oan)', async () => {
  for (const id of [poA.id, poB.id, poKhongTeam.nullTeam.id]) {
    const r = await call(boss, `/api/production-orders/${id}`);
    assert.equal(r.status, 200, `boss phải xem được ${id}: ${r.status}`);
  }
});

// Hai test dưới PHẢI tạo công đoạn trước: không có công đoạn nào thì danh sách rỗng và "không lọt
// lệnh nhà máy khác" thỏa một cách vô nghĩa — lưới rỗng (bài học của chính đợt này). Và phải kiểm
// CẢ HAI CHIỀU: thấy của mình + không thấy của người khác.
// Tạo công đoạn NGAY TRONG test (không dùng before riêng — before khai báo giữa file chạy trước
// khi poA/poB được tạo xong).
const mkTaskCho = async (po) => (await db.query(
  `INSERT INTO production_tasks (production_order_id, task_code, stage, seq, quantity, status, planned_date)
   VALUES ($1, $2, 'Thổi', 1, 10, 'Chờ', CURRENT_DATE) RETURNING task_code`,
  [po.id, testCode('TG')])).rows[0].task_code;

test('S1-21: Gantt — thấy công đoạn của mình, KHÔNG lọt lệnh nhà máy khác', async () => {
  await mkTaskCho(poA); await mkTaskCho(poB);
  const r = await call(factoryUser, '/api/production/gantt');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const codes = new Set((r.body.data || []).map((x) => x.order_code));
  assert.ok(codes.has(poA.order_code), `lưới rỗng hoặc chặn oan: không thấy ${poA.order_code}`);
  assert.ok(!codes.has(poB.order_code), 'Gantt lọt lệnh nhà máy khác');
});

test('S1-21: màn Thực thi — thấy công đoạn của mình, KHÔNG lọt lệnh nhà máy khác', async () => {
  await mkTaskCho(poA); await mkTaskCho(poB);
  const r = await call(factoryUser, '/api/production/execution');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const codes = new Set((r.body.data || []).map((x) => x.order_code));
  assert.ok(codes.has(poA.order_code), `lưới rỗng hoặc chặn oan: không thấy ${poA.order_code}`);
  assert.ok(!codes.has(poB.order_code), 'màn Thực thi lọt lệnh nhà máy khác');
});

test('S1-21: tra lô theo mã (task-by-code) — lô của lệnh nhà máy khác → 404', async () => {
  // Tạo 1 công đoạn cho mỗi lệnh để có mã lô tra được.
  const mkTask = async (po, ma) => (await db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, seq, quantity, status)
     VALUES ($1, $2, 'Thổi', 1, 10, 'Chờ') RETURNING task_code`, [po.id, ma])).rows[0].task_code;
  const maA = await mkTask(poA, testCode('TA'));
  const maB = await mkTask(poB, testCode('TB'));

  const rA = await call(factoryUser, `/api/production/task-by-code/${encodeURIComponent(maA)}`);
  assert.equal(rA.status, 200, `lô của nhà máy mình phải tra được: ${rA.status}`);

  const rB = await call(factoryUser, `/api/production/task-by-code/${encodeURIComponent(maB)}`);
  assert.equal(rB.status, 404, `lô của nhà máy khác phải 404, đang là ${rB.status}`);
});

test('S1-21: id không tồn tại và id ngoài phạm vi trả CÙNG một câu — không tiết lộ lệnh có thật', async () => {
  const khongCo = '00000000-0000-4000-8000-000000000000';
  const r1 = await call(factoryUser, `/api/production-orders/${khongCo}`);
  const r2 = await call(factoryUser, `/api/production-orders/${poB.id}`);
  assert.equal(r1.status, 404);
  assert.equal(r2.status, 404);
  assert.equal(r1.body.message, r2.body.message,
    'hai trường hợp phải trả cùng thông báo, nếu khác thì đoán được lệnh nào tồn tại');
});

// ───────── S1-21: hai đường PHẾ có nối tới lệnh sản xuất ─────────
// Phế ghi theo NGÀY + NHÂN VIÊN, không gắn lệnh cũng không gắn nhà máy (thiết kế §9). Chỉ hai
// đường dưới đây JOIN production_orders để liệt kê lệnh của một công nhân → chúng rò rỉ lệnh nhà
// máy khác, và chỉ chúng áp được phạm vi. Các đường phế còn lại không có cột nào để lọc.

test('S1-21: phế — lệnh trong ngày của một công nhân không lọt lệnh nhà máy khác', async () => {
  const cn = 'CN scope ' + uid();
  const mk = async (po) => db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, seq, quantity, status, assigned_worker, actual_qty, updated_at)
     VALUES ($1, $2, 'Thổi', 1, 10, 'Hoàn thành', $3, 5, now())`, [po.id, testCode('TS'), cn]);
  await mk(poA); await mk(poB);
  const homNay = vnToday();
  const qs = `worker_name=${encodeURIComponent(cn)}&date=${homNay}`;

  const r = await call(factoryUser, `/api/scrap/daily-wos?${qs}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const codes = new Set((Array.isArray(r.body) ? r.body : r.body.data || []).map((x) => x.order_code));
  assert.ok(codes.has(poA.order_code), `lưới rỗng hoặc chặn oan: không thấy ${poA.order_code}`);
  assert.ok(!codes.has(poB.order_code), 'lọt lệnh nhà máy khác');

  const d = await call(factoryUser, `/api/scrap/daily-details?${qs}`);
  assert.equal(d.status, 200, JSON.stringify(d.body).slice(0, 300));
  // /api/scrap/daily-details trả MẢNG trực tiếp (không bọc { data } hay { tasks }).
  const dCodes = new Set((Array.isArray(d.body) ? d.body : d.body.data || []).map((x) => x.order_code));
  assert.ok(dCodes.has(poA.order_code), `chi tiết phế: không thấy ${poA.order_code}`);
  assert.ok(!dCodes.has(poB.order_code), 'chi tiết phế lọt lệnh nhà máy khác');
});
