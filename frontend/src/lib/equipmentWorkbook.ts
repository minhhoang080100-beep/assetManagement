import type { Cell, Row } from 'exceljs';
import type { Equipment } from './types';
import { writeWorkbook } from './excel.ts';

const headers = {
  code: 'Mã Thiết Bị', name: 'Tên Thiết Bị', specs: 'Cấu hình/Thông số',
  department: 'Đơn vị sử dụng', status: 'Trạng thái', condition: 'Phẩm chất (%)',
  purchaseYear: 'Năm sử dụng', price: 'Đơn giá (đồng)',
} as const;
type Field = keyof typeof headers;
type CatalogRow = Pick<Equipment, Field>;
const aliases: Record<string, Field> = {
  'Mã': 'code', 'Tên': 'name', 'Thông số': 'specs', 'Đơn vị': 'department',
  'Năm mua': 'purchaseYear', 'Đơn giá': 'price',
};
const headerFields = new Map<string, Field>();
for (const field of Object.keys(headers) as Field[]) headerFields.set(headers[field], field);
for (const [label, field] of Object.entries(aliases)) headerFields.set(label, field);

export function exportEquipmentWorkbook(items: Equipment[]) {
  const rows = items.map(item => ({
    [headers.code]: item.code, [headers.name]: item.name, [headers.specs]: item.specs ?? '',
    [headers.department]: item.department, [headers.status]: item.status,
    [headers.condition]: item.condition ?? null, [headers.purchaseYear]: item.purchaseYear ?? null,
    [headers.price]: item.price ?? null,
  }));
  return writeWorkbook('Tai_San', rows, `Danh_sach_tai_san_${new Date().toISOString().split('T')[0]}.xlsx`,
    [15, 25, 40, 25, 15, 15, 15, 18], Object.values(headers));
}

function cellValue(cell: Cell, where: string): string | number | null {
  let value = cell.value;
  if (value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)) {
    // The ExcelJS value object omits falsy results. The cell accessor preserves a cached 0.
    value = cell.result;
    if (value == null) throw new Error(`${where} có công thức chưa có kết quả. Hãy tính lại và lưu file trong Excel.`);
  }
  if (value == null) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map(part => part.text).join('').trim() || null;
    if ('text' in value && typeof value.text === 'string') return value.text.trim() || null;
  }
  throw new Error(`${where} chứa giá trị lỗi hoặc không đọc được. Hãy kiểm tra ô trong Excel.`);
}

export async function readEquipmentWorkbook(file: File): Promise<CatalogRow[]> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('File Excel không có trang tính.');
  const columns = new Map<Field, number>();
  sheet.getRow(1).eachCell((cell, col) => {
    const field = headerFields.get(cell.text.trim());
    if (!field) return;
    if (columns.has(field)) throw new Error(`Dòng 1 có nhiều cột “${headers[field]}”.`);
    columns.set(field, col);
  });
  const missing = (['code', 'name', 'department'] as const).filter(field => !columns.has(field));
  if (missing.length) {
    throw new Error(`Dòng 1 của trang “${sheet.name}” thiếu cột ${missing.map(field => headers[field]).join(', ')}. Hãy dùng mẫu một dòng tiêu đề từ nút Xuất Excel của danh mục thiết bị.`);
  }
  function parseRow(row: Row): CatalogRow {
    const where = (field: Field) => `Dòng ${row.number}, cột “${headers[field]}”`;
    const read = (field: Field) => {
      const col = columns.get(field);
      return col === undefined ? null : cellValue(row.getCell(col), where(field));
    };
    const text = (field: Field, required = false) => {
      const value = read(field);
      if (typeof value === 'string') return value;
      if (field === 'code' && typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
      if (value == null && !required) return '';
      throw new Error(`${where(field)} cần nội dung văn bản${required ? ' và không được để trống' : ''}.`);
    };
    const numeric = (field: 'condition' | 'price' | 'purchaseYear', min: number, max = Infinity) => {
      const value = read(field);
      if (value == null) return null;
      const number = typeof value === 'number' || /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
        ? Number(value) : NaN;
      if (!Number.isFinite(number) || number < min || number > max || (field === 'purchaseYear' && !Number.isInteger(number))) {
        throw new Error(`${where(field)} không hợp lệ. ${field === 'condition' ? 'Nhập số từ 0 đến 100.' : field === 'price' ? 'Nhập đơn giá từ 0 đồng.' : 'Nhập năm nguyên từ 1990 đến 2100.'}`);
      }
      return number;
    };
    const status = text('status') || null;
    if (status !== null && status !== 'Tốt' && status !== 'Kém phẩm chất') {
      throw new Error(`${where('status')} có giá trị “${status}”. Cho phép Tốt, Kém phẩm chất hoặc ô trống. Trạng thái sửa chữa và thanh lý cần hồ sơ nghiệp vụ.`);
    }
    return {
      code: text('code', true), name: text('name', true), specs: text('specs'),
      department: text('department', true), status,
      condition: numeric('condition', 0, 100), purchaseYear: numeric('purchaseYear', 1990, 2100),
      price: numeric('price', 0),
    };
  }
  const items: CatalogRow[] = [];
  const firstRows = new Map<string, number>();
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const item = parseRow(row);
    const key = item.code.normalize('NFKC').toLocaleLowerCase('vi');
    const first = firstRows.get(key);
    if (first !== undefined) throw new Error(`Dòng ${rowNumber} trùng mã thiết bị “${item.code}” với dòng ${first}.`);
    firstRows.set(key, rowNumber);
    items.push(item);
  });
  if (!items.length) throw new Error('Trang danh mục có tiêu đề nhưng chưa có dòng thiết bị.');
  if (items.length > 1000) throw new Error('Mỗi lần nhập tối đa 1.000 dòng thiết bị.');
  return items;
}
