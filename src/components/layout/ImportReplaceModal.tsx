import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { useT } from '@/stores/languageStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/Modal.module.css';

export const IMPORT_REPLACE_MODAL_ID = 'import-replace';

interface Props {
  /** Sessions open now; the import closes them. */
  open: number;
  /** Sessions in the workspace about to be imported. */
  saved: number;
  onConfirm: () => void;
}

/** Importing replaces the whole workspace (lib/workspaceSnapshot.ts), so running agents are asked about first. */
export default function ImportReplaceModal({ open, saved, onConfirm }: Props) {
  const t = useT();
  const closeModal = useUiStore((s) => s.closeModal);
  return (
    <Modal modalId={IMPORT_REPLACE_MODAL_ID} title={t('header.importReplaceTitle')}>
      <p>{t('header.importReplaceBody', { open, saved })}</p>
      <div className={styles.actions}>
        <Button onClick={closeModal}>{t('header.importReplaceCancel')}</Button>
        <Button variant="danger" onClick={() => { closeModal(); onConfirm(); }}>{t('header.importReplaceConfirm')}</Button>
      </div>
    </Modal>
  );
}
