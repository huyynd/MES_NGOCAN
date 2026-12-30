// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { useState } from "react";
import { useLocation, NavLink } from "react-router-dom";
import { LayoutDashboard, Package, ShoppingCart, Warehouse, Search, Trash2, Upload, Download, RotateCcw, ArrowLeft, Activity, Factory, Settings, ClipboardList, FlaskConical, ChevronDown, Users, Wrench, MapPin, Clock, CalendarDays, QrCode, ScanLine, Shield, ShieldCheck, UserCog, LogOut, GitBranch, Hammer, FileText, Layers, Menu, Recycle, Wallet, Scale, Check, Table2 } from "lucide-react";
import { useAppSettings } from "../appSettings.js";
import { Logo } from "../components.jsx";
import NotificationBell from "../modules/hr/NotificationBell.jsx";
import { extMenuItems } from "../extensions/registry.jsx";

/* ============================== SIDEBAR ============================== */

export function Sidebar({ user, onLogout, collapsed, onToggle, mobileMenuOpen, onCloseMobile }) {
  const location = useLocation();
  const appSettings = useAppSettings();   // P2-09: menu extension ẩn / hiện theo cấu hình, vẽ lại khi đổi
  const allItems = [
    { key: "dashboard", label: "Dashboard", icon: LayoutDashboard, path: "/" },
    {
      key: "grp_sales", label: "Kinh doanh", icon: ShoppingCart,
      children: [
        { key: "orders", label: "Đơn hàng", icon: ShoppingCart, path: "/orders" },
        { key: "deliveries", label: "Phiếu giao hàng", icon: FileText, path: "/deliveries" },
        // Thanh toán / công nợ dùng chung quyền Phiếu giao hàng (trang tự ẩn số tiền nếu không có quyền xem tiền)
        { key: "payment_receipts", label: "Phiếu thanh toán", icon: Wallet, perm: "deliveries", path: "/payment-receipts" },
        { key: "receivables", label: "Báo cáo công nợ", icon: Scale, perm: "deliveries", path: "/receivables" },
      ]
    },
    {
      key: "grp_plan", label: "Kế hoạch", icon: ClipboardList,
      children: [
        { key: "planning", label: "Kế hoạch sản xuất", icon: ClipboardList, path: "/planning" },
        { key: "workschedule", label: "Lịch sản xuất", icon: CalendarDays, path: "/workschedule" },
      ]
    },
    {
      key: "grp_prod", label: "Sản xuất", icon: Factory,
      children: [
        { key: "production", label: "Lệnh sản xuất", icon: Factory, path: "/production" },
        { key: "orderstatus", label: "Lệnh theo trạng thái", icon: Layers, perm: "orderstatus", path: "/orderstatus" },
        { key: "execution", label: "Thực thi sản xuất", icon: Hammer, path: "/execution" },
        { key: "scale", label: "Cân cuộn", icon: Scale, perm: "production", path: "/scale" },
        { key: "prod_output", label: "Sản lượng", icon: Activity, path: "/production/output" },
        { key: "qrlabels", label: "In tem xuất xứ", icon: QrCode, path: "/qrlabels" },
      ]
    },
    {
      key: "grp_scrap", label: "Phế phẩm & Tái chế", icon: Recycle,
      children: [
        { key: "scrap", label: "Ghi nhận phế phẩm", icon: Trash2, perm: "scrap", path: "/scrap" },
        // "Quản lý tái chế" là extension (P2-09) — thêm vào nhóm này từ src/extensions/registry.jsx khi đang bật.
      ]
    },
    {
      key: "grp_inv", label: "Kho", icon: Warehouse,
      children: [
        { key: "inventory", label: "Tồn kho", icon: Warehouse, path: "/inventory" },
        { key: "inv_inbound", label: "Nhập kho", icon: Download, path: "/inventory/inbound" },
        { key: "inv_outbound", label: "Xuất kho", icon: Upload, path: "/inventory/outbound" },
        { key: "inv_transfer", label: "Chuyển kho", icon: RotateCcw, path: "/inventory/transfer" },
        { key: "inv_adjust", label: "Điều chỉnh tồn kho", icon: Wrench, path: "/inventory/adjust" },
      ]
    },
    {
      key: "grp_trace", label: "Truy xuất", icon: Search,
      children: [
        { key: "qrscan", label: "Tra cứu xuất xứ", icon: Search, path: "/qrscan" },
        { key: "trace_lot", label: "Truy xuất lô", icon: ScanLine, path: "/traceability/lot" },
      ]
    },
    {
      key: "grp_rep", label: "Báo cáo", icon: Activity,
      children: [
        { key: "rep_director", label: "Báo cáo giám đốc", icon: LayoutDashboard, perm: "rep_director", path: "/reports/director" },
        { key: "reports", label: "Báo cáo KPI", icon: Activity, path: "/reports" },
        { key: "rep_inv", label: "Báo cáo kho", icon: Warehouse, path: "/reports/inventory" },
        { key: "rep_employee", label: "Hiệu suất nhân viên", icon: Users, path: "/reports/employees" },
      ]
    },
    // [HR-G1] Chấm công — 2026-10-22, CHƯA PHÁT HÀNH
    {
      key: "grp_hr", label: "Chấm công & Nghỉ phép", icon: Clock,
      children: [
        { key: "hr_inbox", label: "Cần xử lý", icon: Check, path: "/hr/inbox", perm: "hr_attendance" }, // [HR-G3]
        { key: "hr_leave_list", label: "Đơn nghỉ", icon: FileText, path: "/hr/leave", perm: "hr_leave" }, // [HR-G4]
        { key: "hr_leave_balances", label: "Số dư phép", icon: Layers, path: "/hr/leave-balances", perm: "hr_leave" }, // [HR-G4]
        { key: "hr_timesheet", label: "Bảng công tháng", icon: Table2, path: "/hr/timesheet", perm: "hr_attendance" }, // [HR-G5]
        { key: "hr_days", label: "Ngày công", icon: CalendarDays, path: "/hr/days", perm: "hr_attendance" }, // [HR-G3]
        { key: "hr_shifts_plan", label: "Phân ca", icon: Clock, path: "/hr/shift-plan", perm: "hr_attendance" }, // [HR-G3]
        { key: "hr_punches", label: "Lịch sử chấm công", icon: ClipboardList, path: "/hr/punches", perm: "hr_attendance" }, // [HR-G2]
        { key: "hr_units", label: "Đơn vị sản xuất", icon: Users, path: "/hr/units", perm: "hr_config" }, // tổ · tổ trưởng · nhân viên · ca
        { key: "hr_config", label: "Cấu hình chấm công", icon: Settings, path: "/hr/config", perm: "hr_config" },
      ]
    },
    {
      key: "grp_master", label: "Thông tin chung", icon: Package,
      children: [
        { key: "products", label: "Sản phẩm", icon: Package, path: "/products" },
        { key: "bom", label: "Định mức (BOM)", icon: FlaskConical, path: "/bom" },
        { key: "process", label: "Quy trình công nghệ", icon: GitBranch, path: "/process" },
        { key: "md:machines", label: "Máy móc", icon: Wrench, path: "/master-data/machines", perm: "md_machines" },
        { key: "md:employees", label: "Nhân viên", icon: Users, path: "/master-data/employees", perm: "md_employees" },
        { key: "md:shifts", label: "Ca làm việc", icon: Clock, path: "/master-data/shifts", perm: "md_shifts" },
        { key: "md:warehouses", label: "Kho (danh mục)", icon: Warehouse, path: "/master-data/warehouses", perm: "md_warehouses" },
        { key: "md:zones", label: "Khu vực", icon: MapPin, path: "/master-data/zones", perm: "md_zones" },
        { key: "md:locations", label: "Vị trí lưu trữ", icon: MapPin, path: "/master-data/locations", perm: "md_locations" },
        { key: "md:customers", label: "Khách hàng", icon: Users, path: "/master-data/customers", perm: "md_customers" },
        { key: "settings", label: "Cài đặt hệ thống", icon: Settings, path: "/settings", adminOnly: true },
      ]
    },
    {
      key: "grp_sys", label: "Quản trị hệ thống", icon: Shield,
      children: [
        { key: "users", label: "Tài khoản", icon: UserCog, perm: "sys_users", path: "/users" },
        { key: "md:roles", label: "Vai trò", icon: Shield, path: "/master-data/roles", perm: "md_roles" },
        { key: "permissions", label: "Phân quyền hệ thống", icon: ShieldCheck, perm: "sys_permissions", path: "/permissions" },
      ]
    }
  ];

  const isAdmin = !!user?.is_admin;

  const checkPerm = (it) => {
    if (isAdmin || it.always) return true;
    if (it.adminOnly) return false;
    const v = user?.permissions?.[it.perm || it.key]?.view;
    return v === 'ALLOW' || v === true || v?.status === 'ALLOW';
  };

  const items = allItems.map(it => {
    if (it.children) {
      // P2-09: thêm mục menu của extension ĐANG BẬT vào đúng nhóm, rồi lọc quyền như mọi mục khác.
      // Tắt extension thì mục không có mặt ngay từ đầu → ẩn với CẢ admin (tắt module = không ai thấy).
      return { ...it, children: [...it.children, ...extMenuItems(appSettings, it.key)].filter(checkPerm) };
    }
    return it;
  }).filter(it => {
    if (it.children) return it.children.length > 0;
    return checkPerm(it);
  });

  const [expanded, setExpanded] = useState({});
  const [search, setSearch] = useState("");
  const isSearchActive = search.trim().length > 0;

  const filteredItems = items.map(it => {
    const term = search.toLowerCase();
    if (it.children) {
      const matchC = it.children.filter(c => c.label.toLowerCase().includes(term));
      if (matchC.length > 0 || it.label.toLowerCase().includes(term)) {
        return { ...it, children: matchC.length > 0 ? matchC : it.children };
      }
      return null;
    }
    return it.label.toLowerCase().includes(term) ? it : null;
  }).filter(Boolean);

  const itemCls = (isActive) =>
    `w-full flex items-center ${collapsed ? "justify-center" : "gap-3 px-3"} py-2.5 rounded-lg text-sm font-medium transition-colors duration-200 ${isActive ? "bg-primary text-primary-foreground" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`;

  return (
    <>
      {mobileMenuOpen && (
        <div className="fixed inset-0 bg-slate-900/50 z-40 md:hidden" onClick={onCloseMobile} />
      )}
      <aside className={`fixed inset-y-0 left-0 z-50 transform ${mobileMenuOpen ? "translate-x-0" : "-translate-x-full"} md:relative md:translate-x-0 ${collapsed ? "md:w-16 w-60" : "w-64"} shrink-0 glass-panel text-slate-600 h-screen flex flex-col transition-[width] duration-300 shadow-glass`}>
        <div className={`px-4 py-4 border-b border-border shrink-0 flex items-center ${collapsed ? 'justify-center' : 'gap-3'} transition-colors`}>
          <button onClick={onToggle} className="hidden md:block p-1 shrink-0 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded transition" title="Thu gọn/Mở rộng menu">
            <Menu size={20} />
          </button>
          <button onClick={onCloseMobile} className="md:hidden p-1 shrink-0 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded transition" title="Đóng menu">
            <ArrowLeft size={20} />
          </button>
          {!collapsed && (
            <div className="flex-1 flex flex-col items-center pr-6">
              <Logo className="max-h-16 max-w-full w-auto object-contain" />
              <div className="text-[11px] text-slate-400 mt-0.5">Hệ thống MES</div>
            </div>
          )}
        </div>
        {!collapsed && (
          <div className="px-3 py-3 border-b border-slate-100 shrink-0">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-2.5 text-slate-400" />
              <input
                value={search} onChange={e => setSearch(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                placeholder="Tìm module…"
              />
            </div>
          </div>
        )}
        <nav className={`nav-scroll flex-1 min-h-0 overflow-y-auto ${collapsed ? "px-2" : "px-3"} py-4 space-y-1`}>
          {filteredItems.map((it, idx) => {
            const Icon = it.icon;
            if (it.children) {
              const childActive = it.children.some((c) => location.pathname.startsWith(c.path));
              const open = isSearchActive || (expanded[it.key] ?? childActive);
              return (
                <div key={it.key}>
                  <button onClick={() => { if (!collapsed) setExpanded((e) => ({ ...e, [it.key]: !(e[it.key] ?? childActive) })) }}
                    className={itemCls(false)} title={collapsed ? it.label : undefined}>
                    <Icon size={18} className="shrink-0" />
                    {!collapsed && <span className="flex-1 text-left truncate">{it.label}</span>}
                    {!collapsed && <ChevronDown size={16} className={`transition ${open ? "rotate-180" : ""}`} />}
                  </button>
                  {open && !collapsed && (
                    <div className="mt-1 ml-4 pl-3 border-l border-slate-200 space-y-1">
                      {it.children.map((c) => (
                        <NavLink key={c.key} to={c.path} end={true} onClick={() => onCloseMobile?.()}
                          className={({ isActive }) => {
                            const active = isActive || (c.key === 'products' && location.pathname.startsWith('/products'));
                            return `w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition ${active ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-blue-50 hover:text-blue-700"}`;
                          }}>
                          <c.icon size={15} className="shrink-0" /> <span className="truncate">{c.label}</span>
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            return (
              <NavLink key={it.key} to={it.path} end={it.key !== 'products'} onClick={() => onCloseMobile?.()} className={({ isActive }) => itemCls(isActive || (it.key === 'products' && location.pathname.startsWith('/products')))} title={collapsed ? it.label : undefined}>
                <Icon size={18} className="shrink-0" />
                {!collapsed && <span className="truncate">{it.label}</span>}
              </NavLink>
            );
          })}
        </nav>
        <div className={`px-4 py-3 border-t border-slate-100 shrink-0 ${collapsed ? "flex flex-col items-center gap-3 px-2" : ""}`}>
          <div className={`flex items-center gap-2 ${collapsed ? "justify-center mb-0" : "mb-2"}`}>
            <div className="w-8 h-8 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0" title={collapsed ? (user?.full_name || user?.username) : undefined}>
              {(user?.full_name || user?.username || "?").charAt(0).toUpperCase()}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-800 truncate">{user?.full_name || user?.username}</div>
                <div className="text-[11px] text-slate-400 truncate">{user?.role_name || (user?.is_admin ? "Quản trị" : "—")}</div>
              </div>
            )}
            {!collapsed && <NotificationBell />}{/* [HR-G4] chuông thông báo */}
          </div>
          <button onClick={onLogout} className={`flex items-center justify-center gap-2 rounded-lg text-sm text-slate-500 hover:bg-rose-50 hover:text-rose-600 transition ${collapsed ? "w-10 h-10 p-0" : "w-full px-3 py-2"}`} title={collapsed ? "Đăng xuất" : undefined}>
            <LogOut size={16} className="shrink-0" /> {!collapsed && "Đăng xuất"}
          </button>
        </div>
      </aside>
    </>
  );
}
