// Khóa sửa của nhóm kỹ thuật (docs/specs/khoa-sua-dung-chung.md)
const { editLock } = require('../../core/lib/editLock');

module.exports = {
  bomLock: editLock({ entity: 'boms', noun: 'định mức', table: 'boms', children: [['bom_lines', 'bom_id']] }),
  processLock: editLock({ entity: 'processes', noun: 'quy trình', table: 'tech_processes', children: [['process_steps', 'process_id']] }),
  productLock: editLock({ entity: 'products', noun: 'sản phẩm', table: 'products' }),
};
