// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { getToken, editLockHeader } from "../../mesApi.js";

// P2-12: xlsx nạp khi cần (loadXlsx) — không nằm trong file JS đầu
export const loadXlsx = () => import("xlsx");
/* ----------------------------- Mock data ----------------------------- */
export const PRODUCT_TYPES = ["Thành phẩm", "Bán thành phẩm", "Nguyên vật liệu"];
export const AREAS = ["Xưởng thổi", "Xưởng cắt"];

/* ----------------------------- API client ----------------------------- */
/* Gọi backend Node/Express thật. Đổi VITE_API_BASE nếu API chạy nơi khác. */
const API_BASE = import.meta.env?.VITE_API_BASE || "https://mes-ngocan.onrender.com";

async function http(path, opts) {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...editLockHeader(),
    },
    ...opts,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  // Trả về mảng sản phẩm (lấy field data từ response phân trang)
  list: async ({ code, name, type, area } = {}) => {
    const q = new URLSearchParams();
    if (code) q.set("code", code);
    if (name) q.set("name", name);
    if (type) q.set("type", type);
    if (area) q.set("area", area);
    q.set("pageSize", "100");
    const { data } = await http(`/api/products?${q.toString()}`);
    return data;
  },
  get: (id) => http(`/api/products/${id}`),
  create: (payload) => http(`/api/products`, { method: "POST", body: JSON.stringify(payload) }),
  update: (id, payload) => http(`/api/products/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  remove: (id) => http(`/api/products/${id}`, { method: "DELETE" }),
  importRows: (rows) => http(`/api/products/import`, { method: "POST", body: JSON.stringify({ rows }) }),
};

// Cột Excel cho Sản phẩm (nhãn ↔ key) — dùng cho Tải mẫu / Nhập / Xuất
export const PRODUCT_XLSX_COLS = [
  { key: "product_code", label: "Mã SP" },
  { key: "product_name", label: "Tên sản phẩm" },
  { key: "product_type", label: "Loại" },
  { key: "production_area", label: "Khu vực SX" },
  { key: "category", label: "Danh mục" },
  { key: "product_group", label: "Nhóm SP" },
  { key: "unit", label: "Đơn vị tính" },
  { key: "barcode_type", label: "Loại mã vạch" },
  { key: "tracking_type", label: "Hình thức theo dõi" },
  { key: "status", label: "Trạng thái" },
  { key: "description", label: "Mô tả" },
];

/* ----------------------------- UI helpers ----------------------------- */
export const StatusBadge = ({ status }) => {
  const active = status === "Hoạt động";
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${active ? "bg-emerald-500" : "bg-rose-500"}`} />
      {status}
    </span>
  );
};

export const Field = ({ label, required, children }) => (
  <div>
    <label className="block text-sm font-medium text-slate-600 mb-1.5">
      {label} {required && <span className="text-rose-500">*</span>}
    </label>
    {children}
  </div>
);

export const inputCls =
  "w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-800 " +
  "focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 transition";
