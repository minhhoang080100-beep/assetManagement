import type { Equipment, MaintenanceItem, MaintenancePlan, Repair } from '../../lib/types';
import { formatStoredDate } from '../../lib/storedDate';
import { equipmentWorkflowStatus } from '../../lib/equipmentCondition';

function Signatures({ chief, author }: { chief: string; author: string }) {
  return <footer><div><b>{chief}</b></div><div><i>Ngày …… tháng …… năm …………</i><br /><b>{author}</b></div></footer>;
}

function Columns({ headers, widths }: { headers: string[]; widths: number[] }) {
  return <><colgroup>{widths.map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}</colgroup>
    <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead></>;
}

export function EquipmentRegisterPrint({ equipment }: { equipment: Equipment[] }) {
  const groups = new Map<string, Equipment[]>();
  for (const asset of equipment) {
    const department = asset.department || '';
    if (!groups.has(department)) groups.set(department, []);
    groups.get(department)!.push(asset);
  }
  return <>{[...groups].sort(([a], [b]) => a.localeCompare(b, 'vi')).map(([department, assets]) => {
    const rows = assets.sort((a, b) => a.code.localeCompare(b.code, 'vi', { numeric: true })).map((asset, i) => <tr key={asset.code}>
      <td>{i + 1}</td><td>{asset.name}</td><td>{asset.code}</td><td>{asset.specs}</td><td>{asset.purchaseYear}</td>
      <td>{(asset.verifiedCondition?.qualityGrade || asset.verifiedCondition?.operatingCondition
        ? [asset.verifiedCondition.qualityGrade, asset.verifiedCondition.operatingCondition, equipmentWorkflowStatus(asset)]
        : [asset.status, asset.condition != null && `${asset.condition}%`]).filter(Boolean).join(' · ')}</td><td />
    </tr>);
    return <article className="equipment-paper" key={department} lang="vi">
    <p className="equipment-form-code">BM.HCTH.05.05</p>
    <header><b>CÔNG TY CỔ PHẦN<br />CẢNG NGHỆ TĨNH</b><div><b>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</b><br /><b>Độc lập - Tự do - Hạnh phúc</b></div></header>
    <h1>DANH MỤC TRANG THIẾT BỊ MÁY MÓC</h1>
    <p><b>PHÒNG/ĐƠN VỊ:</b> {department || '………………………………'}</p>
    <table><Columns headers={['TT', 'Tên thiết bị', 'Mã thiết bị', 'Đặc tính kỹ thuật', 'Năm đưa vào sử dụng', 'Tình trạng', 'Ghi chú']} widths={[5, 19, 15, 26, 11, 15, 9]} />
      <tbody>{rows.slice(0, -1)}</tbody>
      <tbody className="equipment-closing">{rows.slice(-1)}<tr><td className="equipment-signatures" colSpan={7}><Signatures chief="Trưởng phòng/Đơn vị" author="Người theo dõi" /></td></tr></tbody>
    </table>
  </article>;
  })}</>;
}

export function EquipmentCardPrint({ equipment, repairs, plans }: { equipment: Equipment; repairs: Repair[]; plans: MaintenancePlan[] }) {
  const belongs = (row: { equipmentId?: string; equipmentCode: string }) => row.equipmentId && equipment._id
    ? row.equipmentId === equipment._id : [equipment.code, equipment.legacyCode].includes(row.equipmentCode);
  const linkedRepairs = new Map(repairs.filter(belongs).map(r => [`repair:${r._id}`, r]));
  const linkedMaintenance = new Map<string, MaintenanceItem>(plans.flatMap(p => p.items.filter(belongs).map(item => [`maintenance:${p._id}:${item._id}`, item] as const)));
  const events = (equipment.history || []).filter(e => ['Bảo dưỡng', 'Sửa chữa', 'Thay thế linh kiện'].includes(e.type))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return <article className="equipment-paper" lang="vi">
    <p className="equipment-form-code">BM.HCTH.05.06</p><h1>LÝ LỊCH THIẾT BỊ</h1>
    <p>1. Tên thiết bị: {equipment.name}<span className="equipment-field">Mã số: {equipment.code}</span></p>
    <p>2. Đặc tính kỹ thuật: {equipment.specs}</p>
    <p>3. Người sử dụng: {equipment.custodianName || '………………………………'}<span className="equipment-field">Năm sử dụng: {equipment.purchaseYear ?? '…………'}</span></p>
    <p>4. Phụ kiện kèm theo: {equipment.accessories}</p>
    <table><Columns headers={['Ngày thực hiện', 'Nội dung bảo dưỡng, sửa chữa/thay thế', 'Người/đơn vị thực hiện', 'Kết quả', 'Ghi chú']} widths={[15, 31, 17, 22, 15]} />
      <tbody>{events.map((event, index) => {
        const repair = event.sourceId ? linkedRepairs.get(event.sourceId) : undefined;
        const item = event.sourceId ? linkedMaintenance.get(event.sourceId) : undefined;
        const result = item ? [item.result, item.inspection?.testResult ?? item.acceptance?.testResult] : [repair?.acceptance?.testResult, repair?.acceptance?.technicalCondition];
        return <tr key={event._id || index}><td>{formatStoredDate(event.date, '')}</td>
          <td>{[event.type, item?.content || repair?.solution || event.description].filter(Boolean).join('\n')}</td>
          <td>{item?.performedBy || repair?.performedBy}</td><td>{result.filter(Boolean).join('\n')}</td>
          <td>{[repair?.reqCode, repair?.acceptance?.acceptanceNote, item?.note, item?.acceptance?.acceptanceNote].filter(Boolean).join('\n')}</td></tr>;
      })}</tbody><tbody className="equipment-closing">{Array.from({ length: Math.max(2, 6 - events.length) }, (_, i) => <tr key={'empty' + i} aria-hidden="true">{Array.from({ length: 5 }, (_, j) => <td key={j}>&nbsp;</td>)}</tr>)}
        <tr><td className="equipment-signatures" colSpan={5}><Signatures chief="Trưởng phòng HCTH" author="Người lập biểu" /></td></tr>
      </tbody>
    </table>
  </article>;
}
