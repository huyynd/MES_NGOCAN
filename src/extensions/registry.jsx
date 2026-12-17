// src/extensions/registry.jsx — màn / menu của EXTENSION phía web. P2-09 (2026-12-08).
// Spec §2: màn của extension đăng ký vào menu QUA ĐÂY, MesApp.jsx không import thẳng.
// Bật/tắt theo cùng khóa cấu hình với backend (core/lib/settings.js, nhận qua /lookups → settings).
import { Recycle } from "lucide-react";
import RecyclingModule from "./plastic-recycling/RecyclingModule.jsx";

export const WEB_EXTENSIONS = [
  {
    name: "plastic-recycling",
    settingKey: "ext_plastic_recycling",
    // Gắn vào nhóm menu sẵn có "Phế phẩm & Tái chế"
    menu: { group: "grp_scrap", item: { key: "recycling", label: "Quản lý tái chế", icon: Recycle, perm: "recycling", path: "/recycling" } },
    routes: [{ path: "/recycling", Component: RecyclingModule }],
  },
];

/** Extension có đang bật không. Không có khóa → luôn bật. Khóa chưa tải → theo mặc định (BẬT). */
export const extEnabled = (settings, settingKey) => !settingKey || Number(settings?.[settingKey] ?? 1) !== 0;

/** Mục menu của các extension ĐANG BẬT thuộc một nhóm menu. */
export const extMenuItems = (settings, groupKey) => WEB_EXTENSIONS
  .filter((e) => e.menu?.group === groupKey && extEnabled(settings, e.settingKey))
  .map((e) => e.menu.item);

/** Các route của extension ĐANG BẬT. Tắt thì route không được dựng → như trang không tồn tại. */
export const extRoutes = (settings) => WEB_EXTENSIONS
  .filter((e) => extEnabled(settings, e.settingKey))
  .flatMap((e) => e.routes);
