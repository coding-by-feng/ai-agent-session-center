/**
 * AgendaDetailsField — a task's details with formatting, pictures, video and files (Dec 19 2026). One component
 * for both places details are written: the add box's expanded composer (AddTaskForm) and the task editor.
 *
 * The text is Markdown (the format session notes use): the toolbar writes the marks, Preview renders them with
 * the notes renderer. Images and videos go into the text where the caret is; other files only join the
 * attachment list below. Every upload belongs to `taskId`, which the add box takes before the task exists
 * (server/agendaMedia.ts sweeps files whose task never appeared). Files stay on this computer: the cloud agenda
 * carries the text only.
 */
import { Suspense, lazy, useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import IconButton from '@/components/ui/IconButton';
import Button from '@/components/ui/Button';
import TextArea from '@/components/ui/TextArea';
import { showToast } from '@/components/ui/ToastContainer';
import { insertAtCaret, mediaMarkdown } from '@/lib/noteMedia';
import { applyMarkdown, formatBytes, withoutMedia, type MarkdownAction } from '@/lib/agendaMarkdown';
import { useAgendaMediaStore, type AgendaMediaItem } from '@/stores/agendaMediaStore';
import styles from '@/styles/modules/Agenda.module.css';

const NoteMarkdown = lazy(() => import('@/components/session/NoteMarkdown'));

export const AGENDA_DETAILS_MAX = 5000;
const NO_MEDIA: readonly AgendaMediaItem[] = [];

const TOOLS: ReadonlyArray<{ action: MarkdownAction; label: string; glyph: string }> = [
  { action: 'bold', label: 'Bold', glyph: 'B' },
  { action: 'italic', label: 'Italic', glyph: 'I' },
  { action: 'bullets', label: 'Bulleted list', glyph: '•' },
  { action: 'numbers', label: 'Numbered list', glyph: '1.' },
  { action: 'link', label: 'Link', glyph: '🔗' },
  { action: 'code', label: 'Code', glyph: '</>' },
];

const isPictureOrVideo = (f: File) => f.type.startsWith('image/') || f.type.startsWith('video/');

export default function AgendaDetailsField({
  taskId,
  value,
  onChange,
  label = 'Details',
  autoFocus = false,
  rows = 6,
}: {
  taskId: string;
  value: string;
  onChange: (text: string) => void;
  label?: string;
  autoFocus?: boolean;
  rows?: number;
}) {
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Each insert builds on the last one, while several uploads finish one after another.
  const textRef = useRef(value);
  useEffect(() => { textRef.current = value; }, [value]);
  const items = useAgendaMediaStore((s) => s.byTask.get(taskId) ?? NO_MEDIA);
  const upload = useAgendaMediaStore((s) => s.upload);
  const remove = useAgendaMediaStore((s) => s.remove);

  useEffect(() => { if (autoFocus) areaRef.current?.focus(); }, [autoFocus]);

  const setText = (text: string, caret?: { start: number; end: number }) => {
    textRef.current = text;
    onChange(text);
    if (caret) requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret.start, caret.end);
    });
  };

  async function attach(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    setMode('write');
    for (const file of files) {
      setUploading((u) => [...u, file.name]);
      const result = await upload(taskId, file);
      setUploading((u) => {
        const at = u.indexOf(file.name);
        return at < 0 ? u : [...u.slice(0, at), ...u.slice(at + 1)];
      });
      if (!result.ok) {
        showToast(result.error, 'error');
        continue;
      }
      if (isPictureOrVideo(file) && result.item.inline) {
        const caret = areaRef.current?.selectionStart ?? textRef.current.length;
        const next = insertAtCaret(textRef.current, caret, mediaMarkdown(file.name, result.item.url));
        setText(next.text, { start: next.caret, end: next.caret });
      }
    }
  }

  function tool(action: MarkdownAction): void {
    const el = areaRef.current;
    const start = el?.selectionStart ?? textRef.current.length;
    const end = el?.selectionEnd ?? start;
    setMode('write');
    const next = applyMarkdown(textRef.current, start, end, action);
    setText(next.text, { start: next.start, end: next.end });
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>): void {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return;
    e.preventDefault();
    void attach(files);
  }

  function onDrop(e: DragEvent<HTMLDivElement>): void {
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    e.preventDefault();
    void attach(files);
  }

  function picked(e: ChangeEvent<HTMLInputElement>): void {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void attach(files);
  }

  async function drop(item: AgendaMediaItem): Promise<void> {
    if (!(await remove(item.id))) {
      showToast(`${item.name} was not removed.`, 'error');
      return;
    }
    const next = withoutMedia(textRef.current, item.id);
    if (next !== textRef.current) setText(next);
  }

  const near = value.length > AGENDA_DETAILS_MAX - 500;
  const over = value.length > AGENDA_DETAILS_MAX;

  return (
    <div className={styles.details} role="group" aria-label={label}>
      <div className={styles.detailsBar}>
        <span className={styles.detailsLabel}>{label}</span>
        <div className={styles.detailsModes} role="group" aria-label="Show">
          <Button size="sm" variant="quiet" aria-pressed={mode === 'write'} onClick={() => setMode('write')}>Write</Button>
          <Button size="sm" variant="quiet" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Preview</Button>
        </div>
      </div>
      <div className={styles.detailsTools} role="toolbar" aria-label="Format">
        {TOOLS.map((t) => (
          <IconButton key={t.action} size="sm" label={t.label} onClick={() => tool(t.action)} onMouseDown={(e) => e.preventDefault()}>
            <span className={styles.detailsGlyph} data-tool={t.action} aria-hidden="true">{t.glyph}</span>
          </IconButton>
        ))}
        <span className={styles.detailsDivider} aria-hidden="true" />
        <Button size="sm" variant="quiet" onClick={() => mediaRef.current?.click()}>Image or video</Button>
        <Button size="sm" variant="quiet" onClick={() => fileRef.current?.click()}>File</Button>
        <input ref={mediaRef} type="file" accept="image/*,video/*" multiple hidden onChange={picked} data-testid="agenda-media-input" />
        <input ref={fileRef} type="file" multiple hidden onChange={picked} data-testid="agenda-file-input" />
      </div>
      <div
        className={`${styles.detailsBody}${dragging ? ` ${styles.detailsDragging}` : ''}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {mode === 'write' ? (
          <TextArea
            ref={areaRef}
            rows={rows}
            value={value}
            aria-label={label}
            aria-invalid={over || undefined}
            placeholder="Markdown works here. Paste or drop pictures, video or files."
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
          />
        ) : (
          <div className={styles.detailsPreview}>
            {value.trim()
              ? <Suspense fallback={<p className={styles.detailsHint}>Loading preview…</p>}><NoteMarkdown text={value} /></Suspense>
              : <p className={styles.detailsHint}>Nothing to preview yet.</p>}
          </div>
        )}
      </div>
      {near && (
        <p className={over ? styles.problem : styles.detailsHint} role={over ? 'alert' : undefined}>
          {`${value.length.toLocaleString()} / ${AGENDA_DETAILS_MAX.toLocaleString()} characters`}
        </p>
      )}
      {(items.length > 0 || uploading.length > 0) && (
        <ul className={styles.attachments} aria-label="Attachments">
          {items.map((item) => (
            <li key={item.id} className={styles.attachment}>
              <AttachmentThumb item={item} />
              <a className={styles.attachmentName} href={item.url} target="_blank" rel="noopener noreferrer" download={item.inline ? undefined : item.name} title={item.name}>
                {item.name}
              </a>
              <span className={styles.attachmentSize}>{formatBytes(item.bytes)}</span>
              <IconButton size="sm" tone="danger" label={`Remove ${item.name}`} onClick={() => void drop(item)}>
                <span aria-hidden="true">✕</span>
              </IconButton>
            </li>
          ))}
          {uploading.map((name, i) => (
            <li key={`up-${i}-${name}`} className={styles.attachment} aria-busy="true">
              <span className={styles.attachmentThumb} aria-hidden="true">…</span>
              <span className={styles.attachmentName}>{`Uploading ${name}…`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A picture's thumbnail, a ▶ for a video, a sheet for any other file. */
export function AttachmentThumb({ item }: { item: AgendaMediaItem }) {
  if (item.inline && item.mime.startsWith('image/')) {
    return <img className={styles.attachmentThumb} src={item.url} alt="" loading="lazy" />;
  }
  return <span className={styles.attachmentThumb} aria-hidden="true">{item.inline ? '▶' : '📄'}</span>;
}
