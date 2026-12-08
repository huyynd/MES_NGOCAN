# 09 — Giao diện (web và mobile)

> Nhánh `main` trên máy, ngày 2026-12-02. Chỉ đọc mã nguồn và đếm bằng grep; không mở app, không chạy thử trên trình duyệt. Web: React 18 + Vite 5 + Tailwind 3. Mobile: thư mục `mobile/` (TypeScript).
> Đếm grep chỉ là chỉ báo, không phải đo chính xác.

## 1. Cấu trúc web

| Hạng mục | Hiện trạng | Bằng chứng |
|---|---|---|
| Điểm vào | `src/main.jsx` nạp `../MesApp.jsx`, **nằm ở gốc repo, ngoài `src/`** | `src/main.jsx:6` |
| Tổng dòng | Khoảng 18.350 dòng trong `src/`, cộng 1.399 dòng `MesApp.jsx` | `wc -l` |
| Component dùng chung | `src/components.jsx` (595 dòng): `SearchSelect`, `DataTable`, `Modal`, `useDialog`, `Pagination`, `PageHeader`, `Section`, `DateInput`, `LoadError`, `confirmClose`… | `src/components.jsx:13-576` |
| Màu trạng thái | Tập trung ở `src/ui.js` (`BADGE`) | `src/ui.js:76` |
| Bundle sau build | **1 file JS 1,84 MB** (chưa nén), không chia nhỏ; không dùng `React.lazy` | `dist/assets/index-*.js`; grep `lazy(` = 0 |

### 1.1 File quá dài

| File | Dòng | Ghi chú |
|---|---|---|
| `src/modules/production/Production.jsx` | **1.631** | Tăng từ 1.473 (File 04) lên 1.631 sau đợt chốt lệnh |
| `MesApp.jsx` | 1.399 | Chứa khung app, menu **và cả màn Sản phẩm** |
| `src/modules/reports/DirectorReport.jsx` | 1.215 | |
| `src/modules/sales/Orders.jsx` | 1.160 | |
| `src/modules/auth/PermissionEditor.jsx` | 1.134 | |
| `Deliveries.jsx`, `EmployeeReport.jsx`, `OutputReport.jsx`, `Reports.jsx` | 820–905 | |

Có 10 file trên 700 dòng. Rủi ro: sửa một chỗ dễ vỡ chỗ khác, và AI đọc file không trọn ngữ cảnh (File 04 rủi ro 3).

## 2. Mobile gọi API mà backend `main` không có

| API mobile gọi | File mobile | Có trên `main`? | Ở đâu |
|---|---|---|---|
| `/kiosk/register`, `/register/claim`, `/time`, `/identify-account`, `/consent`, `/punch` | `mobile/src/api/kiosk.ts:73-97` | ❌ | nhánh `mobile-hr` (`backend/src/modules/hr/kiosk.route.js`) |
| `/hr/team/roster`, `/identify`, `/consent`, `/punch` | `mobile/src/api/team.ts:57-82` | ❌ | nhánh `mobile-hr` (`team.route.js`) |
| `POST /production-orders/:id/record-rolls` (ghi cuộn nhanh) | `mobile/src/api/production.ts` | ❌ | commit `3ee1821`, `758a198`, chưa gộp vào `main` |
| Đăng nhập, lệnh SX, phân công, kho, phiếu xuất, tái chế, phế, báo cáo, lịch làm việc, công nợ | các file còn lại | ✅ | |

Hệ quả: nếu build app mobile từ `main` và trỏ vào backend `main`, thì các màn **chấm công, kiosk và ghi cuộn nhanh sẽ báo lỗi 404**. Màn chat chưa thấy API tương ứng (File 05, **Cần xác nhận lại**).

Mobile cũng gọi `/receivables`, `/reports/director`, `/reports/kpi`. Các API này kiểm quyền ở backend (File 06), nên tài khoản công nhân không xem được tiền. Nhưng **app có ẩn sẵn menu hay không thì cần xác nhận lại**.

## 3. Tính nhất quán

