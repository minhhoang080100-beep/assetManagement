import { useState } from 'react';
import { ExternalLink, LoaderCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';

interface AttachmentLinkProps {
  path?: string | null;
  label?: string;
  className?: string;
}

export default function AttachmentLink({
  path,
  label = 'Mở chứng từ',
  className = 'inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60',
}: AttachmentLinkProps) {
  const [opening, setOpening] = useState(false);
  if (!path) return null;

  return (
    <button
      type="button"
      className={className}
      disabled={opening}
      onClick={async () => {
        setOpening(true);
        try {
          await api.openAttachment(path);
        } catch (error) {
          toast.error(getErrorMessage(error, 'Không thể mở tài liệu.'));
        } finally {
          setOpening(false);
        }
      }}
    >
      {opening
        ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        : <ExternalLink className="h-4 w-4" aria-hidden="true" />}
      {opening ? 'Đang mở…' : label}
    </button>
  );
}
