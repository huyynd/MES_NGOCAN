// Hộp "Phân công nhanh" ở đơn hàng: điền sẵn máy + người của lệnh gần nhất (chủ dự án chốt 2026-12-29).
// Hàm thuần của web, không cần DB.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let latestOrderId, prefillStages;
before(async () => ({ latestOrderId, prefillStages } = await import(pathToFileURL(path.join(__dirname, '../../src/modules/sales/quickAllocate.js')).href)));

const machines = [
  { id: 'mt1', name: 'Thổi 1', factory: 'Nhà máy thổi', status: 'Hoạt động' }, { id: 'mt2', name: 'Thổi 2', factory: 'Nhà máy thổi', status: 'Hoạt động' },
  { id: 'mtb', name: 'Thổi hỏng', factory: 'Nhà máy thổi', status: 'Bảo trì' }, { id: 'mc1', name: 'Cắt 1', factory: 'Nhà máy cắt', status: 'Hoạt động' }];
const employees = [
  { id: 'a', name: 'A', factory: 'Nhà máy thổi', stage: 'Thổi' }, { id: 'b', name: 'B', factory: 'Nhà máy thổi', stage: 'Thổi' },
  { id: 'c', name: 'C', factory: 'Nhà máy cắt', stage: 'Cắt' }, { id: 'd', name: 'D', factory: 'Nhà máy thổi', stage: 'Cắt' }, { id: 'e', name: 'E', factory: 'Nhà máy thổi', stage: null },
  { id: 'n', name: 'N', factory: 'Nhà máy thổi', stage: 'Thổi', status: 'Ngừng hoạt động' }];
const t = (seq, stage, machine_id, w, status = 'Chờ', more = {}) => ({ seq, stage, machine_id, assigned_worker: w, assigned_worker_id: w && w.toLowerCase(), status, shift: 'Ca 2', ...more });
const run = (tasks) => prefillStages(tasks, { machines, employees }).map((s) => [s.stage, s.machine_id, s.assigned_worker]);

test('không có lệnh cũ → Thổi + Cắt, để trống máy và người', () => {
  assert.deepEqual(run([]), [['Thổi', '', ''], ['Cắt', '', '']]);
  assert.deepEqual(prefillStages([], { machines, employees }).map((s) => s.assigned_team), ['Nhà máy thổi', 'Nhà máy cắt']);
});
test('lệnh thường → điền máy và người; không điền ca vì hộp không hiện ô ca', () => {
  const tasks = [t(1, 'Thổi', 'mt1', 'A', 'Hoàn thành'), t(2, 'Cắt', 'mc1', 'C')];
  assert.deepEqual(run(tasks), [['Thổi', 'mt1', 'A'], ['Cắt', 'mc1', 'C']]);
  assert.deepEqual(prefillStages(tasks, { machines, employees }).map((s) => s.shift), ['', '']);
});
test('đã giao lại A → B: một dòng Thổi, lấy B', () => {
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'A', 'Hoàn thành'), t(2, 'Cắt', 'mc1', 'C'), t(3, 'Thổi', 'mt2', 'B')]), [['Thổi', 'mt2', 'B'], ['Cắt', 'mc1', 'C']]);
});
test('giao lại khi A đã ghi cuộn: dòng gốc sang B, cuộn cũ (số thứ tự lớn hơn) vẫn của A → lấy B', () => {
  assert.deepEqual(run([t(1, 'Thổi', 'mt2', 'B'), t(2, 'Thổi', 'mt1', 'A', 'Hoàn thành'), t(3, 'Thổi', 'mt1', 'A', 'Hoàn thành')])[0], ['Thổi', 'mt2', 'B']);
});
test('bỏ qua dòng đã hủy; công đoạn không có trong lệnh cũ vẫn hiện để trống', () => {
  assert.deepEqual(run([t(1, 'Cắt', 'mc1', 'C'), t(2, 'Thổi', 'mt1', 'A', 'Đã hủy')]), [['Thổi', '', ''], ['Cắt', 'mc1', 'C']]);
});
test('máy bảo trì / đã bỏ, người đã nghỉ / chuyển sang tổ khác / đổi nhà máy → để trống, không điền sẵn cái máy chủ sẽ từ chối', () => {
  assert.deepEqual(run([t(1, 'Thổi', 'mtb', 'A')])[0], ['Thổi', '', 'A']);
  assert.deepEqual(run([t(1, 'Thổi', 'khong-con', 'Z')])[0], ['Thổi', '', '']);
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'N')])[0], ['Thổi', 'mt1', '']);
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'D')])[0], ['Thổi', 'mt1', '']);
  assert.deepEqual(run([t(1, 'Thổi', 'mc1', 'C')])[0], ['Thổi', '', '']);
});
test('người chưa xếp tổ vẫn được; dòng cũ chỉ có tên (không có mã) vẫn nhận; đổi tên thì lấy tên mới', () => {
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'E')])[0], ['Thổi', 'mt1', 'E']);
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'A', 'Chờ', { assigned_worker_id: null })])[0], ['Thổi', 'mt1', 'A']);
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'Tên cũ', 'Chờ', { assigned_worker_id: 'a' })])[0], ['Thổi', 'mt1', 'A']);
});
test('việc của công đoạn khác đội mình → không điền', () => {
  assert.deepEqual(run([t(1, 'Thổi', 'mt1', 'A'), t(2, 'Cắt', 'mc1', 'C', 'Chờ', { other_stage: true })]), [['Thổi', 'mt1', 'A'], ['Cắt', '', '']]);
});
test('lệnh gần nhất: theo lúc tạo chứ không theo thứ tự dòng hàng, bỏ lệnh đã hủy', () => {
  const o = (id, created_at, status = 'Đã lên kế hoạch') => ({ id, created_at, status });
  assert.equal(latestOrderId([{ production_orders: [o(1, '2026-12-01T01:00:00Z'), o(2, '2026-12-20T01:00:00Z')] }, { production_orders: [o(3, '2026-12-05T01:00:00Z')] }]), 2);
  assert.equal(latestOrderId([{ production_orders: [o(1, '2026-12-01T01:00:00Z'), o(2, '2026-12-20T01:00:00Z', 'Đã hủy')] }]), 1);
  assert.equal(latestOrderId([{ production_orders: [] }, {}]), null); assert.equal(latestOrderId(undefined), null);
});
