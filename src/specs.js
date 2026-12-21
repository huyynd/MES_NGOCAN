// src/specs.js — thông số kỹ thuật cho Đơn hàng & Kho.
// P2-06: KHÔNG gõ danh sách thông số ở đây — nguồn duy nhất là backend core/lib/specs.js (SPEC_DEFS),
// nạp qua GET /api/specs/definitions khi đăng nhập (MesApp). spec_key (khóa tồn kho) CHỈ backend sinh.
// def: { name, kind: "text"|"select"|"num"|"numunit", unit?, units?, options?, placeholder?, keyIndex }
import { useSyncExternalStore } from "react";

let defs = [];       // thứ tự hiển thị
let keyOrder = [];   // thứ tự trong spec_key
const subs = new Set();

/** Gọi khi tải /specs/definitions xong (MesApp) */
export function setSpecDefinitions(d) {
  if (!d || !Array.isArray(d.defs) || !Array.isArray(d.keyOrder)) throw new Error("Định nghĩa thông số không hợp lệ");
  defs = d.defs; keyOrder = d.keyOrder;
  subs.forEach((fn) => fn());
}

/** Hook: danh sách thông số theo thứ tự hiển thị (rỗng nếu chưa nạp) */
export const useSpecDefs = () => useSyncExternalStore((fn) => { subs.add(fn); return () => subs.delete(fn); }, () => defs);

const names = () => defs.map((d) => d.name);

// tách "120 mm" -> { num: "120", unit: "mm" }
export const splitNU = (v) => {
  const m = String(v ?? "").trim().match(/^([\d.,]+)\s*(\S+)?$/);
  return { num: m?.[1]?.replace(",", ".") || "", unit: (m && m[2]) || "" };
};

// chỉ giữ thông số có giá trị
export const cleanSpecs = (specs = {}) => {
  const o = {};
  for (const n of names()) { const v = specs?.[n]; if (v != null && String(v).trim() !== "") o[n] = String(v).trim(); }
  return o;
};

// nhãn từ spec_key của backend → xếp lại theo thứ tự hiển thị (vd Rộng · Dài như form)
export const specKeyLabel = (key, empty = "—") => {
  const p = String(key || "").split("|");
  const byName = Object.fromEntries(keyOrder.map((n, i) => [n, p[i] || ""]));
  return names().map((n) => byName[n]).filter(Boolean).join(" · ") || empty;
};

// nhãn đầy đủ: "Số lớp: 2 lớp · Chiều dài: 120 mm · ..."
export const specLabel = (specs = {}) => names().filter((n) => specs?.[n]).map((n) => `${n}: ${specs[n]}`).join(" · ");

// nhãn gọn: "2 lớp · 120 mm · 80 mm · 2.5 cem · Lục"
export const specShort = (specs = {}) => names().filter((n) => specs?.[n]).map((n) => specs[n]).join(" · ");
