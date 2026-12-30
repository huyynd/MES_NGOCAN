import React, { useState, useEffect, lazy, Suspense } from "react";
import { toast } from "./src/ui.js";
import { Routes, Route, useNavigate, Navigate, useLocation, useParams } from "react-router-dom";
import { Menu } from "lucide-react";
import { getLookups, getSpecDefinitions, auth, setToken } from "./src/mesApi.js";
import { setAppSettings, useAppSettings } from "./src/appSettings.js";
import { setSpecDefinitions } from "./src/specs.js";
import Login from "./src/Login.jsx";
import ChangePasswordRequired from "./src/ChangePasswordRequired.jsx";
import { PermProvider } from "./src/perm.jsx";
import { extRoutes } from "./src/extensions/registry.jsx";
import { Logo } from "./src/components.jsx";
import { Sidebar } from "./src/app/Sidebar.jsx";
import { ProductList } from "./src/modules/products/ProductList.jsx";
import { ProductForm } from "./src/modules/products/ProductForm.jsx";
import { ProductDetail } from "./src/modules/products/ProductDetail.jsx";
import { Dashboard } from "./src/app/Dashboard.jsx";

const SettingsScreen = lazy(() => import("./src/modules/masterData/SettingsScreen.jsx"));
const UsersModule = lazy(() => import("./src/modules/auth/Users.jsx"));
const PermissionsModule = lazy(() => import("./src/modules/auth/PermissionEditor.jsx"));
const RolesModule = lazy(() => import("./src/modules/auth/Roles.jsx"));
const ProductionModule = lazy(() => import("./src/modules/production/Production.jsx"));
const ExecutionModule = lazy(() => import("./src/modules/production/Execution.jsx"));
const ScaleStation = lazy(() => import("./src/modules/production/ScaleStation.jsx"));
const PlanningModule = lazy(() => import("./src/modules/production/Planning.jsx"));
const OrderStatusModule = lazy(() => import("./src/modules/production/Planning.jsx").then((m) => ({ default: m.OrderStatusModule })));
const WorkScheduleModule = lazy(() => import("./src/modules/production/WorkSchedule.jsx"));
const InventoryModule = lazy(() => import("./src/modules/inventory/Inventory.jsx"));
const InboundModule = lazy(() => import("./src/modules/inventory/InboundModule.jsx"));
const OutboundModule = lazy(() => import("./src/modules/inventory/OutboundModule.jsx"));
const TransferModule = lazy(() => import("./src/modules/inventory/TransferModule.jsx"));
const AdjustModule = lazy(() => import("./src/modules/inventory/AdjustModule.jsx"));
const TraceabilityLot = lazy(() => import("./src/modules/inventory/TraceabilityLot.jsx"));
const QrLabelsModule = lazy(() => import("./src/modules/inventory/QrLabels.jsx"));
const QrScanModule = lazy(() => import("./src/modules/inventory/QrScan.jsx"));
const MasterDataScreen = lazy(() => import("./src/modules/masterData/MasterData.jsx"));
const BomModule = lazy(() => import("./src/modules/engineering/Bom.jsx"));
const ProcessModule = lazy(() => import("./src/modules/engineering/Process.jsx"));
const OrdersModule = lazy(() => import("./src/modules/sales/Orders.jsx"));
const DeliveriesModule = lazy(() => import("./src/modules/sales/Deliveries.jsx"));
const PaymentReceiptsModule = lazy(() => import("./src/modules/sales/PaymentReceipts.jsx"));
const ReceivablesModule = lazy(() => import("./src/modules/sales/Receivables.jsx"));
const ReportsModule = lazy(() => import("./src/modules/reports/Reports.jsx"));
const DirectorReport = lazy(() => import("./src/modules/reports/DirectorReport.jsx"));
const InventoryReport = lazy(() => import("./src/modules/reports/InventoryReport.jsx"));
const EmployeeReport = lazy(() => import("./src/modules/reports/EmployeeReport.jsx"));
const OutputReport = lazy(() => import("./src/modules/production/OutputReport.jsx"));
const ScrapModule = lazy(() => import("./src/modules/production/ScrapModule.jsx"));
// Chấm công & Nghỉ phép
const HrScreen = lazy(() => import("./src/modules/hr/HrPage.jsx").then((m) => ({ default: m.HrScreen })));
const ProductionUnits = lazy(() => import("./src/modules/hr/ProductionUnits.jsx"));
const HrConfig = lazy(() => import("./src/modules/hr/HrConfig.jsx"));
const PunchHistory = lazy(() => import("./src/modules/hr/PunchHistory.jsx"));
const HrInbox = lazy(() => import("./src/modules/hr/HrInbox.jsx"));
const WorkdayList = lazy(() => import("./src/modules/hr/WorkdayList.jsx"));
const ShiftPlanner = lazy(() => import("./src/modules/hr/ShiftPlanner.jsx"));
const LeaveRequests = lazy(() => import("./src/modules/hr/LeaveRequests.jsx"));
const LeaveBalances = lazy(() => import("./src/modules/hr/LeaveBalances.jsx"));
const Timesheet = lazy(() => import("./src/modules/hr/Timesheet.jsx"));
// P2-09: màn của extension (tái chế…) KHÔNG import thẳng ở đây — lấy menu / route qua registry (spec §2).

