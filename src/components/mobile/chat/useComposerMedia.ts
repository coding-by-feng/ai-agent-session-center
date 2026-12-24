/**
 * useComposerMedia — the photos, videos and files a chat message carries: picked, taken, pasted, dropped, or handed over
 * with a draft. Photos ride the message; videos upload as they are picked, and their paths go into its text.
 */
import { useCallback, useEffect, useState, type ChangeEvent, type RefObject } from 'react';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import type { QueueImageAttachment } from '@/stores/queueStore';
import { readQueueImages } from '@/lib/queueImageAttach';
import { splitMediaFiles } from '@/lib/chat/videoAttach';
import { insertFilePaths, sortComposerFiles } from '@/lib/chat/composerFiles';
import { uploadTerminalFiles } from '@/lib/terminalFiles';
import { MAX_PROMPT_IMAGES } from '@/lib/promptApi';
import { showToast } from '@/components/ui/ToastContainer';
import { useComposerVideos } from './useComposerVideos';

export function useComposerMedia(sessionId: string, inputRef: RefObject<HTMLTextAreaElement | null>, desktop: boolean) {
  const setDraft = useComposerDraftStore((s) => s.setDraft);
  const [images, setImages] = useState<QueueImageAttachment[]>([]);
  // Images handed over with a draft (Dec 3 2026: the desktop Formatted view's take from Claude's input
  // box). Taken off the store at once, so a second run of this effect can't add them twice.
  useEffect(() => {
    const take = (req: { sessionId: string; images: QueueImageAttachment[] } | null) => {
      if (!req || req.sessionId !== sessionId) return;
      useComposerDraftStore.getState().clearImagesRequest();
      queueMicrotask(() => setImages((now) => [...now, ...req.images].slice(0, MAX_PROMPT_IMAGES)));
    };
    take(useComposerDraftStore.getState().imagesRequest);
    return useComposerDraftStore.subscribe((st) => take(st.imagesRequest));
  }, [sessionId]);
  /** Photos picked but still being read: Send waits for them, or the message would go without them. */
  const [reading, setReading] = useState(0);
  const videos = useComposerVideos();
  const attached = images.length + videos.videos.length;

  const addMedia = useCallback((files: File[]) => {
    if (files.length === 0) return;
    // Photos and videos share the 10 a message; videos upload now, photos ride the message.
    const { images: photoFiles, videos: videoFiles } = splitMediaFiles(files);
    const videoRoom = Math.max(0, MAX_PROMPT_IMAGES - attached);
    const takenVideos = videoFiles.slice(0, videoRoom);
    if (takenVideos.length > 0) videos.add(takenVideos);
    const held = attached + takenVideos.length;
    if (videoFiles.length > takenVideos.length || (photoFiles.length > 0 && held >= MAX_PROMPT_IMAGES)) {
      showToast(`Up to ${MAX_PROMPT_IMAGES} photos and videos a message.`, 'warning');
    }
    if (photoFiles.length === 0 || held >= MAX_PROMPT_IMAGES) return;
    // The photos already held count toward the size cap too (~6 MB together: a queued message syncs in the queue).
    const heldChars = images.reduce((n, i) => n + i.dataUrl.length, 0);
    const photoRoom = MAX_PROMPT_IMAGES - held;
    setReading((n) => n + 1);
    void readQueueImages(photoFiles, images.length, undefined, heldChars).then(({ images: read, message }) => {
      if (read.length > 0) setImages((prev) => [...prev, ...read.slice(0, photoRoom)]);
      if (read.length > photoRoom) showToast(`Up to ${MAX_PROMPT_IMAGES} photos and videos a message.`, 'warning');
      else if (message) showToast(message, 'warning');
    }).finally(() => setReading((n) => n - 1));
  }, [images, attached, videos]);

  const onPhotos = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    addMedia(files);
  }, [addMedia]);

  // Files pasted (⌘V) or dropped on the box (Dec 4 2026): photos and videos attach as if picked; on the
  // desktop any other file uploads to this Mac and its path goes into the message, at the caret as in the terminal
  // (Dec 10 2026); at the end when the box had no focus or the message changed during the upload.
  const addFiles = useCallback((files: File[]) => {
    const { media: mediaFiles, other } = sortComposerFiles(files);
    addMedia(mediaFiles);
    if (other.length === 0) return;
    if (!desktop) {
      showToast('Only photos and videos can be attached here.', 'warning');
      return;
    }
    const el = inputRef.current;
    const focused = !!el && document.activeElement === el;
    const at = focused ? { start: el.selectionStart, end: el.selectionEnd } : null;
    const draftAtDrop = useComposerDraftStore.getState().drafts[sessionId] ?? '';
    void uploadTerminalFiles(other).then(({ paths, errors }) => {
      if (paths.length > 0) {
        const now = useComposerDraftStore.getState().drafts[sessionId] ?? '';
        const next = insertFilePaths(now, paths, now === draftAtDrop ? at : null);
        setDraft(sessionId, next.text);
        if (inputRef.current && document.activeElement === inputRef.current) {
          requestAnimationFrame(() => inputRef.current?.setSelectionRange(next.caret, next.caret));
        }
      }
      if (errors.length > 0) showToast(errors.join(' · '), 'warning');
    });
  }, [addMedia, desktop, inputRef, sessionId, setDraft]);

  const removeImage = useCallback((index: number) => setImages((prev) => prev.filter((_, i) => i !== index)), []);
  const { clear: clearVideos } = videos;
  /** The Mac has the message: its photos and videos leave the box. What was added since stays. */
  const clear = useCallback((sent: { images: readonly QueueImageAttachment[]; videoKeys: readonly string[] }) => {
    setImages((prev) => prev.filter((image) => !sent.images.includes(image)));
    clearVideos(sent.videoKeys);
  }, [clearVideos]);

  return { images, reading: reading > 0, videos, attached, onPhotos, addFiles, removeImage, clear };
}

export type ComposerMedia = ReturnType<typeof useComposerMedia>;
