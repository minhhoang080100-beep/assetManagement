export type Kind = 'loan' | 'return' | 'transfer';
export type Status = 'pending' | 'received' | 'cancelled';
type Actor = { username: string; department: string };
export type Movement = {
  _id: string; kind: Kind; status: Status; fromDepartment: string; toDepartment: string;
  effectiveOn: string; dueOn?: string; reference: string; note?: string;
  createdBy: Actor; recordedAt: string; decidedBy?: Actor; decidedAt?: string; decisionNote?: string;
  receive: boolean; cancel: boolean; batchId?: string; batchPurpose?: 'transfer' | 'merger';
};
export type AssetRow = {
  code: string; legacyCode?: string; importedCode?: string; name: string; department?: string; holder?: string; holderConfirmed?: boolean; onLoan?: boolean;
  overdue?: boolean; dueOn?: string; revision: number; available: Kind[]; movements: Movement[];
};