| # | Mức | Vấn đề | Bằng chứng | Hướng xử lý gợi ý |
|---|---|---|---|---|
| G1 | Trung bình | **Hộp xác nhận của trình duyệt** (`window.confirm`/`alert`): 46 chỗ, trong khi đã có `Modal` riêng. Hộp mặc định không theo giao diện app, trên điện thoại hiển thị khác nhau, và dễ bấm nhầm OK ở thao tác xóa/hủy | Nhiều nhất: `Deliveries.jsx` (6), `Production.jsx` (6), `OutboundModule.jsx` (4), `PermissionEditor.jsx` (4) | Một component `ConfirmDialog` dùng chung, nút nguy hiểm màu đỏ, nêu rõ hậu quả |
| G2 | Trung bình | **Modal tự viết** (`fixed inset-0`) ở 15 file thay vì dùng `Modal`/`useDialog` có sẵn. Các bản tự viết có thể thiếu: đóng bằng Esc, giữ focus, cảnh báo khi có thay đổi chưa lưu | `Production.jsx` (4), `DirectorReport.jsx` (2), `Deliveries.jsx`, `Orders.jsx`, `Receivables.jsx` (2 mỗi file)… | Chuyển dần sang `Modal` |
| G3 | Thấp | **Bảng tự viết** (`<table>`) song song với `DataTable`: `Deliveries.jsx` 7, `Orders.jsx` 6, `MesApp.jsx` 6, `Production.jsx` 5. Phân trang và trạng thái rỗng mỗi nơi một kiểu | grep `<table` | Bảng nhập liệu (dòng hàng) tự viết là hợp lý. Bảng danh sách nên dùng `DataTable` |
| G4 | Thấp | 114 mã màu hex và 70 chỗ `style={{...}}` gõ thẳng, ngoài hệ màu Tailwind | grep | Đưa vào `tailwind.config.js` hoặc `ui.js` |
| G5 | Thấp | Nhãn trạng thái là chuỗi tiếng Việt lặp ở web, mobile và backend (ví dụ `"Đang vận chuyển"` có ở `Orders.jsx:21`, `ui.js:76`, `salesOrderController.js:10`) | File 04 §3, File 05 | Backend trả danh sách trạng thái; web lấy từ đó |

## 4. Trải nghiệm và khả năng truy cập

| # | Mức | Vấn đề | Bằng chứng | Hướng xử lý gợi ý |
|---|---|---|---|---|
| U1 | Trung bình | **Tải trang đầu nặng:** một file JS 1,84 MB gồm cả `recharts` và `xlsx`, kể cả với người chỉ dùng 1 màn. Trên mạng 4G tại xưởng sẽ chậm | `dist/assets/index-*.js`; `package.json:21-22` | `React.lazy` theo module; nạp `xlsx` chỉ khi bấm nhập/xuất Excel |
| U2 | Trung bình | **Danh sách tải toàn bộ** rồi mới phân trang ở trình duyệt (`usePager`), vì backend không phân trang (File 08 H1) | `components.jsx:277` | Phân trang phía server cho đơn hàng, phiếu giao, tồn kho |
| U3 | Thấp | Dòng bảng bấm được bằng `onClick` trên `<tr>`/`<td>` (6 chỗ). Không dùng được bàn phím, trình đọc màn hình không biết đây là nút | `MesApp.jsx:1148`; `Production.jsx:1086-1094` | Thêm `role="button"`, `tabIndex`, xử lý Enter, hoặc đặt link/nút trong ô |
| U4 | Thấp | Có 81 thuộc tính `aria-*` và `useDialog` hỗ trợ `labelledBy`. Ảnh đều có `alt`. Mức truy cập khá so với app nội bộ | grep | Giữ |
| U5 | Thấp | Responsive: 193 lớp `sm:`/`md:`/`lg:`, 28 vùng `overflow-x-auto` cho bảng rộng, menu có chế độ mobile (`MesApp.jsx:269`). **Chưa kiểm thực tế** trên màn hình nhỏ | grep | Kiểm bằng trình duyệt với `/mes-ui review` |

Điểm tốt: thông báo dùng `react-hot-toast` thống nhất (311 chỗ); không còn `console.log`, `TODO` hay `FIXME` trong code web; có `LoadError` dùng chung cho lỗi tải.

## 5. Mobile
- Gọi API qua `mobile/src/api/client.ts`. Lỗi 401 thì tự đăng xuất, trừ chính lời gọi đăng nhập/đăng xuất (`client.ts:38`). Đúng.
- `scrap.ts` dùng `any` cho dữ liệu trả về (`scrap.ts:14`, `:41`). Mất lợi ích của TypeScript ở luồng ghi phế.
- Không có test (File 07).

## 6. Đề xuất theo thứ tự
1. **Gộp hoặc tách rõ nhánh `mobile-hr`:** trước khi phát hành app mobile, phải chốt backend nào đi kèm (§2).
2. `ConfirmDialog` dùng chung thay 46 chỗ `confirm`/`alert`. Ưu tiên các thao tác xóa, hủy, đảo phiếu (G1).
3. Chia nhỏ bundle (U1). Ít rủi ro, hiệu quả thấy ngay.
4. Tách `Production.jsx` và đưa màn Sản phẩm ra khỏi `MesApp.jsx`, chuyển `MesApp.jsx` vào `src/`.
5. Chạy `/mes-ui review` cho từng màn để kiểm thực tế (responsive, độ tương phản). Đợt audit này chưa làm phần đó.
