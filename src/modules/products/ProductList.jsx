// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { useState, useEffect, useCallback } from "react";
import { toast } from "../../ui.js";
import { Plus, Trash2, Upload, Download, RotateCcw, Copy, FileText } from "lucide-react";
import { usePerm } from "../../perm.jsx";
import { ListHeader, DataTable } from "../../components.jsx";
import { confirmDialog } from "../../confirmDialog.jsx";
import { loadXlsx, api, PRODUCT_XLSX_COLS, StatusBadge } from "./productShared.jsx";

/* ============================ PRODUCT LIST ============================ */
export function ProductList({ onOpen, onCreate, onCopy }) {
  const { can } = usePerm();
  const [rows, setRows] = useState([]);

  const [listLoading, setListLoading] = useState(true);
  const load = useCallback(async () => {
    setListLoading(true);
      try { setRows(await api.list({})); }
    catch (e) { console.error(e); toast.error("Lỗi tải danh sách: " + e.message); }
      finally { setListLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const del = async (id) => {
    const r = rows.find((x) => x.id === id);
    if (!(await confirmDialog(`Xóa sản phẩm ${r?.product_code || ""}${r?.product_name ? ` – ${r.product_name}` : ""}?`))) return;
    try { await api.remove(id); toast.success("Đã xóa thành công"); load(); }
    catch (e) { toast.error("Lỗi xóa sản phẩm: " + e.message); }
  };

  // Tải file mẫu (chỉ tiêu đề)
  const downloadTemplate = async () => {
    const XLSX = await loadXlsx();
    const ws = XLSX.utils.aoa_to_sheet([PRODUCT_XLSX_COLS.map((c) => c.label)]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "SanPham");
    XLSX.writeFile(wb, "mau-san-pham.xlsx");
  };
  // Xuất danh sách hiện tại
  const exportExcel = async () => {
    const XLSX = await loadXlsx();
    const data = rows.map((r) => {
      const o = {};
      PRODUCT_XLSX_COLS.forEach((c) => {
        o[c.label] = c.key === "product_type"
          ? (r.product_types && r.product_types.length ? r.product_types.join(", ") : r.product_type)
          : (r[c.key] ?? "");
      });
      return o;
    });
    const ws = XLSX.utils.json_to_sheet(data, { header: PRODUCT_XLSX_COLS.map((c) => c.label) });
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "SanPham");
    XLSX.writeFile(wb, "san-pham.xlsx");
  };
  // Nhập từ Excel — chặn trùng mã/tên ở backend
  const importExcel = async (file) => {
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer());
      const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
      const payloads = json.map((row) => {
        const p = {};
        PRODUCT_XLSX_COLS.forEach((c) => { const v = row[c.label]; if (v !== undefined && v !== "") p[c.key] = typeof v === "string" ? v.trim() : v; });
        return p;
      }).filter((p) => p.product_name);
      if (!payloads.length) return toast.error("Không đọc được dòng hợp lệ. Kiểm tra cột tiêu đề khớp file mẫu (cần cột 'Tên sản phẩm').");
      const res = await api.importRows(payloads);
      let msg = `Đã nhập ${res.inserted}/${payloads.length} sản phẩm.`;
      if (res.failed) msg += `\nBỏ qua ${res.failed} dòng:\n` + res.errors.map((e) => `· Dòng ${e.row}: ${e.message}`).join("\n");
      (res.failed ? toast.error : toast.success)(msg); load(); // M-04: chỉ báo đỏ khi có dòng lỗi
    } catch (e) { toast.error("Lỗi đọc file: " + e.message); }
  };

  const columns = [
    { key: "product_code", label: "Mã SP", filter: "text", render: (p) => <button onClick={() => onOpen(p.id)} className="text-blue-600 font-medium hover:underline">{p.product_code}</button> },
    { key: "product_name", label: "Tên sản phẩm", filter: "text", tdClass: "text-slate-800" },
    { key: "status", label: "Trạng thái", filter: "select", render: (p) => <StatusBadge status={p.status} /> },
    {
      key: "product_type", label: "Loại", filter: "select", tdClass: "text-slate-600",
      filterValue: (r) => (r.product_types && r.product_types.length ? r.product_types.join(", ") : r.product_type),
      render: (r) => (r.product_types && r.product_types.length ? r.product_types.join(", ") : r.product_type)
    },
    { key: "description", label: "Mô tả", filter: "text", tdClass: "text-slate-500 max-w-xs truncate" },
    {
      key: "_act", label: "Hành động", align: "center", render: (p) => (<>
        {can("products", "create") && <button onClick={() => onCopy(p.id)} title="Sao chép thành SP mới" className="text-slate-400 hover:text-blue-600 transition p-1"><Copy size={16} /></button>}
        {can("products", "delete") && <button onClick={() => del(p.id)} title="Xóa" className="text-slate-400 hover:text-rose-600 transition p-1"><Trash2 size={16} /></button>}
      </>)
    },
  ];

  return (
    <div className="space-y-5">
      <ListHeader title="Danh sách sản phẩm" actions={<>
        <button onClick={downloadTemplate} className="btn-ghost"><FileText size={16} /> Tải mẫu</button>
        {can("products", "create") && (
          <label className="btn-ghost cursor-pointer"><Upload size={16} /> Nhập Excel
            <input type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { if (e.target.files[0]) importExcel(e.target.files[0]); e.target.value = ""; }} />
          </label>
        )}
        <button onClick={exportExcel} className="btn-ghost"><Download size={16} /> Xuất Excel</button>
        <button onClick={load} className="btn-ghost"><RotateCcw size={16} /> Làm mới</button>
        {can("products", "create") && <button onClick={onCreate} className="btn-primary"><Plus size={16} /> Thêm mới</button>}
      </>} />
      <DataTable loading={listLoading} columns={columns} rows={rows} rowKey={(p) => p.id} emptyText="Không có dữ liệu" />
    </div>
  );
}
