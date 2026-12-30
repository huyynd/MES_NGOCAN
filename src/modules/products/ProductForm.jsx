// P2-13: tách từ MesApp.jsx (chuyển nguyên khối, không đổi logic).
import { useState, useEffect, useRef } from "react";
import { toast } from "../../ui.js";
import { Plus, Trash2, Save, ChevronDown, Check } from "lucide-react";
import { nextCode } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { PageHeader, Section, UnitSelect, useSaving, Select } from "../../components.jsx";
import { PRODUCT_TYPES, AREAS, api, Field, inputCls } from "./productShared.jsx";

/* ===== Trường thông tin sản phẩm — DÙNG CHUNG cho màn xem & sửa ===== */
/* disabled=true → chế độ xem (chỉ đọc); false → chỉnh sửa. Cùng một layout. */
/* Dropdown chọn nhiều giá trị (value list), hiển thị như ô select thường */
function MultiSelect({ options, value, onChange, disabled, placeholder = "-- Chọn --" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const arr = value || [];
  const toggle = (o) => onChange(arr.includes(o) ? arr.filter((x) => x !== o) : [...arr, o]);
  return (
    <div className="relative" ref={ref}>
      <button type="button" disabled={disabled} onClick={() => setOpen((v) => !v)}
        className={inputCls + " flex items-center justify-between text-left" + (disabled ? " bg-slate-50 text-slate-800" : "")}>
        <span className={arr.length ? "text-slate-800 truncate" : "text-slate-400"}>{arr.length ? arr.join(", ") : placeholder}</span>
        <ChevronDown size={16} className="text-slate-400 shrink-0 ml-2" />
      </button>
      {open && !disabled && (
        <div className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg py-1">
          {options.map((o) => {
            const on = arr.includes(o);
            return (
              <button type="button" key={o} onClick={() => toggle(o)}
                className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between hover:bg-slate-50 ${on ? "text-blue-600 font-medium bg-blue-50/50" : "text-slate-700"}`}>
                {o}{on && <Check size={15} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ProductFields({ form, set, disabled, code }) {
  const { fperm } = usePerm();
  const hid = (k) => fperm("products", k) === "hidden";
  const dis = (k) => disabled || fperm("products", k) !== "edit";
  const cls = (k, extra = "") => inputCls + extra + (dis(k) ? " bg-slate-50 text-slate-800" : "");
  return (
    <>
      <Section title="Thông tin chung">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
          {/* Hàng 1: định danh */}
          <Field label="Mã sản phẩm">
            <input className={inputCls + " bg-slate-50 text-slate-500"} disabled value={code || "(tự sinh khi lưu)"} />
          </Field>
          {!hid("product_name") && <Field label="Tên sản phẩm" required>
            <input className={cls("product_name")} disabled={dis("product_name")} value={form.product_name} onChange={(e) => set("product_name", e.target.value)} />
          </Field>}
          {!hid("description") && <Field label="Mô tả">
            <input className={cls("description")} disabled={dis("description")} value={form.description || ""} onChange={(e) => set("description", e.target.value)} />
          </Field>}

          {/* Hàng 2: phân loại sản xuất */}
          {!hid("product_type") && <Field label="Loại sản phẩm" required>
            <MultiSelect options={PRODUCT_TYPES} value={form.product_types} disabled={dis("product_type")}
              onChange={(v) => set("product_types", v)} />
          </Field>}
          {!hid("production_area") && <Field label="Khu vực sản xuất">
            <Select className={cls("production_area")} disabled={dis("production_area")} value={form.production_area || ""} onChange={(e) => set("production_area", e.target.value)}>
              <option value="">-- Chọn --</option>{AREAS.map((a) => <option key={a}>{a}</option>)}
            </Select>
          </Field>}
          {!hid("unit") && <Field label="Đơn vị tính">
            <UnitSelect value={form.unit || ""} disabled={dis("unit")} onChange={(v) => set("unit", v)} />
          </Field>}

          {/* Hàng 3: phân nhóm */}
          {!hid("category") && <Field label="Danh mục">
            <input className={cls("category")} disabled={dis("category")} value={form.category || ""} onChange={(e) => set("category", e.target.value)} />
          </Field>}
          {!hid("product_group") && <Field label="Nhóm sản phẩm">
            <input className={cls("product_group")} disabled={dis("product_group")} value={form.product_group || ""} onChange={(e) => set("product_group", e.target.value)} />
          </Field>}

          {/* Hàng 4: theo dõi / mã vạch */}
          {!hid("tracking_type") && <Field label="Hình thức theo dõi">
            <Select className={cls("tracking_type")} disabled={dis("tracking_type")} value={form.tracking_type || ""} onChange={(e) => set("tracking_type", e.target.value)}>
              <option>Theo lô</option><option>Theo serial</option>
            </Select>
          </Field>}
          {!hid("barcode_type") && <Field label="Loại mã vạch">
            <Select className={cls("barcode_type")} disabled={dis("barcode_type")} value={form.barcode_type || ""} onChange={(e) => set("barcode_type", e.target.value)}>
              <option value="">-- Chọn --</option><option>CODE128</option><option>QR</option><option>EAN13</option>
            </Select>
          </Field>}
          <div className="flex items-end gap-6">
            {!hid("is_pqc_required") && <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" disabled={dis("is_pqc_required")} checked={!!form.is_pqc_required}
                onChange={(e) => set("is_pqc_required", e.target.checked)} className="w-4 h-4 accent-blue-600" />
              Cần kiểm tra PQC
            </label>}
            {!hid("status") && <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" disabled={dis("status")} checked={form.status === "Hoạt động"}
                onChange={(e) => set("status", e.target.checked ? "Hoạt động" : "Không hoạt động")}
                className="w-4 h-4 accent-emerald-600" />
              Hoạt động
            </label>}
          </div>
        </div>
      </Section>

    </>
  );
}

export function WarehouseLimitsList({ limits, setLimits, lookups, disabled, productUnit }) {
  const addLimit = () => setLimits((l) => [...l, { _key: Date.now(), warehouse_id: "", min_quantity: "", max_quantity: "" }]);
  const removeLimit = (key) => setLimits((l) => l.filter((x) => x._key !== key));
  const updateLimit = (key, field, val) => setLimits((l) => l.map((x) => (x._key === key ? { ...x, [field]: val } : x)));

  return (
    <Section title="Định mức theo Kho" action={!disabled && (
      <button onClick={addLimit} className="btn-ghost text-blue-600 border-blue-200 hover:bg-blue-50">
        <Plus size={16} /> Thêm kho
      </button>
    )}>
      {(!limits || limits.length === 0) && <div className="text-sm text-slate-400 py-2">Chưa cấu hình định mức kho.</div>}
      {limits && limits.length > 0 && (
        <div className="space-y-3">
          {limits.map((l) => (
            <div key={l._key || l.warehouse_id} className="flex flex-wrap items-center gap-4 attr-row p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-medium text-slate-500 mb-1">Kho chứa</label>
                <Select className={inputCls} disabled={disabled} value={l.warehouse_id || ""} onChange={(e) => updateLimit(l._key, "warehouse_id", e.target.value)}>
                  <option value="">-- Chọn Kho --</option>
                  {(lookups?.warehouses || []).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                </Select>
              </div>
              <div className="w-32">
                <label className="block text-xs font-medium text-slate-500 mb-1">Tồn tối thiểu</label>
                <div className="relative">
                  <input type="number" min="0" className={inputCls + (productUnit ? " pr-10" : "")} disabled={disabled} value={l.min_quantity || ""} onChange={(e) => updateLimit(l._key, "min_quantity", e.target.value)} placeholder="0" />
                  {productUnit && <span className="absolute right-2.5 top-1.5 text-[11px] text-slate-400 font-medium pointer-events-none">{productUnit}</span>}
                </div>
              </div>
              <div className="w-32">
                <label className="block text-xs font-medium text-slate-500 mb-1">Tồn tối đa</label>
                <div className="relative">
                  <input type="number" min="0" className={inputCls + (productUnit ? " pr-10" : "")} disabled={disabled} value={l.max_quantity || ""} onChange={(e) => updateLimit(l._key, "max_quantity", e.target.value)} placeholder="0" />
                  {productUnit && <span className="absolute right-2.5 top-1.5 text-[11px] text-slate-400 font-medium pointer-events-none">{productUnit}</span>}
                </div>
              </div>
              {!disabled && (
                <button onClick={() => removeLimit(l._key)} className="mt-5 p-2 text-rose-500 hover:bg-rose-100 rounded-md transition" title="Xóa">
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/* ============================ PRODUCT FORM ============================ */
export function ProductForm({ productId, copyId, onBack, onSaved, lookups }) {
  const [form, setForm] = useState({
    product_name: "", production_area: "", category: "", product_types: ["Thành phẩm"],
    product_group: "", unit: "Cm", barcode_type: "", tracking_type: "Theo lô",
    is_pqc_required: false, status: "Hoạt động", description: "",
  });
  const [warehouseLimits, setWarehouseLimits] = useState([]);
  // mỗi attr có _key ổn định để React render mượt khi thêm/xóa
  const [attributes, setAttributes] = useState([{ _key: 1, name: "", value: "" }]);
  const [keySeq, setKeySeq] = useState(2);
  const [code, setCode] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // Mã dự kiến khi thêm mới
  useEffect(() => { if (!productId) nextCode("products").then(setCode).catch(() => { }); }, [productId]);

  // Sao chép từ sản phẩm nguồn → SP mới
  useEffect(() => {
    if (productId || !copyId) return;
    api.get(copyId).then((d) => {
      setForm({
        product_name: (d.product_name || "") + " (copy)", production_area: d.production_area || "", category: d.category || "",
        product_types: (d.product_types && d.product_types.length) ? d.product_types : (d.product_type ? [d.product_type] : ["Thành phẩm"]), product_group: d.product_group || "", unit: d.unit || "",
        barcode_type: d.barcode_type || "", tracking_type: d.tracking_type || "Theo lô",
        is_pqc_required: !!d.is_pqc_required, status: d.status || "Hoạt động", description: d.description || "",
      });
      const whLimits = (d.warehouse_limits || []).map((w, i) => ({ _key: i + 1, ...w }));
      setWarehouseLimits(whLimits);
      const attrs = (d.attributes || []).map((a, i) => ({ _key: i + 1, name: a.name, value: a.value }));
      setAttributes(attrs.length ? attrs : [{ _key: 1, name: "", value: "" }]);
      setKeySeq((attrs.length || 1) + 1);
    }).catch((e) => toast.error("Lỗi tải SP nguồn: " + e.message));
  }, [copyId, productId]);

  // Nạp dữ liệu khi sửa
  useEffect(() => {
    if (!productId) return;
    api.get(productId).then((d) => {
      setCode(d.product_code || "");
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
    }).catch((e) => toast.error("Lỗi tải sản phẩm: " + e.message));
  }, [productId]);

  const addAttr = () => {
    setAttributes((a) => [...a, { _key: keySeq, name: "", value: "" }]);
    setKeySeq((s) => s + 1);
  };
  const removeAttr = (key) => setAttributes((a) => a.filter((x) => x._key !== key));
  const updateAttr = (key, field, val) =>
    setAttributes((a) => a.map((x) => (x._key === key ? { ...x, [field]: val } : x)));

  const [saving, guard] = useSaving();
  const save = async () => {
    if (!form.product_name) return toast.error("Vui lòng nhập Tên sản phẩm");
    const cleanAttrs = attributes
      .filter((a) => a.name && a.value)
      .map(({ name, value }) => ({ name, value }));
    const cleanLimits = warehouseLimits.map(({ warehouse_id, min_quantity, max_quantity }) => ({ warehouse_id, min_quantity, max_quantity }));
    try {
      if (productId) await api.update(productId, { ...form, attributes: cleanAttrs, warehouse_limits: cleanLimits });
      const created = productId ? null : await api.create({ ...form, attributes: cleanAttrs, warehouse_limits: cleanLimits });
      toast.success("Đã lưu thành công"); onSaved(created?.id); // tạo mới → ở lại màn chi tiết của bản ghi vừa tạo
    } catch (e) {
      toast.error("Lỗi lưu sản phẩm: " + e.message);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title={productId ? "Sửa sản phẩm" : (copyId ? "Thêm mới sản phẩm (sao chép)" : "Thêm mới sản phẩm")} onBack={onBack}
        actions={<button onClick={() => guard(save)} disabled={saving} className="btn-primary"><Save size={16} /> {saving ? "Đang lưu…" : "Lưu sản phẩm"}</button>} />

      <ProductFields form={form} set={set} code={code} disabled={false} />
      <WarehouseLimitsList limits={warehouseLimits} setLimits={setWarehouseLimits} lookups={lookups} disabled={false} productUnit={form.unit} />

      <style>{`
        .attr-row { animation: slideIn .18s ease; }
        @keyframes slideIn { from { opacity:0; transform: translateY(-4px);} to {opacity:1; transform:none;} }
      `}</style>
    </div>
  );
}
