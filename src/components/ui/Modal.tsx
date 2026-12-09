import { useEffect, useRef, useCallback, type ReactNode } from 'react';
import { useUiStore } from '@/stores/uiStore';
import { useBackLayer } from '@/lib/backLayers';
import { useT } from '@/stores/languageStore';
import styles from '@/styles/modules/Modal.module.css';

interface ModalProps {
  modalId: string;
  children: ReactNode;
  title?: string;
  onClose?: () => void;
  panelClassName?: string;
  /**
   * While true, Escape, the backdrop, Back and the corner button do not close the dialog: for a
   * dialog in the middle of work that closing would not stop (the person would read it as a cancel).
   */
  locked?: boolean;
  /** Asked before any way of closing it; false keeps it open (unsaved edits, say). */
  beforeClose?: () => boolean;
}

export default function Modal({ modalId, children, title, onClose, panelClassName, locked = false, beforeClose }: ModalProps) {
  const t = useT();
  const activeModal = useUiStore((s) => s.activeModal);
  const closeModal = useUiStore((s) => s.closeModal);
  const overlayRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const isOpen = activeModal === modalId;

  const handleClose = useCallback(() => {
    if (locked || beforeClose?.() === false) return;
    closeModal();
    onClose?.();
  }, [closeModal, onClose, locked, beforeClose]);
  // In the phone app, Android's back closes the dialog, not the screen under it (AASC-48).
  useBackLayer(isOpen, handleClose);

  // ESC to close
  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  // Focus trap. The focusable set is read on every Tab, not once at open, and
  // skips disabled controls: a confirm button that stays disabled until a field
  // is filled in used to be `last`, so focus could never equal it and Tab
  // walked out of the dialog.
  useEffect(() => {
    if (!isOpen || !contentRef.current) return;
    const content = contentRef.current;
    const focusables = () => Array.from(content.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )).filter((el) => !(el as HTMLButtonElement).disabled);

    focusables()[0]?.focus();

    function trapFocus(e: KeyboardEvent) {
      if (e.key !== 'Tab') return;
      const focusable = focusables();
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }

    document.addEventListener('keydown', trapFocus);
    return () => document.removeEventListener('keydown', trapFocus);
  }, [isOpen]);

  if (!isOpen) return null;

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === overlayRef.current) {
      handleClose();
    }
  }

  return (
    <div ref={overlayRef} onClick={handleOverlayClick} className={styles.overlay}>
      <div
        ref={contentRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`${styles.panel}${panelClassName ? ` ${panelClassName}` : ''}`}
      >
        {title && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <h3>{title}</h3>
            <button onClick={handleClose} aria-label={t('ui.close')} className={styles.closeBtn} disabled={locked}>
              x
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
