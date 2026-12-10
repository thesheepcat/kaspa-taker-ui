import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** A QR code of `value`, drawn on white so every wallet camera reads it in both themes. */
export function QrCode({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { margin: 2, width: size * 2, errorCorrectionLevel: 'M' }).then(
      (url) => live && setSrc(url),
      () => live && setSrc(null),
    );
    return () => {
      live = false;
    };
  }, [value, size]);
  return (
    <div className="rounded-lg bg-white p-1" style={{ width: size + 8, height: size + 8 }}>
      {src && <img src={src} alt={label} width={size} height={size} />}
    </div>
  );
}
