/** The QR code and typed code for a phone, tablet or computer. Loaded only when asked for: the encoder is its weight. */
import { useMemo } from 'react';
import { qrSvg } from '@/lib/qrSvg';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/UserCenter.module.css';

export default function PairingCode({ link }: { link: string }) {
  const t = useT();
  const qr = useMemo(() => qrSvg(link), [link]);
  return (
    <svg className={styles.qr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={t('uc.add.qr')} shapeRendering="crispEdges">
      <rect className={styles.qrLight} width={qr.size} height={qr.size} />
      <path className={styles.qrDark} d={qr.path} />
    </svg>
  );
}
