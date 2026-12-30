// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { useState, useEffect } from "react";
import { toast, fmt, fmtDate, statusClass } from "../../ui.js";
import { Trash2, Upload, Save, Image as ImageIcon, FileText, Eye } from "lucide-react";
import { productRelated, productFiles } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { PageHeader, Section, useSaving, LoadError } from "../../components.jsx";
import EditLockBar, { EditButton } from "../../EditLockBar.jsx";
import { useEditMode } from "../../useEditLock.js";
import { confirmDialog } from "../../confirmDialog.jsx";
import { api, StatusBadge } from "./productShared.jsx";
import { ProductFields, WarehouseLimitsList } from "./ProductForm.jsx";

/* =========================== PRODUCT DETAIL =========================== */
export function ProductDetail({ id, onBack, onDeleted, onOpenOrder, onOpenProductionOrder, lookups }) {
  const { can } = usePerm();
  const [tab, setTab] = useState("info");
  const [p, setP] = useState(null);
  const [related, setRelated] = useState({ salesOrders: [], productionOrders: [] });
  const mode = useEditMode(id && `/products/${id}`, () => load()); // mở ra = xem, bấm Sửa mới giữ khóa
  const editing = !!id && mode.editing;
  const [form, setForm] = useState(null);
  const [warehouseLimits, setWarehouseLimits] = useState([]);
  const [attributes, setAttributes] = useState([]);
  const [keySeq, setKeySeq] = useState(1);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const addAttr = () => { setAttributes((a) => [...a, { _key: keySeq, name: "", value: "" }]); setKeySeq((s) => s + 1); };
  const removeAttr = (key) => setAttributes((a) => a.filter((x) => x._key !== key));
  const updateAttr = (key, fld, val) => setAttributes((a) => a.map((x) => (x._key === key ? { ...x, [fld]: val } : x)));

  const load = () => {
    if (!id) { onBack(); return Promise.resolve(); }
    return api.get(id).then((d) => {
      setP(d);
      setForm({
        product_name: d.product_name || "", production_area: d.production_area || "", category: d.category || "",
        product_types: (d.product_types && d.product_types.length) ? d.product_types : (d.product_type ? [d.product_type] : ["Thành phẩm"]), product_group: d.product_group || "", unit: d.unit || "",
        barcode_type: d.barcode_type || "", tracking_type: d.tracking_type || "Theo lô",
        is_pqc_required: !!d.is_pqc_required, status: d.status || "Hoạt động", description: d.description || "",
      });
      const whLimits = (d.warehouse_limits || []).map((w, i) => ({ _key: i + 1, ...w }));
      setWarehouseLimits(whLimits);
      const attrs = (d.attributes || []).map((a, i) => ({ _key: i + 1, name: a.name, value: a.value }));
      setAttributes(attrs.length ? attrs : [{ _key: 1, name: "", value: "" }]);
      setKeySeq((attrs.length || 1) + 1);
    }).catch((e) => { setLoadErr(e.message || "Lỗi máy chủ"); toast.error("Lỗi tải chi tiết: " + e.message); return false; });
  };
  const [loadErr, setLoadErr] = useState("");
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  useEffect(() => { if (id) productRelated(id).then(setRelated).catch(() => { }); }, [id]);

  // Tài liệu / hình ảnh đính kèm
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [uploading, setUploading] = useState(false);
  const loadFiles = () => {
    if (!id) return;
    productFiles.list(id).then((r) => { setFiles(r.data || []); setPreview(r.preview || null); }).catch(() => { });
  };
  useEffect(() => { loadFiles(); }, [id]); // eslint-disable-line
  const onUpload = async (fileList) => {
    const arr = [...(fileList || [])]; if (!arr.length) return;
    setUploading(true);
    try {
      for (const f of arr) {
        const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
        await productFiles.add(id, { name: f.name, content_type: f.type, data: dataUrl });
      }
      toast.success("Đã tải lên tài liệu thành công");
      loadFiles();
    } catch (e) { toast.error("Lỗi tải lên: " + e.message); }
    finally { setUploading(false); }
  };
  const viewFile = async (att) => {
    try { const f = await productFiles.file(id, att.id);
      if (!String(f.data || "").startsWith("data:")) return toast.error("Tệp không hợp lệ");
      // P2-17: chỉ MỞ TRỰC TIẾP khi máy chủ báo an toàn (ảnh, PDF, văn bản thuần — xét theo ruột tệp).
      // Còn lại (Word, Excel… và dữ liệu cũ đã lỡ lưu HTML) → TẢI VỀ, không bao giờ mở ra trong app.
      if (!f.inline_ok) {
        const a = document.createElement("a");
        a.href = f.data; a.download = f.name || "tai-lieu"; a.rel = "noopener";
        document.body.appendChild(a); a.click(); a.remove();
        return;
      }
      const w = window.open("", "_blank"); // M-05: không chèn chuỗi vào HTML — tạo phần tử bằng DOM, chỉ mở dữ liệu dạng data:
      if (w) {
        w.document.title = f.name || "Tệp đính kèm";
        const fr = w.document.createElement("iframe");
        fr.src = f.data; fr.style.cssText = "border:0;position:fixed;inset:0;width:100%;height:100%";
        w.document.body.appendChild(fr);
      } }
    catch (e) { toast.error("Lỗi xem tài liệu: " + e.message); }
  };
  const delFile = async (att) => { if (!(await confirmDialog(`Xóa tài liệu "${att.name || ""}"?`))) return; try { await productFiles.remove(id, att.id); toast.success("Đã xóa tài liệu"); loadFiles(); } catch (e) { toast.error("Lỗi xóa: " + e.message); } };

  const del = async () => {
    if (!(await confirmDialog(`Xóa sản phẩm ${p?.product_code || ""}${p?.product_name ? ` – ${p.product_name}` : ""}?`))) return;
    try { await api.remove(id); toast.success("Đã xóa sản phẩm"); onDeleted?.(); } catch (e) { toast.error("Lỗi xóa: " + e.message); }
  };
  const [saving, guard] = useSaving();
  const save = async () => {
    if (!form.product_name) return toast.error("Vui lòng nhập Tên sản phẩm");
    const cleanAttrs = attributes.filter((a) => a.name && a.value).map(({ name, value }) => ({ name, value }));
    const cleanLimits = warehouseLimits.map(({ warehouse_id, min_quantity, max_quantity }) => ({ warehouse_id, min_quantity, max_quantity }));
    try { await api.update(id, { ...form, attributes: cleanAttrs, warehouse_limits: cleanLimits }); toast.success("Lưu sản phẩm thành công"); await mode.stop(); }
    catch (e) { toast.error("Lỗi lưu sản phẩm: " + e.message); }
  };

  const tabs = [
    { key: "info", label: "Thông tin sản phẩm" },
    { key: "prod", label: "Thông tin sản xuất" },
    { key: "stock", label: "Thông tin tồn kho" },
    { key: "related", label: "Đơn hàng & Lệnh SX" },
  ];

  if (!p || !form) return loadErr
    ? <LoadError className="mt-6" message={`Không tải được chi tiết sản phẩm (${loadErr})`} onRetry={() => { setLoadErr(""); load(); }} />
    : <div className="text-slate-400 text-sm py-10">Đang tải chi tiết sản phẩm…</div>;

  return (
    <div className="space-y-5">
      <PageHeader title={<span className="inline-flex items-center gap-2">{preview && <img src={preview.data} alt="" className="w-8 h-8 rounded-md object-cover border border-slate-200" />}{p.product_name}</span>} onBack={onBack}
        badge={<StatusBadge status={p.status} />} subtitle={p.product_code}
        actions={editing ? (<>
          <button onClick={mode.stop} disabled={saving} className="btn-ghost">Hủy</button>
          <button onClick={() => guard(save)} disabled={saving || !mode.canSave} className="btn-primary disabled:opacity-60 disabled:cursor-not-allowed"><Save size={16} /> {saving ? "Đang lưu…" : "Lưu"}</button>
        </>) : (<>
          {can("products", "edit") && <EditButton mode={{ ...mode, start: () => { setTab("info"); mode.start(); } }} />}
          {can("products", "delete") && <button onClick={del} className="btn-ghost" style={{ color: "#e11d48" }}><Trash2 size={16} /> Xóa</button>}
        </>)} />

      <EditLockBar lock={mode.lock} onResume={mode.resume} />

      <div className="flex gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-4 py-2.5 text-sm font-medium -mb-px border-b-2 transition ${tab === t.key ? "border-blue-600 text-blue-600" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === "info" && (
        <>
          <ProductFields disabled={!editing} form={form} set={set} code={p.product_code} />
          <WarehouseLimitsList limits={warehouseLimits} setLimits={setWarehouseLimits} lookups={lookups} disabled={!editing} productUnit={form.unit} />

          <Section title="Hình ảnh & tài liệu"
            action={can("products", "edit") && (
              <label className="btn-ghost text-blue-600 border-blue-200 hover:bg-blue-50 cursor-pointer">
                <Upload size={16} /> Tải lên
                {/* P2-17: khớp danh sách trắng ở backend (core/lib/attachments.js) — không có SVG / HTML */}
                <input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx" className="hidden"
                  onChange={(e) => { onUpload(e.target.files); e.target.value = ""; }} />
              </label>
            )}>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Ô preview hình ảnh mới nhất */}
              <div>
                {preview ? (
                  <a href={preview.data} target="_blank" rel="noreferrer" title="Bấm để xem lớn">
                    <img src={preview.data} alt={preview.name} className="w-full rounded-lg border border-slate-200 object-contain max-h-56 bg-slate-50" />
                  </a>
                ) : (
                  <div className="h-44 rounded-lg border border-dashed border-slate-300 flex flex-col items-center justify-center text-slate-400 text-sm gap-2">
                    <ImageIcon size={26} /> Chưa có hình ảnh
                  </div>
                )}
                {preview && <div className="text-xs text-slate-400 mt-2 truncate">{preview.name}</div>}
              </div>

              {/* Danh sách tài liệu */}
              <div className="lg:col-span-2">
                {uploading && <div className="text-sm text-blue-600 mb-2">Đang tải lên…</div>}
                {!files.length ? (
                  <div className="text-sm text-slate-400 py-6 text-center border border-dashed border-slate-200 rounded-lg h-full flex items-center justify-center">
                    Chưa có tài liệu. Bấm "Tải lên" để thêm ảnh / PDF / Word / Excel.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {files.map((f) => (
                      <div key={f.id} className="flex items-center gap-3 py-2.5">
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${f.is_image ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-500"}`}>
                          {f.is_image ? <ImageIcon size={18} /> : <FileText size={18} />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-slate-800 truncate">{f.name}</div>
                          <div className="text-[11px] text-slate-400">{f.content_type || "—"} · {fmtDate(f.created_at)}</div>
                        </div>
                        <button onClick={() => viewFile(f)} className="text-slate-400 hover:text-blue-600 p-1" title="Xem"><Eye size={16} /></button>
                        {can("products", "edit") && <button onClick={() => delFile(f)} className="text-slate-400 hover:text-rose-600 p-1" title="Xóa"><Trash2 size={16} /></button>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </Section>
        </>
      )}

      {tab === "prod" && (
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold text-slate-700 border-b border-slate-100">Danh sách định mức (BOM)</div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                <tr><th className="text-left px-4 py-2">Mã BOM</th><th className="text-left px-4 py-2">Sản phẩm</th>
                  <th className="text-right px-4 py-2">Số lượng</th><th className="text-left px-4 py-2">Đơn vị</th>
                  <th className="text-left px-4 py-2">Loại BOM</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {p.boms.map((b) => (
                  <tr key={b.bom_code}><td className="px-4 py-2 text-blue-600">{b.bom_code}</td>
                    <td className="px-4 py-2">{b.product}</td><td className="px-4 py-2 text-right">{b.quantity}</td>
                    <td className="px-4 py-2">{b.unit}</td><td className="px-4 py-2">{b.bom_type}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold text-slate-700 border-b border-slate-100">Danh sách quy trình</div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                <tr><th className="text-left px-4 py-2">Bước</th><th className="text-left px-4 py-2">Công đoạn</th>
                  <th className="text-left px-4 py-2">Xưởng</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {p.processes.map((s) => (
                  <tr key={s.step}><td className="px-4 py-2">{s.step}</td><td className="px-4 py-2">{s.name}</td>
                    <td className="px-4 py-2">{s.workshop}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "stock" && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
              <tr><th className="text-left px-4 py-2">Kho</th><th className="text-right px-4 py-2">SL hiện tại</th>
                <th className="text-right px-4 py-2">SL dự kiến</th><th className="text-left px-4 py-2">Đơn vị</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {p.inventory.map((w) => (
                <tr key={w.warehouse}><td className="px-4 py-2">{w.warehouse}</td>
                  <td className="px-4 py-2 text-right font-medium">{fmt(w.current_qty)}</td>
                  <td className="px-4 py-2 text-right text-slate-500">{fmt(w.expected_qty)}</td>
                  <td className="px-4 py-2">{w.unit}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "related" && (
        <div className="space-y-6">
          <Section title={`Đơn hàng có sản phẩm này (${related.salesOrders.length})`} bodyClass="p-0">
            {related.salesOrders.length === 0 ? <div className="p-6 text-slate-400 text-sm">Chưa có đơn hàng.</div> : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wide">
                  <tr>{["Mã đơn", "Khách hàng", "Ngày đặt", "Số lượng", "Trạng thái"].map((h) =>
                    <th key={h} className="text-left px-4 py-3 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {related.salesOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3"><button onClick={() => onOpenOrder?.(o.id)} className="font-medium text-blue-600 hover:underline">{o.order_code}</button></td>
                      <td className="px-4 py-3 text-slate-700">{o.customer_name || "—"}</td>
                      <td className="px-4 py-3">{fmtDate(o.order_date)}</td>
                      <td className="px-4 py-3">{fmt(o.quantity)} {o.unit || ""}</td>
                      <td className="px-4 py-3"><span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(o.status)}`}>{o.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>

          <Section title={`Lệnh sản xuất của sản phẩm này (${related.productionOrders.length})`} bodyClass="p-0">
            {related.productionOrders.length === 0 ? <div className="p-6 text-slate-400 text-sm">Chưa có lệnh sản xuất.</div> : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wide">
                  <tr>{["Mã lệnh", "Khách hàng", "Máy", "Số lượng", "Ngày SX", "Trạng thái"].map((h) =>
                    <th key={h} className="text-left px-4 py-3 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {related.productionOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3"><button onClick={() => onOpenProductionOrder?.(o.id)} className="font-medium text-blue-600 hover:underline">{o.order_code}</button></td>
                      <td className="px-4 py-3 text-slate-700">{o.customer_name || "—"}</td>
                      <td className="px-4 py-3 text-slate-600">{o.machine_name || "—"}</td>
                      <td className="px-4 py-3">{fmt(o.quantity)} {o.unit || ""}</td>
                      <td className="px-4 py-3">{fmtDate(o.planned_date)}</td>
                      <td className="px-4 py-3"><span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(o.status)}`}>{o.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      )}

    </div>
  );
}
