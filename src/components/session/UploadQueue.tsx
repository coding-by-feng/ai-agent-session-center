/**
 * UploadQueue — the Files tab's upload list (Dec 9 2026), docked to the bottom of the tree panel.
 *
 * One line per file, or per dropped folder (its files counted: "data/ · 3 of 14"). A line shows its
 * progress and a ✕ that cancels it while it runs, or clears it once it failed. A file that already
 * exists asks Replace / Keep both / Skip on its own line, folder or not. Renders nothing when empty.
 */
import { useMemo } from 'react';
import { useUploadQueueStore, type UploadRow } from '@/stores/uploadQueueStore';
import { baseName, formatBytes, isActiveUpload as isActive, uploadLines, uploadPct as pct } from '@/lib/uploadLines';
import { groupName } from '@/lib/droppedFiles';
import styles from '@/styles/modules/UploadQueue.module.css';

function Bar({ value }: { value: number }) {
  return (
    <progress className={styles.bar} max={100} value={value} aria-label="Upload progress" />
  );
}

function FileLine({ row }: { row: UploadRow }) {
  const { cancel, dismiss, answerExists } = useUploadQueueStore.getState();
  const name = baseName(row.relPath);
  if (row.state === 'exists') {
    return (
      <li className={`${styles.line} ${styles.ask}`}>
        <span className={styles.text}>
          <span className={styles.name} title={row.relPath}>{name}</span> already exists
          {row.existingSize !== undefined && ` (${formatBytes(row.existingSize)})`}
        </span>
        <span className={styles.choices}>
          <button type="button" className={styles.choice} onClick={() => answerExists(row.id, 'replace')}>Replace</button>
          <button type="button" className={styles.choice} onClick={() => answerExists(row.id, 'rename')}>Keep both</button>
          <button type="button" className={styles.choice} onClick={() => answerExists(row.id, 'skip')}>Skip</button>
        </span>
      </li>
    );
  }
  const status =
    row.state === 'queued' ? 'Waiting'
      : row.state === 'uploading' ? `${pct(row.sent, row.file.size)}%`
        : row.state === 'done' ? (row.savedAs ? `Saved as ${baseName(row.savedAs)}` : 'Uploaded')
          : row.state === 'cancelled' ? 'Cancelled'
            : row.state === 'skipped' ? 'Skipped'
              : row.error ?? 'Failed';
  return (
    <li className={styles.line} data-state={row.state}>
      <span className={styles.text}>
        <span className={styles.name} title={row.relPath}>{name}</span>
        <span className={styles.status}>{status}</span>
      </span>
      {row.state === 'uploading' && <Bar value={pct(row.sent, row.file.size)} />}
      {isActive(row) && (
        <button type="button" className={styles.x} onClick={() => cancel(row.id)} aria-label={`Cancel uploading ${name}`}>✕</button>
      )}
      {row.state === 'failed' && (
        <button type="button" className={styles.x} onClick={() => dismiss(row.id)} aria-label={`Clear ${name}`}>✕</button>
      )}
    </li>
  );
}

function GroupLine({ group, rows }: { group: string; rows: UploadRow[] }) {
  const { cancelGroup, dismissGroup } = useUploadQueueStore.getState();
  const name = groupName(group);
  const total = rows.reduce((n, r) => n + r.file.size, 0);
  const sent = rows.reduce((n, r) => n + (r.state === 'done' ? r.file.size : r.state === 'uploading' ? r.sent : 0), 0);
  const done = rows.filter((r) => r.state === 'done').length;
  const active = rows.some(isActive);
  const status = active ? `${done} of ${rows.length}` : rows.some((r) => r.state === 'cancelled') ? 'Cancelled' : `${done} uploaded`;
  return (
    <li className={styles.line} data-state={active ? 'uploading' : 'done'}>
      <span className={styles.text}>
        <span className={styles.name} title={name}>{name}/</span>
        <span className={styles.status}>{status}</span>
      </span>
      {active && <Bar value={pct(sent, total)} />}
      <button
        type="button"
        className={styles.x}
        onClick={() => (active ? cancelGroup(group) : dismissGroup(group))}
        aria-label={active ? `Cancel uploading ${name}` : `Clear ${name}`}
      >✕</button>
    </li>
  );
}

export default function UploadQueue() {
  const rows = useUploadQueueStore((s) => s.rows);
  const lines = useMemo(() => uploadLines(rows), [rows]);
  if (lines.length === 0) return null;
  return (
    <ul className={styles.queue} aria-label="Uploads" aria-live="polite">
      {lines.map((line) => (line.kind === 'file'
        ? <FileLine key={line.row.id} row={line.row} />
        : <GroupLine key={line.group} group={line.group} rows={line.rows} />))}
    </ul>
  );
}