/* =====================================================================
   MES — Quản lý Sản phẩm & Dashboard (single-file demo)
   - Mock API thay cho backend Node/Express khi chạy artifact.
   - Trọng tâm: ProductForm xử lý thêm/xóa dòng "Thuộc tính sản phẩm".
   ===================================================================== */

/* =============================== ROOT APP =============================== */
// Lấy `entity` từ URL cho MasterDataScreen. Định nghĩa NGOÀI MesApp: đặt bên trong thì mỗi lần
// MesApp vẽ lại sẽ tạo component mới → màn danh mục bị dựng lại, mất chữ đang gõ / vị trí cuộn (M-01)
function MasterDataWrapper(props) {
  const { entity } = useParams();
  return <MasterDataScreen {...props} entity={entity} />;
}

export default function MesApp() {
  const navigate = useNavigate();
  const appSettings = useAppSettings();   // P2-09: route extension chỉ dựng khi đang bật
  const [authLoading, setAuthLoading] = useState(true);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Focus ID cho các danh sách (nếu có, để highlight)
  const [detailId, setDetailId] = useState(null);
  const [detailBack, setDetailBack] = useState("/");
  const [productEditId, setProductEditId] = useState(null);
  const [productCopyId, setProductCopyId] = useState(null);
  const [focusOrderId, setFocusOrderId] = useState(null);
  const [prodOrderBack, setProdOrderBack] = useState(null);
  const [focusSalesOrderId, setFocusSalesOrderId] = useState(null);
  const [deliveryOrderId, setDeliveryOrderId] = useState(null);

  // Tab state
  const [planningTab, setPlanningTab] = useState("orders");

  const [lookups, setLookups] = useState(null);
  const [lookupsErr, setLookupsErr] = useState("");
  const [lookupsTry, setLookupsTry] = useState(0);
  const [user, setUser] = useState(null);
  const location = useLocation();

  // Load user từ token
  useEffect(() => {
    const token = typeof localStorage !== "undefined" ? localStorage.getItem("mes_token") : "";
    if (!token) {
      setAuthLoading(false);
      return;
    }
    auth.me().then((r) => setUser(r.user)).catch(() => { setToken(""); setUser(null); }).finally(() => setAuthLoading(false));
  }, []);

  const logout = () => { auth.logout().catch(() => { }); setToken(""); setUser(null); navigate("/"); };

  // Nạp dữ liệu lookup (sản phẩm, khách, máy, kho...) sau khi đăng nhập,
  // và làm mới mỗi khi đổi màn để các dropdown luôn có dữ liệu mới nhất.
  useEffect(() => {
    // P2-06: định nghĩa thông số nạp CÙNG lúc — đặt xong trước setLookups để các nhãn thông số vẽ lại đúng.
    if (user) Promise.all([getLookups(), getSpecDefinitions()]).then(([d, sd]) => { setSpecDefinitions(sd); setLookups(d); setAppSettings(d?.settings); setLookupsErr(""); }).catch((e) => {
      // G-06: lỗi nạp danh mục → báo (1 thông báo, không lặp mỗi lần đổi màn); chưa có dữ liệu thì màn hiện nút Thử lại
      setLookupsErr(e.message || "Lỗi máy chủ");
      toast.error("Không tải được dữ liệu danh mục: " + e.message, { id: "lookups-err" });
    });
  }, [user, location.pathname, lookupsTry]);

  // Khi đăng nhập: nếu không có quyền xem Dashboard → vào thẳng màn đầu tiên được phép
  useEffect(() => {
    if (!user || user.is_admin || location.pathname !== "/") return;
    const perms = user.permissions || {};
    if (perms.dashboard?.view === 'ALLOW' || perms.dashboard?.view === true || perms.dashboard?.view?.status === 'ALLOW') return;
    const order = [
      { key: "execution", path: "/execution" }, { key: "production", path: "/production" },
      { key: "planning", path: "/planning" }, { key: "orders", path: "/orders" },
      { key: "deliveries", path: "/deliveries" }, { key: "products", path: "/products" },
      { key: "bom", path: "/bom" }, { key: "process", path: "/process" },
      { key: "inventory", path: "/inventory" }, { key: "qrlabels", path: "/qrlabels" },
      { key: "qrscan", path: "/qrscan" }, { key: "workschedule", path: "/workschedule" },
      { key: "md_customers", path: "/master-data/customers" },
      { key: "md_employees", path: "/master-data/employees" },
      { key: "md_machines", path: "/master-data/machines" },
      { key: "md_shifts", path: "/master-data/shifts" },
      { key: "md_warehouses", path: "/master-data/warehouses" },
      { key: "md_locations", path: "/master-data/locations" },
      { key: "md_roles", path: "/master-data/roles" },
      { key: "masterdata", path: "/master-data/customers" }, // backward compat
    ];
    const first = order.find((k) => perms[k.key]?.view === 'ALLOW' || perms[k.key]?.view === true);
    if (first) navigate(first.path, { replace: true });
  }, [user, location.pathname, navigate]);

  // Điều hướng chéo module
  const goProductDetail = (id, back = "/products") => { setDetailId(id); setDetailBack(back); navigate("/products/detail"); };
  const goProductionOrder = (id) => { setFocusOrderId(id); setProdOrderBack(location.pathname); navigate("/production"); };
  const goSalesOrder = (id) => { setFocusSalesOrderId(id); navigate("/orders"); };
  const goNewDelivery = (id) => { setDeliveryOrderId(id); navigate("/deliveries"); };

  const needLookups = (Comp) =>
    lookups ? <Comp lookups={lookups} /> : loadingEl;
  const loadingEl = lookupsErr
    ? <div className="text-sm py-10 text-rose-600">Không tải được dữ liệu danh mục ({lookupsErr}). <button onClick={() => setLookupsTry((n) => n + 1)} className="btn-ghost ml-2">Thử lại</button></div>
    : <div className="text-slate-400 text-sm py-10">Đang tải dữ liệu…</div>;

  if (authLoading) return <div className="min-h-screen flex items-center justify-center text-slate-400 text-sm">Đang tải…</div>;
  if (!user) return <Login onLogin={setUser} />;
  // S1-26 — tài khoản còn dùng mật khẩu mặc định: bắt đổi, không vào được màn nào khác.
  // Backend cũng chặn (403 PASSWORD_CHANGE_REQUIRED) nên không lách được bằng cách gọi API trực tiếp.
  if (user.must_change_password) {
    return <ChangePasswordRequired user={user} onDone={() => setUser(null)} />;
  }

  return (
    <PermProvider user={user}>
      <div className="flex flex-col md:flex-row h-screen overflow-hidden bg-slate-50 font-sans text-slate-900 relative">
        <Sidebar user={user} onLogout={logout} collapsed={sidebarHidden} onToggle={() => setSidebarHidden(!sidebarHidden)} mobileMenuOpen={mobileMenuOpen} onCloseMobile={() => setMobileMenuOpen(false)} />

        <main className="flex-1 flex flex-col relative overflow-hidden">
          {/* Mobile Header */}
          <div className="md:hidden flex items-center justify-between px-4 py-3 bg-white border-b border-slate-200 shrink-0 z-30 shadow-sm">
            <div className="flex items-center gap-3">
              <button onClick={() => setMobileMenuOpen(true)} className="p-1 text-slate-500 hover:bg-slate-100 rounded">
                <Menu size={20} />
              </button>
              <Logo className="h-9" />
            </div>
            <div className="w-8 h-8 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold">
              {(user?.full_name || user?.username || "?").charAt(0).toUpperCase()}
            </div>
          </div>

          <div className="nav-scroll flex-1 overflow-y-auto p-4 md:p-8 relative">
            {/* P2-12: các màn nạp khi mở (React.lazy) */}
            <Suspense fallback={<div className="py-16 text-center text-sm text-slate-400">Đang tải màn hình…</div>}>
            <Routes>
              <Route path="/" element={<Dashboard onNav={navigate} onOpenOrder={goSalesOrder} onOpenProductionOrder={goProductionOrder} />} />
              <Route path="/products" element={<ProductList
                onCreate={() => { setProductEditId(null); setProductCopyId(null); navigate("/products/form"); }}
                onCopy={(id) => { setProductEditId(null); setProductCopyId(id); navigate("/products/form"); }}
                onOpen={(id) => { setDetailId(id); setDetailBack("/products"); navigate("/products/detail"); }}
              />} />
              <Route path="/products/form" element={lookups ? <ProductForm productId={productEditId} copyId={productCopyId} lookups={lookups}
                onBack={() => { setProductCopyId(null); navigate(productEditId ? "/products/detail" : "/products"); }}
                onSaved={(newId) => { setProductCopyId(null); if (newId) { setDetailId(newId); setDetailBack("/products"); } navigate(productEditId || newId ? "/products/detail" : "/products"); }}
              /> : loadingEl} />
              <Route path="/products/detail" element={lookups ? <ProductDetail id={detailId} onBack={() => navigate(detailBack)}
                onDeleted={() => navigate(detailBack)} onOpenOrder={goSalesOrder} onOpenProductionOrder={goProductionOrder} lookups={lookups}
              /> : loadingEl} />

              <Route path="/planning" element={lookups ? <PlanningModule lookups={lookups} onOpenOrder={goProductionOrder} onOpenProduct={(id) => goProductDetail(id, "/planning")} initialTab={planningTab} onTabChange={setPlanningTab} /> : loadingEl} />
              <Route path="/production" element={lookups ? <ProductionModule lookups={lookups} focusId={focusOrderId} onFocusConsumed={() => setFocusOrderId(null)} onOpenSalesOrder={goSalesOrder}
                onExit={prodOrderBack ? () => { const b = prodOrderBack; setProdOrderBack(null); navigate(b); } : null} /> : loadingEl} />
              <Route path="/orderstatus" element={lookups ? <OrderStatusModule lookups={lookups} onOpenOrder={goProductionOrder} /> : loadingEl} />
              <Route path="/execution" element={needLookups(ExecutionModule)} />
              <Route path="/scale" element={needLookups(ScaleStation)} />
              <Route path="/scrap" element={<ScrapModule onOpenOrder={goProductionOrder} />} />
              {/* P2-09: route của extension đang bật (tái chế…) — tắt thì không dựng, như trang không tồn tại */}
              {extRoutes(appSettings).map(({ path, Component }) => <Route key={path} path={path} element={<Component />} />)}
              <Route path="/production/output" element={lookups ? <OutputReport lookups={lookups} /> : loadingEl} />
              <Route path="/inventory" element={lookups ? <InventoryModule lookups={lookups} onOpenProduct={(id) => goProductDetail(id, "/inventory")} /> : loadingEl} />
              <Route path="/inventory/inbound" element={lookups ? <InboundModule lookups={lookups} /> : loadingEl} />
              <Route path="/inventory/outbound" element={lookups ? <OutboundModule lookups={lookups} /> : loadingEl} />
              <Route path="/inventory/transfer" element={lookups ? <TransferModule lookups={lookups} /> : loadingEl} />
              <Route path="/inventory/adjust" element={lookups ? <AdjustModule lookups={lookups} /> : loadingEl} />
              <Route path="/traceability/lot" element={<TraceabilityLot />} />
              <Route path="/master-data/roles" element={<RolesModule />} />
              <Route path="/settings" element={<SettingsScreen />} />
              <Route path="/hr/units" element={<HrScreen><ProductionUnits /></HrScreen>} />
              <Route path="/hr/config" element={<HrScreen><HrConfig /></HrScreen>} />{/* [HR-G1] CHƯA PHÁT HÀNH */}
              <Route path="/hr/punches" element={<HrScreen><PunchHistory /></HrScreen>} />{/* [HR-G2] CHƯA PHÁT HÀNH */}
              <Route path="/hr/inbox" element={<HrScreen><HrInbox /></HrScreen>} />{/* [HR-G3] CHƯA PHÁT HÀNH */}
              <Route path="/hr/days" element={<HrScreen><WorkdayList /></HrScreen>} />{/* [HR-G3] */}
              <Route path="/hr/shift-plan" element={<HrScreen><ShiftPlanner /></HrScreen>} />{/* [HR-G3] */}
              <Route path="/hr/leave" element={<HrScreen><LeaveRequests /></HrScreen>} />{/* [HR-G4] CHƯA PHÁT HÀNH */}
              <Route path="/hr/leave-balances" element={<HrScreen><LeaveBalances /></HrScreen>} />{/* [HR-G4] */}
              <Route path="/hr/timesheet" element={<HrScreen><Timesheet /></HrScreen>} />{/* [HR-G5] CHƯA PHÁT HÀNH */}
              <Route path="/master-data/:entity" element={lookups ? <MasterDataWrapper lookups={lookups} onOpenOrder={goSalesOrder} onOpenProductionOrder={goProductionOrder} /> : loadingEl} />
              <Route path="/workschedule" element={needLookups(WorkScheduleModule)} />
              <Route path="/qrlabels" element={<QrLabelsModule />} />
              <Route path="/qrscan" element={<QrScanModule />} />
              <Route path="/reports" element={needLookups(ReportsModule)} />
              <Route path="/reports/director" element={<DirectorReport />} />
              <Route path="/reports/inventory" element={lookups ? <InventoryReport lookups={lookups} /> : loadingEl} />
              <Route path="/reports/employees" element={<EmployeeReport />} />
              <Route path="/permissions" element={<PermissionsModule />} />
              <Route path="/users" element={needLookups(UsersModule)} />
              <Route path="/bom" element={needLookups(BomModule)} />
              <Route path="/process" element={needLookups(ProcessModule)} />
              <Route path="/orders" element={lookups ? <OrdersModule lookups={lookups} focusId={focusSalesOrderId} onFocusConsumed={() => setFocusSalesOrderId(null)} onCreateDelivery={goNewDelivery} onOpenProductionOrder={goProductionOrder} /> : loadingEl} />
              <Route path="/deliveries" element={lookups ? <DeliveriesModule lookups={lookups} focusOrderId={deliveryOrderId} onFocusConsumed={() => setDeliveryOrderId(null)} onOpenOrder={goSalesOrder} onOpenProductionOrder={goProductionOrder} /> : loadingEl} />
              <Route path="/payment-receipts" element={lookups ? <PaymentReceiptsModule lookups={lookups} /> : loadingEl} />
              <Route path="/receivables" element={lookups ? <ReceivablesModule lookups={lookups} /> : loadingEl} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
          </div>
        </main>

      </div>
    </PermProvider>
  );
}
