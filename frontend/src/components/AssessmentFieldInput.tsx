import type { AssessmentField } from '../lib/equipmentProfile';

type Props = {
  field: AssessmentField;
  value: string;
  onChange: (value: string) => void;
  options?: string[];
  className: string;
};

export default function AssessmentFieldInput({ field, value, onChange, options, className }: Props) {
  if (options) return <select className={className} value={value} onChange={event => onChange(event.target.value)}>
    <option value="">Chưa chọn</option>
    {options.map(option => <option key={option}>{option}</option>)}
  </select>;
  const placeholder = field === 'conditionNote' ? 'Ví dụ: Máy vẫn in được nhưng thường kẹt giấy ở khay dưới.'
    : field === 'recommendationNote' ? 'Ví dụ: Phòng đề nghị kiểm tra cụm kéo giấy để tiếp tục sử dụng.' : undefined;
  return <textarea className={className} value={value} onChange={event => onChange(event.target.value)}
    maxLength={600} rows={2} placeholder={placeholder} />;
}
