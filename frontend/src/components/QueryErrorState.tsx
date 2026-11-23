import { AlertTriangle, RefreshCw } from 'lucide-react';

interface QueryErrorStateProps {
  title?: string;
  message: string;
  onRetry: () => void;
  isRetrying?: boolean;
}

export default function QueryErrorState({
  title = 'Không thể tải dữ liệu',
  message,
  onRetry,
  isRetrying = false,
}: QueryErrorStateProps) {
  return (
    <div className="flex min-h-64 items-center justify-center p-4" role="alert">
      <div className="w-full max-w-xl rounded-xl border border-red-300 bg-red-50 p-6 text-center text-red-950">
        <AlertTriangle className="mx-auto h-10 w-10 text-red-700" aria-hidden="true" />
        <h2 className="mt-3 text-lg font-bold">{title}</h2>
        <p className="mt-2 text-sm leading-6">{message}</p>
        <button
          type="button"
          onClick={onRetry}
          disabled={isRetrying}
          className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isRetrying ? 'animate-spin' : ''}`} aria-hidden="true" />
          {isRetrying ? 'Đang thử lại…' : 'Thử tải lại'}
        </button>
      </div>
    </div>
  );
}
