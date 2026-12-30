// src/mesApi.js — client gọi backend cho các phân hệ mở rộng
const API_BASE = import.meta.env?.VITE_API_BASE || "https://mes-ngocan.onrender.com";

let authToken = (typeof localStorage !== "undefined" && localStorage.getItem("mes_token")) || "";
export function setToken(t) {
  authToken = t || "";
  if (typeof localStorage !== "undefined") { if (t) localStorage.setItem("mes_token", t); else localStorage.removeItem("mes_token"); }
}
export function getToken() { return authToken; }

// Mã các khóa sửa đang giữ ở cửa sổ này (docs/specs/khoa-sua-dung-chung.md) — gửi kèm mọi yêu cầu
const editTokens = new Set();
export const editLockHeader = () => (editTokens.size ? { "X-Edit-Lock": [...editTokens].join(",") } : {});

async function http(path, opts = {}) {
  const res = await fetch(`${API_BASE}/api${path}`, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}), ...editLockHeader(), ...(opts.headers || {}) },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`; let data = null;
    try { data = await res.json(); if (data?.message) msg = data.message; } catch { /* ignore */ }
    // err.data: thân lỗi đầy đủ (vd shortages / materials) để màn hình hiện danh sách dễ đọc
    const err = new Error(msg); err.status = res.status; err.data = data; throw err;
  }
  return res.status === 204 ? null : res.json();
}

const body = (m, b) => ({ method: m, body: JSON.stringify(b) });

// CRUD chung cho master-data
export function resource(name) {
  return {
    list: (params = {}) => {
      const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
      return http(`/${name}?${q.toString()}`).then((r) => r.data ?? r);
    },
    get: (id) => http(`/${name}/${id}`),
    create: (data) => http(`/${name}`, body("POST", data)),
    update: (id, data) => http(`/${name}/${id}`, body("PUT", data)),
    remove: (id) => http(`/${name}/${id}`, { method: "DELETE" }),
    importRows: (rows) => http(`/${name}/import`, body("POST", { rows })),
  };
}

export const getLookups = () => http(`/lookups`);
export const getSpecDefinitions = () => http(`/specs/definitions`);   // P2-06
export const getDashboard = () => http(`/dashboard`);
export const customerOrders = (id) => http(`/customers/${id}/orders`).then((r) => r.data);
export const deliverableOrders = (id) => http(`/customers/${id}/deliverable-orders`).then((r) => r.data);
export const nextCode = (entity) => http(`/next-code/${entity}`).then((r) => r.code);
export const productRelated = (id) => http(`/products/${id}/related`);
export const productFiles = {
  list: (id) => http(`/products/${id}/attachments`),
  add: (id, payload) => http(`/products/${id}/attachments`, body("POST", payload)),
  file: (id, attId) => http(`/products/${id}/attachments/${attId}/file`),
  remove: (id, attId) => http(`/products/${id}/attachments/${attId}`, { method: "DELETE" }),
};
export const machineOrders = (id) => http(`/machines/${id}/orders`).then((r) => r.data);

// Cân cuộn Thổi (spec docs/ai/specs/2026-12-16-can-cuon-thoi.md)
export const scales = {
  list: () => http(`/scales`).then((r) => r.data),
  live: (id) => http(`/scales/${id}/live`),
  bind: (id, data) => http(`/scales/${id}/bind`, body("POST", data)),
  release: (id, note) => http(`/scales/${id}/release`, body("POST", { note })),
  pending: () => http(`/scale-readings/pending`).then((r) => r.data),
  assignReading: (id, data) => http(`/scale-readings/${id}/assign`, body("POST", data)),
  dismissReading: (id) => http(`/scale-readings/${id}/dismiss`, body("POST", {})),
  // Admin
  stations: () => http(`/scale-stations`).then((r) => r.data),
  createStation: (data) => http(`/scale-stations`, body("POST", data)),
  updateStation: (id, data) => http(`/scale-stations/${id}`, body("PUT", data)),
  rotateKey: (id) => http(`/scale-stations/${id}/rotate-key`, body("POST", {})),
  raw: (id) => http(`/scale-stations/${id}/raw`).then((r) => r.data),
};

export const workSchedules = {
  list: (from, to) => http(`/work-schedules?from=${from}&to=${to}`).then((r) => r.data),
  upsert: (data) => http(`/work-schedules`, body("PUT", data)),
  bulkUpsert: (data) => http(`/work-schedules/bulk`, body("PUT", data)),
};

export const roles = {
  ...resource("roles"),
  savePermissions: (id, permissions, parent_id) => http(`/roles/${id}/permissions`, body("PUT", { permissions, parent_id })),
  getEffectivePermissions: (id) => http(`/roles/${id}/effective-permissions`),
};

export const deliveries = {
  ...resource("deliveries"),
  fromOrder: (orderId) => http(`/deliveries/from-order/${orderId}`),
  // Dòng đơn GIAO ĐƯỢC của 1 khách, gom theo đơn (đã SX, chưa giao, còn tồn) — chọn nhiều đơn vào 1 phiếu
  deliverable: (customerId, excludeNote) =>
    http(`/deliveries/deliverable?customer_id=${customerId}${excludeNote ? `&exclude_note=${excludeNote}` : ""}`).then((r) => r.data),
  ship: (id) => http(`/deliveries/${id}/ship`, body("POST", {})),
  returns: (id) => http(`/deliveries/${id}/returns`),
  createReturn: (id, data) => http(`/deliveries/${id}/returns`, body("POST", data)),
  // Sửa riêng ghi chú dòng (cả sau khi giao, trừ phiếu Đã hủy) — notes: [{ id, note }]
  itemNotes: (id, notes) => http(`/deliveries/${id}/item-notes`, body("PUT", { notes })),
};

// Phiếu thanh toán: khách trả 1 cục → backend tự trừ vào phiếu giao cũ nhất trước (FIFO)
export const paymentReceipts = {
  list: (params = {}) => resource("payment-receipts").list(params),
  get: (id) => http(`/payment-receipts/${id}`),
  create: (data) => http(`/payment-receipts`, body("POST", data)),
  update: (id, data) => http(`/payment-receipts/${id}`, body("PUT", data)),
  cancel: (id, reason) => http(`/payment-receipts/${id}/cancel`, body("POST", { reason })),
  // Công nợ hiện tại 1 khách + phiếu giao còn nợ + đơn hàng (cảnh báo nợ xấu / chặn vượt hạn mức)
  customer: (customerId) => http(`/payment-receipts/customer/${customerId}`),
};
// Báo cáo công nợ theo khách hàng
export const receivables = {
  list: () => http(`/receivables`),
  detail: (customerId) => http(`/receivables/${customerId}`),
  saveOpening: (customerId, data) => http(`/receivables/${customerId}/opening`, body("PUT", data)),
  removeOpening: (customerId) => http(`/receivables/${customerId}/opening`, { method: "DELETE" }),
};

export const processes = resource("processes");
export const users = resource("users");
export const auth = {
  login: (data) => http(`/auth/login`, body("POST", data)),
  me: () => http(`/auth/me`),
  logout: () => http(`/auth/logout`, { method: "POST" }),
  // S1-26 — tự đổi mật khẩu của chính mình; đổi xong backend thu hồi phiên cũ → phải đăng nhập lại.
  changePassword: (data) => http(`/auth/change-password`, body("POST", data)),
};

// Khóa sửa của một bản ghi; base = đường gốc trên máy chủ, vd "/sales-orders/<id>"
export const editLock = {
  status: (base) => http(`${base}/edit-lock`).then((r) => r.lock),
  acquire: async (base, stamp) => { const r = await http(`${base}/edit-lock`, body("POST", { stamp })); editTokens.add(r.token); return r; },
  ping: (base, active) => http(`${base}/edit-lock`, body("PUT", { active })),
  // keepalive: vẫn gửi được khi đang đóng trang
  release: (base, token) => {
    editTokens.delete(token);
    return http(`${base}/edit-lock`, { method: "DELETE", keepalive: true, headers: { "X-Edit-Lock": token } }).catch(() => {});
  },
  forceRelease: (base) => http(`${base}/edit-lock/force-release`, body("POST", {})),
};

export const production = {
  ...resource("production-orders"),
  schedule: (id, data) => http(`/production-orders/${id}/schedule`, body("PUT", data)),
  reschedule: (id, date) => http(`/production-orders/${id}/reschedule`, body("PUT", { date })),
  getTasks: (id) => http(`/production-orders/${id}/tasks`).then((r) => r.data),
  // knownCodes: mã các dòng màn hình ĐÃ TẢI — server chỉ xóa cuộn từ cân nằm trong danh sách này
  // (cuộn cân thêm sau khi tải không bị "Lưu" xóa mất). Không truyền → server giữ mọi cuộn cân vắng mặt.
  saveTasks: (id, tasks, knownCodes) => http(`/production-orders/${id}/tasks`, body("PUT", { tasks, ...(Array.isArray(knownCodes) ? { known_codes: knownCodes } : {}) })),
  gantt: (from, to) => http(`/production/gantt?from=${from}&to=${to}`).then((r) => r.data),
  machineAvailability: () => http(`/production/machine-availability`).then((r) => r.data),
  execution: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/production/execution?${q.toString()}`).then((r) => r.data);
  },
  taskByCode: (code) => http(`/production/task-by-code/${encodeURIComponent(code)}`),
  updateTask: (taskId, data) => http(`/production/tasks/${taskId}`, body("PUT", data)),
  reassignOptions: (taskId) => http(`/production/tasks/${taskId}/reassign`),
  reassign: (taskId, employeeId) => http(`/production/tasks/${taskId}/reassign`, body("POST", { employee_id: employeeId })),
  // Thiết kế cuộn BTP: tồn cuộn khả dụng, hoàn thành nhiều dòng, admin hủy hoàn thành
  rollAvailability: (id) => http(`/production-orders/${id}/roll-availability`).then((r) => r.data),
  completeTasks: (id, tasks) => http(`/production-orders/${id}/complete-tasks`, body("POST", { tasks })),
  reopenTask: (taskId) => http(`/production/tasks/${taskId}/reopen`, body("POST", {})),
  materials: (id) => http(`/production-orders/${id}/materials`),
  saveMaterials: (id, lines) => http(`/production-orders/${id}/materials`, body("POST", { lines })),
  // NVL cần cung cấp (kế hoạch) + Yêu cầu NVL (xuất kho)
  plannedMaterials: (id) => http(`/production-orders/${id}/planned-materials`).then((r) => r.data),
  // Kiểm trần NVL trước khi lưu lệnh (không ghi) → { message: câu lỗi | null }
  checkMaterialCap: (payload) => http(`/production-orders/check-material-cap`, body("POST", payload)),
  savePlannedMaterials: (id, lines) => http(`/production-orders/${id}/planned-materials`, body("POST", { lines })),
  requestMaterials: (id, lines) => http(`/production-orders/${id}/request-materials`, body("POST", { lines })),
  finish: (id) => http(`/production-orders/${id}/finish`, body("POST", {})),
  // Trả NVL thừa về kho (phiếu TNVL…)
  materialReturns: (id) => http(`/production-orders/${id}/material-returns`).then((r) => r.data),
  createMaterialReturn: (id, data) => http(`/production-orders/${id}/material-returns`, body("POST", data)),

  // ── Chốt & đóng LSX cuối tháng (quyền production.close_period) ──
  // Khoảng ngày mở chốt + N (lệnh chưa có kết quả duyệt tháng này). Không bị giới hạn ngày → gọi lúc nào cũng được.
  closeWindow: () => http(`/production/closing/window`),
  closingOrders: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/production/closing/orders?${q.toString()}`);
  },
  closingPeriods: () => http(`/production/closing/periods`),
  closingPeriod: (month) => http(`/production/closing/periods/${month}`),
  // Xem trước khi đóng lệnh: dòng đang chạy (nếu bị chặn) + phiếu trả NVL gợi ý. CHỈ ĐỌC, không chạm kho.
  closePreview: (id) => http(`/production-orders/${id}/close-preview`),
  close: (id, data) => http(`/production-orders/${id}/close`, body("POST", data)),
  reopen: (id) => http(`/production-orders/${id}/reopen`, body("POST", {})),
  // Q3 / S1-22 — nhật ký đóng / hủy đóng của một lệnh. Chỉ đọc; không có đường sửa hay xoá.
  closingLog: (id) => http(`/production-orders/${id}/closing-log`),
};

export const planning = {
  fromOrders: () => http(`/planning/from-orders`),
  generate: (data) => http(`/planning/generate`, body("POST", data)),
  groups: (statuses) => http(`/planning/groups${statuses ? "?status=" + encodeURIComponent(statuses) : ""}`),
  materialRequirements: () => http(`/planning/material-requirements`),
  schedule: (from, to) => http(`/planning/schedule?from=${from}&to=${to}`),
  saveSchedule: (taskId, data) => http(`/planning/schedule/${taskId}`, body("PUT", data)),
};

export const inventory = {
  list: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/inventory?${q.toString()}`).then((r) => r.data || []);
  },
  tree: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/inventory/tree?${q.toString()}`).then((r) => r.data || []);
  },
  // Cuộn con của 1 lô: { lot_qty, unknown_qty, rolls[{ roll_code, qty_initial, qty_remaining, status, specs }] }
  rolls: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/inventory/rolls?${q.toString()}`).then((r) => r.data);
  },
  adjust: (data) => http(`/inventory/adjust`, body("POST", data)),
  transactions: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/inventory/transactions?${q.toString()}`).then((r) => r.data || []);
  },
  detail: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/inventory/detail?${q.toString()}`);
  },
  addStock: (data) => http(`/inventory/stock`, body("POST", data)),
  deleteStock: (id) => http(`/inventory/stock/${id}`, { method: "DELETE" }),
  transfer: (data) => http(`/inventory/transfer`, body("POST", data)),
  // Phiếu xuất kho (Chờ xuất → Đã xuất)
  outboundSlips: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/outbound-slips?${q.toString()}`).then((r) => r.data || []);
  },
  createOutboundSlip: (data) => http(`/outbound-slips`, body("POST", data)),
  outboundSlip: (id) => http(`/outbound-slips/${id}`).then((r) => r.data),
  confirmOutboundSlip: (id) => http(`/outbound-slips/${id}/confirm`, body("POST", {})),
  cancelOutboundSlip: (id) => http(`/outbound-slips/${id}/cancel`, body("POST", {})),
  reverseOutboundSlip: (slip_code) => http(`/outbound-slips/reverse`, body("POST", { slip_code })),
};

export const reports = {
  kpi: () => http(`/reports/kpi`),
  detailed: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null && v !== 'Tất cả'));
    return http(`/reports/detailed?${q.toString()}`).then(r => r);
  },
  machines: () => http(`/reports/machines`),
  // Báo cáo sản lượng theo kỳ (kế hoạch chuyển kỳ) — lọc + tổng hợp ở máy chủ
  output: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
    return http(`/reports/output?${q.toString()}`);
  },
  employees: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
    return http(`/reports/employees?${q.toString()}`).then(r => r.data || []);
  },
  employeeTasks: (worker, params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
    return http(`/reports/employees/${encodeURIComponent(worker)}/tasks?${q.toString()}`);
  },
  director: (period = 'month') => http(`/reports/director?period=${period}`),
};

export const salesOrders = {
  ...resource("sales-orders"),
  // Đóng đơn giao thiếu / "Hủy hoàn thành" đơn (quyền production.close_period)
  close: (id, data) => http(`/sales-orders/${id}/close`, body("POST", data)),
  reopen: (id, data = {}) => http(`/sales-orders/${id}/reopen`, body("POST", data)),
  closeLog: (id) => http(`/sales-orders/${id}/close-log`),
  previewExcel: (rows) => http(`/import/orders/preview`, body("POST", { rows })),
  confirmExcel: (rows) => http(`/import/orders/confirm`, body("POST", { rows })),
};

export const scrap = {
  workers: () => http(`/scrap/workers`).then(r => r),

  dailyWos: (worker_name, date) => http(`/scrap/daily-wos?worker_name=${encodeURIComponent(worker_name)}&date=${date}`).then(r => r),
  records: (worker_name, date) => http(`/scrap/records?worker_name=${encodeURIComponent(worker_name)}&date=${date}`).then(r => r),
  allRecords: (date) => http(`/scrap/all-records?date=${date}`).then(r => r),
  save: (data) => http(`/scrap/records`, body("POST", data)),
  stats: (worker_name, end_date) => http(`/scrap/statistics?worker_name=${encodeURIComponent(worker_name)}&end_date=${end_date}`).then(r => r),
  dailyDetails: (worker_name, date) => http(`/scrap/daily-details?worker_name=${encodeURIComponent(worker_name)}&date=${date}`).then(r => r),
  // Tổng hợp phế theo khoảng ngày (nguồn: Quản lý phế, gộp theo ngày) — dùng cho báo cáo Sản lượng
  summary: (from, to) => http(`/scrap/summary?from=${from}&to=${to}`).then(r => r.data ?? r),
};

export const recycling = {
  ...resource("recycling"),
  weigh: (id, data) => http(`/recycling/${id}/weigh`, body("PUT", data)),
  receiveRolls: (id, rolls) => http(`/recycling/${id}/receive`, body("PUT", { rolls })),
  complete: (id, data) => http(`/recycling/${id}/complete`, body("PUT", data)),
};
// Cài đặt hệ thống (chỉ Admin): danh sách kèm nhãn/kiểu/giới hạn + lưu cả lô
export const appSettingsApi = {
  list: () => http(`/app-settings`).then((r) => r.data),
  save: (values, seen) => http(`/app-settings`, body("PUT", { values, seen })),
  // Lịch sử thay đổi tham số: ai, lúc nào, cũ → mới
  log: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null));
    return http(`/app-settings/log?${q.toString()}`);
  },
};

// [HR-G1] Chấm công & Nghỉ phép — cấu hình (backend/src/modules/hr/hrConfig.route.js) — 2026-10-22, CHƯA PHÁT HÀNH
export const hrConfig = {
  orgUnits: () => http(`/hr/org-units`),
  createOrgUnit: (d) => http(`/hr/org-units`, body("POST", d)),
  updateOrgUnit: (id, d) => http(`/hr/org-units/${id}`, body("PUT", d)),
  setManagers: (id, userIds) => http(`/hr/org-units/${id}/managers`, body("PUT", { user_ids: userIds })),
  setMembers: (id, employeeIds) => http(`/hr/org-units/${id}/members`, body("PUT", { employee_ids: employeeIds })),
  assignableUsers: () => http(`/hr/assignable-users`),
  shifts: () => http(`/hr/shifts`),
  createShift: (d) => http(`/hr/shifts`, body("POST", d)),
  updateShift: (id, d) => http(`/hr/shifts/${id}`, body("PUT", d)),
  leaveTypes: () => http(`/hr/leave-types`),
  createLeaveType: (d) => http(`/hr/leave-types`, body("POST", d)),
  updateLeaveType: (id, d) => http(`/hr/leave-types/${id}`, body("PUT", d)),
  holidays: (year) => http(`/hr/holidays${year ? `?year=${year}` : ""}`),
  createHoliday: (d) => http(`/hr/holidays`, body("POST", d)),
  deleteHoliday: (id) => http(`/hr/holidays/${id}`, { method: "DELETE" }),
  employees: () => http(`/hr/employees`),
  setPin: (id, pin) => http(`/hr/employees/${id}/pin`, body("POST", { pin })), // admin tự đặt PIN 6 số
  unlockPin: (id) => http(`/hr/employees/${id}/pin/unlock`, { method: "POST" }),
  moveEmployee: (id, orgUnitId) => http(`/hr/employees/${id}/org-unit`, body("PUT", { org_unit_id: orgUnitId })),
  // [HR-G2] tablet kiosk — 2026-10-23, CHƯA PHÁT HÀNH
  devices: () => http(`/hr/kiosk-devices`),
  approveDevice: (d) => http(`/hr/kiosk-devices/approve`, body("POST", d)),
  updateDevice: (id, d) => http(`/hr/kiosk-devices/${id}`, body("PUT", d)),
  revokeDevice: (id) => http(`/hr/kiosk-devices/${id}/revoke`, { method: "POST" }),
};

// [HR-G2] Lần chấm công + ảnh — 2026-10-23, CHƯA PHÁT HÀNH
export const hrAttendance = {
  punches: (params = {}) => http(`/hr/punches?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null))}`),
  photoUrl: (id) => http(`/hr/photos/${id}/url`).then((r) => ({ ...r, url: `${API_BASE}${r.url}` })),
};

// [HR-G3] Ngày công, phân ca, duyệt, sửa công — 2026-10-23, CHƯA PHÁT HÀNH
const qs = (params = {}) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null)).toString();
export const hrWorkday = {
  days: (params) => http(`/hr/attendance-days?${qs(params)}`),
  day: (employeeId, date) => http(`/hr/attendance-days/${employeeId}/${date}`),
  recalculate: (d) => http(`/hr/attendance-days/recalculate`, body("POST", d)),
  assignments: (params) => http(`/hr/shift-assignments?${qs(params)}`),
  saveAssignments: (items) => http(`/hr/shift-assignments`, body("PUT", { items })),
  pendingReviews: (params) => http(`/hr/punch-reviews/pending?${qs(params)}`),
  reviewPunch: (id, decision, reason) => http(`/hr/punches/${id}/review`, body("POST", { decision, reason })),
  corrections: (params) => http(`/hr/corrections?${qs(params)}`),
  createCorrection: (d) => http(`/hr/corrections`, body("POST", d)),
  decideCorrection: (id, action, d = {}) => http(`/hr/corrections/${id}/${action}`, body("POST", d)),
  approveOvertime: (employeeId, date, d) => http(`/hr/overtime/${employeeId}/${date}/approve`, body("POST", d)),
};

// [HR-G4] Đơn nghỉ, số dư phép, thông báo — 2026-10-26, CHƯA PHÁT HÀNH
export const hrLeave = {
  list: (params) => http(`/hr/leave-requests?${qs(params)}`),
  get: (id) => http(`/hr/leave-requests/${id}`),
  create: (d) => http(`/hr/leave-requests`, body("POST", d)),
  act: (id, action, d = {}) => http(`/hr/leave-requests/${id}/${action}`, body("POST", d)),
  upload: async (id, file) => {
    const f = new FormData(); f.append("file", file);
    const res = await fetch(`${API_BASE}/api/hr/leave-requests/${id}/attachments`, { method: "POST", headers: authToken ? { Authorization: `Bearer ${authToken}` } : {}, body: f });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(j?.message || `HTTP ${res.status}`);
    return j;
  },
  attachmentUrl: (id) => http(`/hr/leave-attachments/${id}/url`).then((r) => ({ ...r, url: `${API_BASE}${r.url}` })),
  balances: (params) => http(`/hr/leave-balances?${qs(params)}`),
  adjust: (employeeId, year, typeId, d) => http(`/hr/leave-balances/${employeeId}/${year}/${typeId}`, body("PUT", d)),
};
export const notificationsApi = {
  list: () => http(`/notifications`),
  read: (id) => http(`/notifications/${id}/read`, { method: "POST" }),
  readAll: () => http(`/notifications/read-all`, { method: "POST" }),
};

// [HR-G5] Bảng công tháng, bất thường, xuất Excel, chốt công — 2026-10-26, CHƯA PHÁT HÀNH
export const hrReport = {
  timesheet: (params) => http(`/hr/reports/timesheet?${qs(params)}`),
  anomalies: (params) => http(`/hr/reports/anomalies?${qs(params)}`),
  exportXlsx: async (params) => {
    const res = await fetch(`${API_BASE}/api/hr/reports/timesheet/export.xlsx?${qs(params)}`, { headers: authToken ? { Authorization: `Bearer ${authToken}` } : {} });
    if (!res.ok) { const j = await res.json().catch(() => null); throw new Error(j?.message || `HTTP ${res.status}`); }
    return res.blob();
  },
  periods: (year) => http(`/hr/periods?${qs({ year })}`),
  precheck: (ym) => http(`/hr/periods/${ym}/precheck`),
  close: (ym, d) => http(`/hr/periods/${ym}/close`, body("POST", d)),
  unlock: (ym, reason) => http(`/hr/periods/${ym}/unlock`, body("POST", { reason })),
};
