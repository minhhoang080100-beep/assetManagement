import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { FormEvent } from 'react';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { isAccountingCustodian } from '../lib/access';
import type { AuthUser, InventoryArchive } from '../lib/types';
import { countInput, saveButton } from './InventoryCountForms';

const date = (value: string) => new Date(value).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const timestamp = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

export default function InventoryCustodyPanel({ record, kind }: { record: InventoryArchive; kind: 'audits' | 'disposals' }) {
  const { user } = useOutletContext<{ user: AuthUser }>();
  const queryClient = useQueryClient();
  const { custody, accountingDestinations = [] } = record;
  const canSend = user.role === 'HCTH' && !custody && accountingDestinations.length > 0;
  const canReceive = custody && !custody.receivedAt && custody.accountingDepartment === user.department
    && isAccountingCustodian(user) && custody.sentBy !== user.username;
  const queryKey = [kind === 'audits' ? 'inventory-audits' : 'disposals'];
  const mutation = useMutation({
    mutationFn: ({ action, body }: { action: 'handoff' | 'receipt'; body: object }) =>
      api.post(`/api/inventory/${kind}/${record._id}/${action}`, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending || (!canSend && !canReceive)) return;
    const data = new FormData(event.currentTarget);
    if (data.get('confirmed') !== 'on') return;
    const values = (key: string) => String(data.get(key) ?? '').trim();
    if (canSend) mutation.mutate({ action: 'handoff', body: {
      accountingDepartment: values('department'), hcthLocation: values('location'), signedReference: values('reference'), signedCopyHandedOver: true,
    } });
    else mutation.mutate({ action: 'receipt', body: { accountingLocation: values('location'), signedCopyReceived: true } });
  }

  if (!custody && user.role !== 'HCTH') return null;
  return <section aria-label="Lưu hồ sơ HCTH và Kế toán" className="space-y-2 rounded-md border bg-slate-50 p-3 text-sm">
    <h4 className="font-semibold">Lưu hồ sơ HCTH và Kế toán</h4>
    <p role="status">{custody?.receivedAt ? 'Kế toán đã xác nhận nhận bản giấy có ký.' : custody ? 'Chờ Kế toán xác nhận đã nhận bản giấy có ký.' : 'HCTH chưa ghi nhận bàn giao bản giấy có ký.'}</p>
    {record.retentionUntil ? <p>Lưu đến {date(record.retentionUntil)} ({kind === 'audits' ? 5 : 10} năm từ ngày {record.completedDate ? 'hoàn tất hồ sơ' : 'ghi bàn giao do thiếu ngày hoàn tất'}).</p>
      : <p>Hồ sơ cũ thiếu ngày hoàn tất. Thời hạn lưu {kind === 'audits' ? 5 : 10} năm được tính từ ngày ghi bàn giao.</p>}
    {custody && <div className="break-words space-y-1">
      <p>Số/ký hiệu bản giấy có ký: {custody.signedReference}</p>
      <p>HCTH lưu tại {custody.hcthLocation}. Người ghi giao: {custody.sentBy} · {timestamp(custody.sentAt)}</p>
      <p>Đơn vị nhận: {custody.accountingDepartment}</p>
      {custody.receivedAt && <p>Kế toán lưu tại {custody.accountingLocation}. Người ghi nhận: {custody.receivedBy} · {timestamp(custody.receivedAt)}</p>}
    </div>}
    {(canSend || canReceive) && <form key={canSend ? 'handoff' : 'receipt'} className="space-y-2" onSubmit={submit}>
      <fieldset disabled={mutation.isPending} className="space-y-2">
        {canSend && <>
          <label className="block">Số/ký hiệu bản giấy có ký<input name="reference" required maxLength={300} className={countInput} /></label>
          <label className="block">Đơn vị Kế toán nhận<select name="department" required defaultValue={accountingDestinations.length === 1 ? accountingDestinations[0] : ''} className={countInput}>
            <option value="" disabled>Chọn đơn vị nhận</option>{accountingDestinations.map(department => <option key={department}>{department}</option>)}
          </select></label>
        </>}
        <label className="block">{canSend ? 'Vị trí lưu bản HCTH' : 'Vị trí lưu bản Kế toán'}<input name="location" required maxLength={300} className={countInput} /></label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="confirmed" required />{canSend ? 'Tôi đã bàn giao bản giấy có ký cho đơn vị đã chọn.' : 'Tôi đã đối chiếu số/ký hiệu và nhận bản giấy có ký.'}</label>
        <button type="submit" className={saveButton}>{mutation.isPending ? 'Đang ghi nhận…' : canSend ? 'Ghi bàn giao' : 'Xác nhận đã nhận'}</button>
      </fieldset>
      {mutation.isError && <p role="alert" className="text-red-700">{getErrorMessage(mutation.error, 'Không thể ghi nhận giao nhận hồ sơ.')}</p>}
    </form>}
  </section>;
}
