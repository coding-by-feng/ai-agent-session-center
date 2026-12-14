// useCallAddTarget.ts — makes a voice-call surface take a pasted screenshot or dropped files (Dec 8 2026, ＋ Add): the
// CALL tab (CallTranscript) and the corner call panel (DesktopCallPanel). Only while the call is live, and only on
// those surfaces: a page-wide paste listener would take screenshots meant for the terminal or the queue editor.
// A paste into a text field (✎ Fix misheard words) stays a text paste.
import { useCallback, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { pastedFileName } from '@/lib/voice/callAdd';

/** Names pasted files by the time, numbering them when one paste carries several. */
export function namePasted(files: readonly File[], at: Date): File[] {
  return files.map((f, i) => {
    const base = pastedFileName(f, at);
    if (base === f.name) return f;
    const name = files.length > 1 ? base.replace(/(\.[^.]+)$/, `-${i + 1}$1`) : base;
    return new File([f], name, { type: f.type, lastModified: f.lastModified });
  });
}

const carriesFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');
const inTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') !== null);

export function useCallAddTarget() {
  const live = useVoiceCallStore((s) => s.phase === 'live');
  const [dragging, setDragging] = useState(false);
  // dragenter/dragleave pairs, counted: Safari (and some Chromium paths) give dragleave no relatedTarget, so
  // "did it leave the surface or just move onto a child" can't be read off the event.
  const depth = useRef(0);

  const add = useCallback((files: readonly File[]) => {
    if (files.length > 0) void useVoiceCallStore.getState().addFiles(files);
  }, []);

  const onPaste = useCallback(
    (e: ClipboardEvent) => {
      if (!live || inTextField(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      add(namePasted(files, new Date()));
    },
    [live, add],
  );

  const onDragOver = useCallback(
    (e: DragEvent) => {
      if (!live || !carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    [live],
  );

  const onDragEnter = useCallback(
    (e: DragEvent) => {
      if (!live || !carriesFiles(e)) return;
      depth.current += 1;
      setDragging(true);
    },
    [live],
  );

  const onDragLeave = useCallback(() => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragging(false);
  }, []);

  const onDrop = useCallback(
    (e: DragEvent) => {
      depth.current = 0;
      setDragging(false);
      if (!live || !carriesFiles(e)) return;
      e.preventDefault();
      add(Array.from(e.dataTransfer.files));
    },
    [live, add],
  );

  return { live, dragging, add, handlers: { onPaste, onDragEnter, onDragOver, onDragLeave, onDrop } };
}
