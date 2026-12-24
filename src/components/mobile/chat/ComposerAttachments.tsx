/** ComposerAttachments — the strip of photos and videos above the message box. A photo's thumbnail opens it full screen. */
import { useState } from 'react';
import type { QueueImageAttachment } from '@/stores/queueStore';
import { Sheet } from '../kit';
import { CloseIcon } from '../kit/kitIcons';
import PhoneImageViewer from '../PhoneImageViewer';
import ComposerVideoChip from './ComposerVideoChip';
import type { ComposerMedia } from './useComposerMedia';
import styles from '@/styles/modules/mobile/Composer.module.css';

const PHOTO_DETENTS = ['large'] as const;

/** `locked`: the message is on its way to the Mac, with these in it. */
export default function ComposerAttachments({ media, locked }: { media: ComposerMedia; locked: boolean }) {
  const [viewing, setViewing] = useState<QueueImageAttachment | null>(null);
  const { images, videos, attached, removeImage } = media;
  return (
    <>
      {attached > 0 && (
        <ul className={styles.thumbs} aria-label="Photos and videos to send">
          {images.map((img, i) => (
            <li key={`${img.name}-${i}`} className={styles.thumb}>
              <button type="button" className={styles.thumbOpen} onClick={() => setViewing(img)} aria-label={`View ${img.name}`}>
                <img src={img.dataUrl} alt="" />
              </button>
              <button type="button" className={styles.thumbRemove} onClick={() => { if (!locked) removeImage(i); }} aria-disabled={locked || undefined} aria-label={`Remove ${img.name}`}>
                <CloseIcon />
              </button>
            </li>
          ))}
          {videos.videos.map((video) => (
            <ComposerVideoChip key={video.key} video={video} onRemove={videos.remove} onDuration={videos.setDuration} />
          ))}
        </ul>
      )}
      <Sheet open={viewing !== null} onClose={() => setViewing(null)} title={viewing?.name ?? 'Photo'} detents={PHOTO_DETENTS} testId="photo-view-sheet">
        {viewing && (
          <div className={styles.photoView}>
            <PhoneImageViewer src={viewing.dataUrl} alt={viewing.name} />
          </div>
        )}
      </Sheet>
    </>
  );
}
