import { useEffect, useRef, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import { useReactToPrint } from 'react-to-print';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { assertPageSession } from '../lib/pageSession';
import { getErrorMessage } from '../lib/errors';
import type { Equipment, MaintenancePlan, Repair } from '../lib/types';
import { EquipmentCardPrint, EquipmentRegisterPrint } from './templates/EquipmentRegisterPrint';

const pageStyle = `
  @page { size: A4 portrait; margin: 14mm; }
  .equipment-paper { font: 11pt/1.35 "Times New Roman", serif; color: #111; white-space: pre-line; overflow-wrap: anywhere; }
  .equipment-paper + .equipment-paper { break-before: page; }
  .equipment-form-code { text-align: right; }
  .equipment-field { margin-left: 8mm; }
  .equipment-paper header, .equipment-paper footer { display: flex; justify-content: space-around; gap: 8mm; text-align: center; }
  .equipment-paper h1 { text-align: center; font-size: 16pt; font-weight: bold; margin: 6mm 0; }
  .equipment-paper p { margin: 2mm 0; }
  .equipment-paper table { table-layout: fixed; width: 100%; margin: 5mm 0; border-collapse: collapse; }
  .equipment-paper th, .equipment-paper td { border: 1px solid #333; padding: 1.5mm; vertical-align: top; }
  .equipment-paper td { text-align: left; }
  .equipment-paper .equipment-signatures { border: 0; padding: 0; }
  .equipment-closing { break-inside: avoid; }
  .equipment-paper thead { display: table-header-group; }
  .equipment-paper tr, .equipment-paper footer { break-inside: avoid; }
  .equipment-paper footer { min-height: 26mm; margin-top: 5mm; }
`;
type Props = { kind: 'list'; rows: Equipment[] } | { kind: 'card'; equipment: Equipment; repairs: Repair[] };

export default function EquipmentFormPrintAction(props: Props) {
  const contentRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const queryClient = useQueryClient();
  const [paper, setPaper] = useState<ReactElement | null>(null);
  const [preparing, setPreparing] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const print = useReactToPrint({ contentRef, pageStyle,
    documentTitle: props.kind === 'list' ? 'BM.HCTH.05.05 - Danh mục thiết bị' : `BM.HCTH.05.06 - ${props.equipment.code}`,
    onAfterPrint: () => setPaper(null), onPrintError: () => { setPaper(null); toast.error('Không thể mở biểu mẫu để in.'); },
  });

  async function prepare() {
    try {
      setPreparing(true);
      assertPageSession();
      let snapshot;
      if (props.kind === 'list') snapshot = <EquipmentRegisterPrint equipment={props.rows} />;
      else {
        const needsPlans = props.equipment.history?.some(event => event.sourceId?.startsWith('maintenance:'));
        const plans = needsPlans ? await queryClient.fetchQuery({
          queryKey: ['maintenance-plans'], queryFn: () => api.get<MaintenancePlan[]>('/api/maintenance-plans'),
        }) : [];
        snapshot = <EquipmentCardPrint equipment={props.equipment} repairs={props.repairs} plans={plans} />;
      }
      if (!mounted.current) return;
      assertPageSession();
      flushSync(() => setPaper(snapshot));
      print();
    } catch (error) { if (mounted.current) toast.error(getErrorMessage(error, 'Không thể chuẩn bị biểu mẫu để in.')); }
    finally { if (mounted.current) setPreparing(false); }
  }

  return <>
    <button type="button" onClick={() => void prepare()} disabled={preparing || Boolean(paper) || (props.kind === 'list' && !props.rows.length)}
      className="inline-flex min-h-11 items-center gap-2 rounded-md border bg-background px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
      title={props.kind === 'list' ? 'In toàn bộ thiết bị của đơn vị đang chọn, mỗi đơn vị một danh mục.' : 'In lý lịch theo BM.HCTH.05.06'}>
      <Printer size={16} aria-hidden="true" />{preparing ? 'Đang chuẩn bị in…' : props.kind === 'list' ? 'In danh mục theo đơn vị (05.05)' : 'In lý lịch thiết bị (05.06)'}
    </button>
    {paper && <div hidden><div ref={contentRef}>{paper}</div></div>}
  </>;
}
