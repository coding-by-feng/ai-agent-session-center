/**
 * useComposerVideos — the videos a phone message carries (Oct 27 2026).
 *
 * Each picked or recorded video uploads to the Mac at once (lib/chat/videoAttach),
 * so Send waits only for what is still going up. Its chip shows the clip's first
 * frame from a local object URL, which is let go when the chip goes. A failed
 * upload drops its chip and says why. A message carries their saved `paths` in its
 * text; `clear(keys)` takes them off the strip once the Mac has it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { uploadVideo } from '@/lib/chat/videoAttach';

export interface ComposerVideo {
  key: string;
  name: string;
  /** The clip itself, for its chip's first frame; null where the browser can't make one. */
  previewUrl: string | null;
  /** Seconds, once the chip has read it. */
  duration: number | null;
  status: 'uploading' | 'ready';
  /** Where the Mac saved it, once uploaded. */
  path: string | null;
}

let nextKey = 0;

function previewOf(file: File): string | null {
  try {
    return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
  } catch {
    return null;
  }
}

function release(url: string | null): void {
  if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

export function useComposerVideos() {
  const [videos, setVideos] = useState<ComposerVideo[]>([]);
  // The latest list for the unmount clean-up, which must not re-run on every change.
  const latest = useRef(videos);
  useEffect(() => { latest.current = videos; }, [videos]);
  useEffect(() => () => { for (const v of latest.current) release(v.previewUrl); }, []);

  const add = useCallback((files: readonly File[]) => {
    for (const file of files) {
      const key = `video-${++nextKey}`;
      const video: ComposerVideo = { key, name: file.name || 'video', previewUrl: previewOf(file), duration: null, status: 'uploading', path: null };
      setVideos((prev) => [...prev, video]);
      void uploadVideo(file).then((result) => {
        if (result.ok) {
          setVideos((prev) => prev.map((v) => (v.key === key ? { ...v, status: 'ready', path: result.path } : v)));
          return;
        }
        release(video.previewUrl);
        setVideos((prev) => prev.filter((v) => v.key !== key));
        showToast(result.message, 'warning');
      });
    }
  }, []);

  const remove = useCallback((key: string) => {
    setVideos((prev) => {
      const gone = prev.find((v) => v.key === key);
      if (gone) release(gone.previewUrl);
      return prev.filter((v) => v.key !== key);
    });
  }, []);

  const setDuration = useCallback((key: string, duration: number) => {
    setVideos((prev) => prev.map((v) => (v.key === key && v.duration === null ? { ...v, duration } : v)));
  }, []);

  /** Take these off the strip: the message that carries them is on the Mac. */
  const clear = useCallback((keys: readonly string[]) => {
    for (const v of latest.current) if (keys.includes(v.key)) release(v.previewUrl);
    latest.current = latest.current.filter((v) => !keys.includes(v.key));
    setVideos((prev) => prev.filter((v) => !keys.includes(v.key)));
  }, []);

  return {
    videos,
    uploading: videos.some((v) => v.status === 'uploading'),
    add,
    remove,
    setDuration,
    /** Where the Mac saved them, in order. */
    paths: videos.flatMap((v) => (v.path ? [v.path] : [])),
    clear,
  };
}
