import { useEffect, useRef, useState } from 'react';
import { countButton } from './InventoryCountForms';

export default function InventoryQrCamera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const read = useRef(onRead);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { read.current = onRead; }, [onRead]);
  useEffect(() => {
    if (!active) return;
    let stopped = false, timer = 0;
    let stream: MediaStream | undefined;
    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error();
        const decoder = (await import('jsqr')).default;
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
        if (stopped || !video.current) { stream.getTracks().forEach(track => track.stop()); return; }
        const preview = video.current;
        preview.srcObject = stream;
        await preview.play();
        if (stopped) return;
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error();
        const frame = () => {
          if (stopped || !preview.videoWidth || !preview.videoHeight) return;
          const scale = Math.min(1, 800 / Math.max(preview.videoWidth, preview.videoHeight));
          canvas.width = Math.max(1, Math.round(preview.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(preview.videoHeight * scale));
          context.drawImage(preview, 0, 0, canvas.width, canvas.height);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = decoder(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' });
          if (decoded) {
            window.clearInterval(timer);
            setActive(false);
            read.current(decoded.data);
          }
        };
        timer = window.setInterval(frame, 225);
      } catch {
        if (!stopped) {
          setActive(false);
          setError('Không mở được camera. Cho phép truy cập camera hoặc nhập mã in trên tem.');
        }
      }
    }
    void start();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
    };
  }, [active]);
  return <div className="space-y-2">
    <button className={countButton} type="button" onClick={() => { setError(''); setActive(value => !value); }}>
      {active ? 'Tắt camera' : 'Quét QR bằng camera'}
    </button>
    {active && <video className="w-full max-w-sm rounded-md" ref={video} autoPlay playsInline muted aria-label="Đưa tem QR vào khung hình" />}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
  </div>;
}
