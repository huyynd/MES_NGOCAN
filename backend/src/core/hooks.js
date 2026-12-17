/**
 * ĐIỂM MỞ RỘNG (extension points) — docs/specs/00-target-architecture.md §4. P2-08 (2026-12-08).
 *
 * Lõi CHỈ gọi extension qua đây, bằng TÊN HOOK CỐ ĐỊNH. Lõi không bao giờ `require` thư mục
 * extensions/ (luật phụ thuộc §2, có test kiến trúc canh). Extension tự đăng ký vào đây khi
 * extensions/registry.js được nạp lúc dựng app (src/routes.js).
 *
 * Quy ước trả về: một hook trả `undefined` nghĩa là "không phải việc của tôi" → thử hook kế tiếp;
 * không hook nào nhận → `call` trả `undefined` và LÕI CHẠY HÀNH VI TRUNG TÍNH.
 *
 * CHỐT AN TOÀN: chưa nạp registry mà đã gọi hook → BÁO LỖI, không coi như "không có extension".
 * Nếu lặng lẽ chạy trung tính thì một đường chạy quên nạp registry (script, worker…) sẽ KHÔNG GHI
 * KHO mà không ai biết — kiểu mất dữ liệu tệ nhất.
 */

/** Tên hook hợp lệ + chữ ký. Thêm hook mới: thêm vào đây VÀ bảng ở spec §4. */
const HOOKS = {
  // (client, { po, task, finishLots, q }) → số lượng đã ghi kho | undefined
  'production.stepCompleted': 'ghi kho khi một dòng công đoạn hoàn thành',
  // (client, { row, q, specs, specKey }) → { block: 'câu chặn' } | { done: true } | undefined
  'production.stepReopened': 'hoàn kho khi "Hủy hoàn thành" một dòng công đoạn',
};

let state = { loaded: false, handlers: {} };

function assertName(name) {
  if (!(name in HOOKS)) throw new Error(`[hooks] không có hook "${name}". Hook hợp lệ: ${Object.keys(HOOKS).join(', ')}`);
}

/** Extension đăng ký một hàm xử lý cho hook. */
function register(name, fn) {
  assertName(name);
  if (typeof fn !== 'function') throw new Error(`[hooks] "${name}": hàm xử lý phải là function`);
  (state.handlers[name] = state.handlers[name] || []).push(fn);
}

/** Lõi gọi hook. Trả kết quả của hàm xử lý ĐẦU TIÊN không trả undefined; không ai nhận → undefined. */
async function call(name, ...args) {
  assertName(name);
  if (!state.loaded) {
    throw new Error(`[hooks] gọi "${name}" khi CHƯA nạp extensions/registry — đường chạy này quên gọi registry.load(). `
      + 'Không chạy trung tính vì sẽ bỏ qua việc ghi kho mà không ai biết.');
  }
  for (const fn of state.handlers[name] || []) {
    const r = await fn(...args);
    if (r !== undefined) return r;
  }
  return undefined;
}

/** registry gọi sau khi đã nạp xong mọi extension đang bật (kể cả khi danh sách rỗng). */
function markLoaded() { state.loaded = true; }
const isLoaded = () => state.loaded;
const handlersOf = (name) => { assertName(name); return [...(state.handlers[name] || [])]; };

/** CHỈ DÙNG TRONG TEST: chạy fn với trạng thái hook tạm (vd không extension nào), xong trả lại như cũ. */
async function _withStateForTest(tmp, fn) {
  const saved = state;
  state = { loaded: tmp.loaded, handlers: { ...(tmp.handlers || {}) } };
  try { return await fn(); } finally { state = saved; }
}

module.exports = { HOOKS, register, call, markLoaded, isLoaded, handlersOf, _withStateForTest };
