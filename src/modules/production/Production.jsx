import { useState, useEffect, useCallback } from "react";
import { Plus, Trash2, CalendarClock, List, GanttChartSquare, Copy, CalendarCheck, Download, Lock } from "lucide-react";
import * as XLSX from "xlsx";
import { production } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { fmt, fmtDate, statusClass, toast, todayYmd } from "../../ui.js";
import { ListHeader, DataTable, useRemembered, LoadError, Select } from "../../components.jsx";
import { useCloseWindow, CloseDialog, PeriodHistoryButton, closeReasonLabel, monthVi, vnDate } from "./closing.jsx";
import ProductionGantt from "./ProductionGantt.jsx";
import { confirmDialog } from "../../confirmDialog.jsx";
import { STATUSES } from "./productionShared.jsx";
import { ProductionForm } from "./ProductionForm.jsx";
import { ScheduleModal } from "./ScheduleModal.jsx";

export default function ProductionModule({ lookups, focusId, onFocusConsumed, onExit, onOpenSalesOrder }) {
  const { can } = usePerm();
  const [view, setView] = useState("list");
  const [mode, setMode] = useState("table"); // table | gantt
  // ── Bộ lọc "Chốt cuối tháng" (R3+R4): nằm NGAY trên màn danh sách này, không có màn riêng ──
  const { win: closeWin, allowed: mayClose } = useCloseWindow();
  const closingAvailable = mayClose && !!closeWin?.open;
  const [closing, setClosing] = useState(false);
  const [modeBeforeClosing, setModeBeforeClosing] = useState(null); // trả lại chế độ Gantt khi tắt lọc
  const [cFilter, setCFilter] = useState({ ratio: "", sort: "ratio_desc" });
  const [cRows, setCRows] = useState([]);
  const [cLoading, setCLoading] = useState(false);
  const [cErr, setCErr] = useState("");
  const [closeRow, setCloseRow] = useState(null); // lệnh đang đóng (hộp thoại "Đóng" dùng chung)
  const on = closing && closingAvailable;

  const loadClosing = useCallback(async () => {
    if (!closingAvailable || !closing) return;
    setCLoading(true); setCErr("");
    try {
      const r = await production.closingOrders({ ...cFilter });
      setCRows(r.data || []);
    } catch (e) { setCErr(e.message || "Lỗi máy chủ"); setCRows([]); }
    finally { setCLoading(false); }
  }, [closingAvailable, closing, cFilter]);
  useEffect(() => { loadClosing(); }, [loadClosing]);

  const toggleClosing = () => {
    if (closing) { setClosing(false); if (modeBeforeClosing) { setMode(modeBeforeClosing); setModeBeforeClosing(null); } return; }
    setModeBeforeClosing(mode); setMode("table"); setClosing(true); // các cột chốt chỉ có nghĩa ở chế độ Bảng
  };

  const exportClosing = () => {
    if (!cRows.length) return toast.error("Danh sách đang trống, không có gì để xuất");
    const data = cRows.map((r) => ({
      "Mã lệnh": r.order_code,
      "Sản phẩm": `${r.product_code || ""} ${r.product_name || ""}`.trim(),
      "Khách hàng": r.customer_name || "",
      "Đơn hàng": r.sales_order_code || "",
      "Trạng thái": r.status,
      "SL kế hoạch": Number(r.quantity) || 0,
      "Đơn vị": r.unit || "",
      "SL đã sản xuất": Number(r.produced_qty) || 0,
      "Tỉ lệ hoàn thành (%)": r.ratio_percent == null ? "" : Number(r.ratio_percent),
      "SL đã giao": Number(r.delivered_qty) || 0,
      "SL đã giao của cả dòng đơn": r.delivered_shared ? "Có" : "",
      "NVL còn phải trả": (r.materials_left || []).map((m) => `${m.product_code} ${fmt(m.remaining)} ${m.unit || ""}`.trim()).join("; "),
      "Ngày ghi SL gần nhất": r.last_output_at ? vnDate(r.last_output_at) : "",
      "Lý do đóng": r.close_reason ? closeReasonLabel(r.close_reason) : "",
    }));
    const ws = XLSX.utils.aoa_to_sheet([[`Chốt cuối tháng ${monthVi(closeWin?.month)} · xuất ngày ${fmtDate(todayYmd())}`], []]);
    XLSX.utils.sheet_add_json(ws, data, { origin: "A3" });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Chốt cuối tháng");
    const wbout = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    const url = URL.createObjectURL(new Blob([wbout], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url; a.download = `chot-cuoi-thang-${String(closeWin?.month || "").slice(0, 7)}.xlsx`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const [editId, setEditId] = useState(null);
  const [copyId, setCopyId] = useState(null);
  const [scheduling, setScheduling] = useState(null);
  const [rows, setRows] = useState([]);
  const [cameFromFocus, setCameFromFocus] = useState(false); // mở từ module khác → back về đúng chỗ

  // Phạm vi danh sách: mặc định lệnh chưa xong + lệnh tạo trong 90 ngày (lệnh cũ đã xong ẩn bớt cho nhẹ); "Tất cả" = như cũ
  const [scope, setScope] = useRemembered("prod:list:scope", "recent");
  const [listLoading, setListLoading] = useState(true);
  const load = useCallback(async () => {
    setListLoading(true);
    try { setRows(await production.list(scope === "all" ? { sort: "code_desc" } : { recent_days: 90, sort: "code_desc" })); }
    catch (e) { toast.error("Lỗi tải lệnh sản xuất: " + e.message); }
    finally { setListLoading(false); }
  }, [scope]);
  useEffect(() => { load(); }, [load]);

  // Mở sẵn chi tiết lệnh khi được điều hướng từ module khác (vd: Kế hoạch)
  useEffect(() => {
    if (focusId) { setEditId(focusId); setView("form"); setCameFromFocus(true); onFocusConsumed?.(); }
  }, [focusId]);

  const openForm = ({ edit = null, copy = null } = {}) => { setEditId(edit); setCopyId(copy); setView("form"); };
  const backFromForm = () => {
    setCopyId(null);
    load(); // làm mới danh sách để phản ánh thay đổi vừa lưu ở màn chi tiết
    if (cameFromFocus && onExit) { setCameFromFocus(false); setEditId(null); onExit(); }
    else { setView("list"); setEditId(null); }
  };

  const del = async (id) => {
    const r = rows.find((x) => x.id === id);
    if (!(await confirmDialog(`Xóa lệnh sản xuất ${r?.order_code || ""}${r?.product_name ? ` – ${r.product_name}` : ""}?`))) return;
    try { await production.remove(id); toast.success("Đã xóa lệnh sản xuất thành công"); load(); } catch (e) { toast.error("Lỗi xóa: " + e.message); }
  };

  if (view === "form")
    return <ProductionForm key={editId || "new"} lookups={lookups} editId={editId} copyId={copyId}
      onBack={backFromForm} onOpenSalesOrder={onOpenSalesOrder}
      onSaved={(newId) => { if (newId) { setEditId(newId); setCopyId(null); } else { setView("list"); setEditId(null); setCopyId(null); } load(); }} />;

  const columns = [
    { key: "order_code", label: "Mã lệnh", filter: "text", minWidth: "120px", render: (r) => <button onClick={() => openForm({ edit: r.id })} className="font-medium text-blue-600 hover:underline">{r.order_code}</button> },
    { key: "product_name", label: "Sản phẩm", filter: "select", minWidth: "200px", tdClass: "text-slate-800" },
    { key: "customer_name", label: "Khách hàng", filter: "select", minWidth: "200px", tdClass: "text-slate-600", render: (r) => r.customer_name || "—" },
    { key: "quantity", label: "SL", align: "right", minWidth: "100px", render: (r) => `${fmt(r.quantity)} ${r.unit || ""}` },
    { key: "status", label: "Trạng thái", filter: "select", minWidth: "160px", options: STATUSES, render: (r) => <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(r.status)}`}>{r.status}</span> },
    { key: "attr_color", label: "Màu", filter: "select", minWidth: "100px", render: (r) => r.attr_color || "—" },
    { key: "attr_size", label: "Kích thước", filter: "select", minWidth: "120px", render: (r) => r.attr_size || "—" },
    { key: "machine_name", label: "Máy", filter: "select", minWidth: "120px", render: (r) => r.machine_name_display || r.machine_name || <span className="text-slate-400">Chưa xếp</span> },
    { key: "planned_date", label: "Ngày SX", filter: "date", minWidth: "130px", render: (r) => {
        const d = r.planned_date_display || r.planned_date;
        const s = r.shift_display || r.shift;
        if (!d && !s) return "—";
        return `${d ? fmtDate(d) : ""}${s ? " · " + s : ""}`.replace(/^ · | · $/, '');
      } },
    { key: "sales_order_code", label: "Đơn hàng", filter: "text", minWidth: "110px", render: (r) => r.sales_order_code
        ? (onOpenSalesOrder ? <button onClick={() => onOpenSalesOrder(r.sales_order_id)} className="text-blue-600 hover:underline">{r.sales_order_code}</button> : r.sales_order_code)
        : "—" },
    { key: "sales_order_date", label: "Ngày xuống đơn", filter: "date", minWidth: "120px", render: (r) => r.sales_order_date ? fmtDate(r.sales_order_date) : "—" },
    { key: "due_date", label: "Ngày giao", filter: "date", render: (r) => fmtDate(r.due_date) },
    { key: "_progress", label: "Tiến độ", render: (r) => r.task_count > 0 ? (
        <div className="w-28">
          <div className="flex justify-between text-xs text-slate-500 mb-0.5">
            <span>{fmt(r.produced_qty)}/{fmt(r.quantity)}</span>
            <span>{Math.min(100, Math.round((Number(r.produced_qty) / Number(r.quantity)) * 100))}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
            <div className={`h-full rounded-full ${Number(r.produced_qty) >= Number(r.quantity) ? "bg-emerald-500" : "bg-blue-500"}`}
              style={{ width: `${Math.max(Math.min(100, (Number(r.produced_qty) / Number(r.quantity)) * 100), 2)}%` }} />
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{r.task_done}/{r.task_count} việc xong</div>
        </div>
      ) : <span className="text-slate-400 text-xs">Chưa phân công</span> },
    { key: "priority", label: "Ưu tiên", filter: "select", render: (r) => {
        if (r.priority === 'Cao') return <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-rose-100 text-rose-700 whitespace-nowrap">Cao</span>;
        if (r.priority === 'Thấp') return <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-500 whitespace-nowrap">Thấp</span>;
        return <span className="text-slate-500 text-xs whitespace-nowrap">Trung bình</span>;
      } },
    { key: "_act", label: "", align: "right", render: (r) => (<>
        <button onClick={() => setScheduling(r)} disabled={!can("production", "update")} className="text-slate-400 hover:text-blue-600 p-1" title="Lập lịch / xếp máy"><CalendarClock size={16} /></button>
        {can("production", "create") && <button onClick={() => openForm({ copy: r.id })} title="Sao chép" className="text-slate-400 hover:text-blue-600 p-1"><Copy size={16} /></button>}
        {can("production", "delete") && ["Chờ duyệt", "Đã hủy"].includes(r.status) && <button onClick={() => del(r.id)} title="Xóa" className="text-slate-400 hover:text-rose-600 p-1"><Trash2 size={16} /></button>}
      </>) },
  ];

  // Cột của bộ lọc "Chốt cuối tháng" — chỉ dùng khi bật lọc; tắt lọc thì bảng về đúng bộ cột cũ
  const closingColumns = [
    { key: "order_code", label: "Mã lệnh", filter: "text", minWidth: "120px", render: (r) => <button onClick={() => openForm({ edit: r.id })} className="font-medium text-blue-600 hover:underline">{r.order_code}</button> },
    { key: "product_name", label: "Sản phẩm", filter: "select", minWidth: "200px", tdClass: "text-slate-800" },
    { key: "customer_name", label: "Khách hàng", filter: "select", minWidth: "180px", tdClass: "text-slate-600", render: (r) => r.customer_name || "—" },
    { key: "sales_order_code", label: "Đơn hàng", filter: "text", minWidth: "110px", render: (r) => r.sales_order_code
        ? (onOpenSalesOrder ? <button onClick={() => onOpenSalesOrder(r.sales_order_id)} className="text-blue-600 hover:underline">{r.sales_order_code}</button> : r.sales_order_code)
        : "—" },
    { key: "status", label: "Trạng thái", filter: "select", minWidth: "150px", options: STATUSES, render: (r) => <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(r.status)}`}>{r.status}</span> },
    { key: "quantity", label: "SL kế hoạch", align: "right", minWidth: "110px", render: (r) => <span className="tabular-nums">{fmt(r.quantity)} <span className="text-xs text-slate-400">{r.unit || ""}</span></span> },
    { key: "produced_qty", label: "SL đã SX", align: "right", minWidth: "110px", render: (r) => <span className="tabular-nums">{fmt(r.produced_qty)} <span className="text-xs text-slate-400">{r.unit || ""}</span></span> },
    { key: "ratio_percent", label: "Tỉ lệ hoàn thành", minWidth: "130px", render: (r) => {
        if (r.ratio_percent == null) return <span className="text-slate-400 text-xs">—</span>;
        const p = Math.max(0, Math.min(100, Number(r.ratio_percent)));
        const tone = p >= 95 ? "bg-emerald-500" : p >= 80 ? "bg-amber-500" : "bg-rose-500";
        return (
          <div className="w-28">
            <div className="text-xs text-slate-600 mb-0.5 tabular-nums">{fmt(Number(r.ratio_percent))}%</div>
            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
              <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(p, 2)}%` }} />
            </div>
          </div>
        );
      } },
    { key: "delivered_qty", label: "SL đã giao", align: "right", minWidth: "120px", render: (r) => (
        <span className="tabular-nums">{fmt(r.delivered_qty)} <span className="text-xs text-slate-400">{r.unit || ""}</span>
          {r.delivered_shared && <span className="block text-[11px] text-slate-400" title="Dòng đơn này có nhiều lệnh sản xuất — số đã giao là của cả dòng đơn, không riêng lệnh này">của cả dòng đơn</span>}
        </span>) },
    { key: "materials_left", label: "NVL còn phải trả", minWidth: "180px", render: (r) => {
        const ms = r.materials_left || [];
        if (!ms.length) return <span className="text-slate-400 text-xs">—</span>;
        return <div className="space-y-0.5">{ms.map((m, i) => (
          <div key={i} className="text-xs text-amber-700 truncate" title={`${m.product_code} ${m.product_name}`}>
            {m.product_code}: {fmt(m.remaining)} {m.unit || ""}
          </div>))}</div>;
      } },
    { key: "last_output_at", label: "Ghi SL gần nhất", minWidth: "130px", render: (r) => r.last_output_at ? vnDate(r.last_output_at) : <span className="text-slate-400">—</span> },
    // Chỉ MỘT thao tác: "Đóng". Không đóng tức là còn làm tiếp — đóng xong lệnh rời khỏi danh sách này.
    { key: "_act", label: "", align: "right", minWidth: "90px", render: (r) => (
        <button type="button" onClick={() => setCloseRow(r)} title={`Đóng lệnh ${r.order_code}`}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-blue-700 transition-colors">
          <Lock size={13} aria-hidden="true" /> Đóng
        </button>) },
  ];

  return (
    <div className="space-y-5">
      <ListHeader title="Lệnh sản xuất" actions={<>
        <Select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Phạm vi lệnh" title="Phạm vi lệnh hiển thị"
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700">
          <option value="recent">Chưa xong + 90 ngày</option>
          <option value="all">Tất cả lệnh</option>
        </Select>
        <div className="flex rounded-lg border border-slate-200 overflow-hidden text-sm">
          <button onClick={() => setMode("table")} className={`flex items-center gap-1.5 px-3 py-1.5 ${mode === "table" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}><List size={15} /> Bảng</button>
          <button onClick={() => setMode("gantt")} className={`flex items-center gap-1.5 px-3 py-1.5 ${mode === "gantt" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}><GanttChartSquare size={15} /> Gantt</button>
        </div>
        {closingAvailable && (
          <button type="button" onClick={toggleClosing}
            title={`Lệnh chưa hoàn thành cần chốt trong tháng ${monthVi(closeWin?.month)} · mở chốt từ ngày ${closeWin?.open_day}`}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors ${on
              ? "bg-blue-600 text-white border-blue-600"
              : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"}`}>
            <CalendarCheck size={15} aria-hidden="true" /> Chốt cuối tháng
          </button>
        )}
        {can("production", "create") && <button onClick={() => openForm({})} className="btn-primary"><Plus size={16} /> Tạo lệnh SX</button>}
      </>} />

      {/* Bộ lọc riêng của đợt chốt — chỉ hiện khi bật lọc, tắt thì màn LSX về y như cũ */}
      {on && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select value={cFilter.ratio} onChange={(e) => setCFilter((s) => ({ ...s, ratio: e.target.value }))}
            aria-label="Khoảng tỉ lệ hoàn thành" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
            <option value="">Mọi tỉ lệ</option>
            <option value="ge95">≥ 95%</option>
            <option value="80_95">80–95%</option>
            <option value="lt80">&lt; 80%</option>
          </select>
          <select value={cFilter.sort} onChange={(e) => setCFilter((s) => ({ ...s, sort: e.target.value }))}
            aria-label="Sắp xếp" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
            <option value="ratio_desc">Tỉ lệ giảm dần</option>
            <option value="ratio_asc">Tỉ lệ tăng dần</option>
            <option value="code">Mã lệnh</option>
            <option value="last_output">Ghi SL gần nhất</option>
          </select>
          <button type="button" onClick={exportClosing} className="btn-ghost text-sm"><Download size={15} aria-hidden="true" /> Xuất Excel</button>
          <PeriodHistoryButton />
        </div>
      )}

      {mode === "gantt" && <ProductionGantt onOpenOrder={(id) => openForm({ edit: id })} />}

      {mode === "table" && on && cErr && <LoadError message={`Không tải được danh sách chốt (${cErr})`} onRetry={loadClosing} />}
      {mode === "table" && on && !cErr && (
        <DataTable loading={cLoading} dense columns={closingColumns} rows={cRows} rowKey={(r) => r.id}
          stateKey="prod:closing" emptyText="Không có lệnh nào trong phạm vi chốt" />
      )}
      {mode === "table" && !on && <DataTable loading={listLoading} dense columns={columns} rows={rows} rowKey={(r) => r.id} emptyText="Chưa có lệnh sản xuất" />}
      {scheduling && <ScheduleModal lookups={lookups} order={scheduling} onClose={() => setScheduling(null)} onSaved={() => { setScheduling(null); load(); }} />}
      {closeRow && <CloseDialog kind="order" id={closeRow.id} code={closeRow.order_code}
        onClose={() => setCloseRow(null)} onDone={() => { setCloseRow(null); loadClosing(); load(); }} />}
    </div>
  );
}
