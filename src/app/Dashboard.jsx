// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { useState, useEffect } from "react";
import { ShoppingCart, CheckCircle2, Activity, Cog, Factory, ClipboardList, Database } from "lucide-react";
import { getDashboard } from "../mesApi.js";
import { usePerm } from "../perm.jsx";
import { fmt, fmtDate, statusClass, dueTone } from "../ui.js";
import { ListHeader, LoadError } from "../components.jsx";

/* ============================== DASHBOARD ============================== */
const KPI_COLOR = {
  emerald: "bg-emerald-50 text-emerald-600", blue: "bg-blue-50 text-blue-600",
  amber: "bg-amber-50 text-amber-600", rose: "bg-rose-50 text-rose-600",
};

/* Icon máy công nghiệp (SVG tự vẽ) */
const MachineBlow = ({ size = 24, className = "" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <ellipse cx="12" cy="4.5" rx="3" ry="2.2" />
    <path d="M9.2 5.2 C 9 9, 9.8 11, 10 13" />
    <path d="M14.8 5.2 C 15 9, 14.2 11, 14 13" />
    <rect x="4.5" y="13" width="15" height="7" rx="1.5" />
    <path d="M7.5 16.5 h3.5" />
    <circle cx="16" cy="16.8" r="1.1" />
    <path d="M3 20.5 h18" />
  </svg>
);
const MachineCut = ({ size = 24, className = "" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.5" />
    <path d="M2 12 h20" />
    <path d="M8 12 V6 h7" />
    <path d="M15 6 v2.6" />
    <path d="M13.6 8.6 h2.8 l-1.4 2.2 z" fill="currentColor" stroke="none" />
    <circle cx="7" cy="16.7" r="1.1" />
    <circle cx="17" cy="16.7" r="1.1" />
  </svg>
);
const machineIconOf = (m) => {
  const s = `${m.factory || ""} ${m.name || ""} ${m.machine_type || ""}`;
  if (/c[ắa]t/i.test(s)) return MachineCut;
  return MachineBlow; // thổi / HD / mặc định
};
const workshopRank = (f) => /th[ổô]i/i.test(f || "") ? 0 : /c[ắa]t/i.test(f || "") ? 1 : 2;

export function Dashboard({ onNav, onOpenOrder, onOpenProductionOrder }) {
  const { fpermSecret } = usePerm();
  const showMoney = fpermSecret("deliveries", "amounts") !== "hidden";
  const [data, setData] = useState(null);
  const [loadErr, setLoadErr] = useState(""); const [tryN, setTryN] = useState(0);
  useEffect(() => { getDashboard().then(setData).catch((e) => setLoadErr(e.message || "Lỗi máy chủ")); }, [tryN]);
  if (!data) return loadErr
    ? <LoadError className="mt-6" message={`Không tải được số liệu tổng quan (${loadErr})`} onRetry={() => { setLoadErr(""); setTryN((n) => n + 1); }} />
    : <div className="text-slate-400 text-sm py-10">Đang tải số liệu…</div>;

  const { kpi, machines, in_progress, due_soon, status_breakdown, overdue_payments = [], finance, debt_bad_days: badDays = 30 } = data;
  const kpis = [
    { label: "Đơn hàng đang mở", value: kpi.open_orders, icon: ShoppingCart, color: "blue", nav: "orders" },
    { label: "Lệnh SX đang chạy", value: kpi.po_active, icon: Factory, color: "amber", nav: "production" },
    { label: "Lệnh SX hoàn thành", value: kpi.po_done, icon: CheckCircle2, color: "emerald", nav: "production" },
    { label: "Dòng đơn chờ kế hoạch", value: kpi.demand_pending, icon: ClipboardList, color: "rose", nav: "planning" },
  ];
  const busy = machines.filter((m) => m.current_task).length;

  return (
    <div className="space-y-6">
      <ListHeader title="Tổng quan" />

      {/* KPI — click để mở app liên quan */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((k) => (
          <button key={k.label} onClick={() => onNav?.(k.nav)}
            className="bg-white rounded-xl border border-slate-200 p-5 text-left hover:border-blue-300 hover:shadow-sm transition group">
            <div className={`w-10 h-10 rounded-lg flex items-center justify-center mb-3 ${KPI_COLOR[k.color]}`}><k.icon size={20} /></div>
            <div className="text-2xl font-bold text-slate-800">{fmt(k.value)}</div>
            <div className="text-sm text-slate-500 mt-1 group-hover:text-blue-600">{k.label} →</div>
          </button>
        ))}
      </div>

      {/* Kế toán — chỉ admin/quản lý/kế toán (theo quyền field tiền) */}
      {showMoney && finance && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
            <Database size={16} className="text-blue-500" />
            <h2 className="text-sm font-semibold text-slate-700">Kế toán · Công nợ</h2>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-slate-100">
            {[
              { label: "Doanh thu (phiếu)", value: finance.revenue, cls: "text-slate-800", sub: `${fmt(finance.note_count)} phiếu` },
              { label: "Đã thu", value: finance.paid, cls: "text-emerald-600", ...(Number(finance.credit) > 0 ? { sub: `gồm ${fmt(finance.credit)} đ trả trước` } : {}) },
              { label: "Còn phải thu (công nợ)", value: finance.debt, cls: "text-rose-600", nav: "receivables" },
              { label: "Phiếu chưa thu đủ", value: finance.unpaid_count, cls: "text-amber-600", isCount: true, nav: "deliveries" },
            ].map((c) => (
              <button key={c.label} onClick={() => c.nav && onNav?.(c.nav)} disabled={!c.nav}
                className={`px-5 py-4 text-left ${c.nav ? "hover:bg-slate-50" : ""}`}>
                <div className="text-xs text-slate-500 mb-1">{c.label}{c.nav ? " →" : ""}</div>
                <div className={`text-xl font-bold ${c.cls}`}>{fmt(c.value)}{c.isCount ? "" : " đ"}</div>
                {c.sub && <div className="text-[11px] text-slate-400 mt-0.5">{c.sub}</div>}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Cảnh báo: phiếu đã giao quá N ngày (app_settings.debt_bad_days) còn nợ — khớp Báo cáo công nợ */}
      {showMoney && overdue_payments.length > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-rose-200 flex items-center gap-2">
            <Activity size={18} className="text-rose-600" />
            <h2 className="text-sm font-semibold text-rose-800">Công nợ quá hạn — {overdue_payments.length} phiếu đã giao trên {badDays} ngày chưa thanh toán đủ</h2>
          </div>
          <div className="divide-y divide-rose-100">
            {overdue_payments.map((d) => (
              <button key={d.id} onClick={() => onNav?.("receivables")} className="w-full grid grid-cols-12 gap-2 px-5 py-2.5 items-center text-left hover:bg-rose-100/50 text-sm">
                <span className="col-span-2 font-medium text-rose-700">{d.note_code}</span>
                <span className="col-span-4 text-slate-700 truncate">{d.customer_name || "—"}</span>
                <span className="col-span-2 text-slate-600">{fmtDate(d.delivery_date)}</span>
                <span className="col-span-2 text-right font-semibold text-slate-800" title={`Tổng phiếu ${fmt(d.total_amount)} đ`}>{showMoney ? `Còn nợ ${fmt(d.due_amount)} đ` : ""}</span>
                <span className="col-span-2 text-right text-rose-600 font-semibold">Trễ {d.days_overdue} ngày</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Lệnh đang sản xuất + tiến độ */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50"><h2 className="text-sm font-semibold text-slate-700">Lệnh đang sản xuất</h2></div>
          <div className="p-5 space-y-4">
            {in_progress.map((o) => {
              const pct = Math.min(100, Math.round((Number(o.produced_qty) / Number(o.quantity)) * 100));
              return (
                <button key={o.id} onClick={() => onOpenProductionOrder?.(o.id)} className="block w-full text-left group">
                  <div className="flex items-center justify-between text-sm mb-1">
                    <span className="font-medium text-slate-700 group-hover:text-blue-600 group-hover:underline">{o.order_code} · {o.product_name}</span>
                    <span className="text-slate-400">{fmt(o.produced_qty)}/{fmt(o.quantity)} ({pct}%)</span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : "bg-amber-500"}`} style={{ width: `${Math.max(pct, 2)}%` }} />
                  </div>
                </button>
              );
            })}
            {!in_progress.length && <div className="text-sm text-slate-400 text-center py-4">Không có lệnh đang sản xuất.</div>}
          </div>
        </div>

        {/* Đơn hàng sắp đến hạn + phân bố trạng thái */}
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700">Đơn hàng sắp đến hạn</h2>
              <div className="flex items-center gap-2.5 text-[11px] text-slate-400">
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" />≤2 ngày</span>
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400" />3–5</span>
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-500" />&gt;5</span>
              </div>
            </div>
            <table className="w-full text-sm">
              <tbody className="divide-y divide-slate-100">
                {due_soon.map((o) => {
                  const tone = dueTone(o.due_date);
                  return (
                    <tr key={o.id || o.order_code} onClick={() => onOpenOrder?.(o.id)} className="cursor-pointer hover:bg-slate-50/70">
                      <td className="pl-5 pr-1 py-2.5"><span className={`inline-block w-2.5 h-2.5 rounded-full ${tone.dot}`} title={tone.label} /></td>
                      <td className="px-2 py-2.5 font-medium text-blue-600 hover:underline">{o.order_code}</td>
                      <td className="px-2 py-2.5 text-slate-600 truncate max-w-[140px]">{o.customer_name}</td>
                      <td className={`px-2 py-2.5 font-medium ${tone.text}`}>{fmtDate(o.due_date)}</td>
                      <td className="px-2 py-2.5"><span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${tone.soft}`}>{tone.label}</span></td>
                      <td className="px-5 py-2.5"><span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${statusClass(o.status)}`}>{o.status}</span></td>
                    </tr>
                  );
                })}
                {!due_soon.length && <tr><td className="px-5 py-4 text-slate-400" colSpan={6}>Không có đơn hàng mở.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50"><h2 className="text-sm font-semibold text-slate-700">Phân bố trạng thái lệnh SX</h2></div>
            <div className="p-5 flex flex-wrap gap-2">
              {status_breakdown.map((s) => (
                <button key={s.status} onClick={() => onNav?.("production")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium hover:ring-2 hover:ring-blue-200 transition ${statusClass(s.status)}`}>{s.status}: {s.n}</button>
              ))}
              {!status_breakdown.length && <span className="text-sm text-slate-400">Chưa có lệnh sản xuất.</span>}
            </div>
          </div>
        </div>
      </div>

      {/* Trạng thái máy hôm nay */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
          <Cog size={16} className="text-slate-500" />
          <h2 className="text-sm font-semibold text-slate-700">Trạng thái máy hôm nay</h2>
          <span className="text-xs text-slate-400">· {busy}/{machines.length} máy đang chạy</span>
        </div>
        <div className="p-5 space-y-5">
          {Object.entries(machines.reduce((acc, m) => { const k = m.factory || "Khác"; (acc[k] = acc[k] || []).push(m); return acc; }, {}))
            .sort((a, b) => workshopRank(a[0]) - workshopRank(b[0]))
            .map(([factory, list]) => {
              const Wicon = machineIconOf({ factory });
              const run = list.filter((m) => m.current_task).length;
              return (
                <div key={factory}>
                  <div className="flex items-center gap-2 mb-2.5 pb-1.5 border-b border-dashed border-slate-200">
                    <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center"><Wicon size={16} /></span>
                    <span className="text-sm font-semibold text-slate-700">{factory}</span>
                    <span className="text-xs text-slate-400">· {run}/{list.length} đang chạy</span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                    {list.map((m) => {
                      const t = m.current_task;
                      const MIcon = machineIconOf(m);
                      return (
                        <button key={m.id} onClick={() => t ? onOpenProductionOrder?.(t.production_order_id) : onNav?.("md:machines")}
                          className={`text-left rounded-lg border p-3 hover:shadow-sm transition ${t ? "border-blue-300 bg-blue-50/50 hover:border-blue-400" : "border-slate-200 hover:border-slate-300"}`}>
                          <div className="flex items-start gap-3">
                            <div className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${t ? "bg-blue-100 text-blue-600" : "bg-slate-100 text-slate-400"}`}>
                              <MIcon size={28} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-medium text-slate-800 text-sm truncate">{m.name}</span>
                                <span className={`w-2 h-2 rounded-full shrink-0 ${t ? "bg-emerald-500" : "bg-slate-300"}`} />
                              </div>
                              {t ? (
                                <div className="mt-1 text-xs text-slate-600">{t.order_code} · {t.stage}<div className="text-slate-400 truncate">{t.product}</div></div>
                              ) : <div className="mt-1 text-xs text-slate-400">Trống</div>}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
