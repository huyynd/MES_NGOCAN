// Khóa sửa của danh mục (docs/specs/khoa-sua-dung-chung.md). shifts, employees dùng chung với màn Nhân sự.
const { editLock } = require('./editLock');

module.exports = {
  customers: editLock({ entity: 'customers', noun: 'khách hàng', table: 'customers' }),
  machines: editLock({ entity: 'machines', noun: 'máy', table: 'machines' }),
  warehouses: editLock({ entity: 'warehouses', noun: 'kho', table: 'warehouses' }),
  zones: editLock({ entity: 'zones', noun: 'khu vực', table: 'zones' }),
  locations: editLock({ entity: 'locations', noun: 'vị trí', table: 'locations' }),
  shifts: editLock({ entity: 'shifts', noun: 'ca làm', table: 'shifts' }),
  employees: editLock({ entity: 'employees', noun: 'nhân viên', table: 'employees',
    ignore: ['pin_hash', 'pin_failed_count', 'pin_locked_until', 'face_consent_at', 'face_consent_version', 'face_consent_refused_at'] }),
};
