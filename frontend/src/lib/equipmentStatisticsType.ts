import type { Equipment } from './types';
import { EQUIPMENT_TYPE_MAP } from './constants.ts';
import { equipmentTypeCode } from './equipmentProfile.ts';

// Match the product being counted at the start of its name. A desk for a printer,
// a keyboard or a monitor is a separate asset even when its name mentions a PC.
const nameRules: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:bo )?ban (?:va )?ghe\b/, 'Bộ bàn ghế'],
  [/^(?:bo )?(?:ban phim|chuot may tinh)\b/, 'Phụ kiện máy tính'],
  [/^(?:hop muc|muc in|cum trong|trong may in)\b/, 'Vật tư máy in'],
  [/^may tinh (?:bo tui|cam tay)\b/, 'Máy tính cầm tay'],
  [/^may tinh tien\b/, 'Máy tính tiền'],
  [/^(?:bo )?(?:may (?:vi )?tinh|laptop|desktop|workstation|pc|macbook)\b/, EQUIPMENT_TYPE_MAP.MT],
  [/^(?:may in|printer)\b/, EQUIPMENT_TYPE_MAP.MI],
  [/^(?:dieu hoa|may lanh)\b/, EQUIPMENT_TYPE_MAP.DH],
  [/^may (?:photocopy|photo)\b/, EQUIPMENT_TYPE_MAP.MP],
  [/^may (?:quet|scan)\b/, EQUIPMENT_TYPE_MAP.MS],
  [/^may chieu\b/, EQUIPMENT_TYPE_MAP.MC],
  [/^(?:ti ?vi|tv)\b/, EQUIPMENT_TYPE_MAP.TV],
  [/^(?:bo )?(?:sofa|sopha|sa ?long)\b/, 'Sofa'],
  [/^(?:bo )?ghe\b/, 'Ghế'],
  [/^ban (?:lam viec|an|hoc|van phong|go|sat|inox|ca nhan|hoa phat|tiep khach|tron|le tan|hop|hoi hop|gap|giao ban|tiem|de|dat|may (?:in|tinh))\b|^ban$/, 'Bàn'],
  [/^tu lanh\b/, 'Tủ lạnh'],
  [/^tu (?:rack|may chu|mang)\b/, 'Tủ mạng, tủ máy chủ'],
  [/^(?:hoc tu|tu (?:go|sat|tai lieu|ho so|sach|quan ao|ke|dung|thuoc|mini dau giuong|(?:hp )?\d+ buong))\b|^tu$/, 'Tủ'],
  [/^(?:ke\b|gia (?:de|chung tu|bat dia|tai lieu)\b)/, 'Giá, kệ'],
  [/^giuong\b/, 'Giường'],
  [/^quat\b/, 'Quạt'],
  [/^(?:chan ga|bo chan ga)\b/, 'Chăn, ga, gối, đệm'],
  [/^(?:binh nong lanh|nong lanh truc tiep|binh nuoc nong$)\b/, 'Bình nóng lạnh'],
  [/^cay (?:nuoc )?nong lanh\b/, 'Cây nước nóng lạnh'],
  [/^bon nuoc\b/, 'Bồn nước'],
  [/^(?:\d+ )?(?:amly|amply|micro|mic|loa)\b.*\b(?:micro|mic|loa|amly|amply)\b/, 'Bộ âm thanh'],
  [/^loa\b/, 'Loa'],
  [/^(?:micro|mic)\b/, 'Micro'],
  [/^ket (?:sat|con dau)\b/, 'Két'],
  [/^tuong bac\b/, 'Tượng'],
  [/^buc\b/, 'Bục'],
  [/^(?:actomat|aptomat)\b/, 'Áptômát'],
  [/^on ap\b/, 'Ổn áp'],
  [/^bo dam\b/, 'Bộ đàm'],
  [/^may dem tien\b/, 'Máy đếm tiền'],
];

const normalizeName = (value: string) => value.toLocaleLowerCase('vi').normalize('NFD')
  .replace(/\p{M}/gu, '').replaceAll('đ', 'd').replace(/[^a-z0-9]+/g, ' ').trim();

const otherProductNames = [
  'Máy lọc không khí', 'Máy bơm nước', 'Máy hút bụi', 'Máy phun rửa', 'Máy biến áp',
  'Máy hủy tài liệu', 'Máy đóng chứng từ', 'Máy đóng gáy', 'Bình ga', 'Thùng đựng phiếu',
].map(label => ({ prefix: normalizeName(label), label }));

export function getEquipmentStatisticsType(asset: Equipment): string {
  const code = equipmentTypeCode(asset);
  const label = Object.hasOwn(EQUIPMENT_TYPE_MAP, code) ? EQUIPMENT_TYPE_MAP[code] : '';
  const name = normalizeName(asset.name);
  const fallback = code === 'NT' ? 'Nội thất khác' : label || EQUIPMENT_TYPE_MAP.TB;

  // Older profiles can use TV for a standalone monitor. A screen and a CPU
  // recorded together are one catalog entry of the type supplied by the owner.
  if (/^man (?:hinh|chieu)\b/.test(name)) {
    if (/\b(?:cpu|laptop|desktop|macbook)\b|\b(?:va|kem) (?:may tinh|may chieu)\b/.test(name)) return fallback;
    return /^man (?:hinh )?chieu\b/.test(name) ? 'Màn chiếu' : 'Màn hình';
  }
  // For specific profiles the recorded type also covers brand/model-only names.
  if (label && !['TB', 'NT', 'MT', 'MI'].includes(code)) return label;

  const byName = nameRules.find(([pattern]) => pattern.test(name))?.[1];
  return byName ?? otherProductNames.find(({ prefix }) => name === prefix || name.startsWith(prefix + ' '))?.label ?? fallback;
}
