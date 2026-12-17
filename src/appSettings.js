// Cài đặt hệ thống dùng chung cho mọi màn (nguồn: /lookups → settings, backend core/lib/settings.js).
// MẶC ĐỊNH = giá trị trước đây gắn cứng → trong lúc chưa tải xong (hoặc tải lỗi) app vẫn chạy như cũ.
// Riêng ngưỡng công nợ KHÔNG dùng mặc định ở đây — các màn công nợ lấy từ API công nợ (S-12: chưa có thì hiện "—").
import { useSyncExternalStore } from "react";

export const SETTING_DEFAULTS = {
  vat_percent: 8,
  urgent_days: 5,
  priority_top: 5,
  scrap_alert_percent: 5,
  schedule_lock_days: 3,
  near_min_percent: 120,
  // P2-10: thông tin công ty lấy từ backend (Cài đặt hệ thống) — không gõ cứng của khách nào ở đây.
  company_name: "",
  company_tax: "",
  company_address: "",
  company_phone: "",
  company_bank: "",
  company_email: "",
  ext_plastic_recycling: 1,   // P2-09: module Tái chế — 1 bật (mặc định, như cũ), 0 tắt
};

let current = SETTING_DEFAULTS;
const subs = new Set();

/** Gọi khi tải lookups xong (MesApp) hoặc sau khi lưu ở màn Cài đặt */
export function setAppSettings(s) {
  if (!s) return;
  current = { ...SETTING_DEFAULTS, ...s };
  subs.forEach((fn) => fn());
}

/** Hook: const s = useAppSettings(); s.vat_percent … (tự vẽ lại khi cài đặt đổi) */
export function useAppSettings() {
  return useSyncExternalStore((fn) => { subs.add(fn); return () => subs.delete(fn); }, () => current);
}

export const getAppSettings = () => current;
