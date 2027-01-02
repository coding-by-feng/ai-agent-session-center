/**
 * useUploads — files from the phone into a project folder (Dec 24 2026), one after another. A name that is taken keeps
 * both. Asked for once at the start; when Full control ends on the way, the files that are left say so.
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { uploadFileToServer } from '@/lib/fileUpload';
import { inFolder } from '@/lib/phoneFileOps';
import { requireFullControl } from '@/stores/fullControlStore';

export interface UploadProgress {
  name: string;
  /** 1-based, of `count`. */
  index: number;
  count: number;
  percent: number;
}

export function useUploads(projectPath: string, onDone: () => void) {
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const upload = useCallback(async (folder: string, files: File[]) => {
    if (abort.current) { showToast('Wait for the other upload to finish.', 'warning'); return; }
    const controller = new AbortController();
    abort.current = controller;
    let sent = 0;
    try {
      if (!(await requireFullControl('Upload files'))) return;
      for (const [i, file] of files.entries()) {
        const at = (percent: number) => setProgress({ name: file.name, index: i + 1, count: files.length, percent });
        at(0);
        await uploadFileToServer(projectPath, inFolder(folder, file.name), file, {
          exists: 'rename',
          signal: controller.signal,
          onProgress: (done, total) => at(total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0),
        });
        sent += 1;
      }
      showToast(sent === 1 ? `Uploaded ${files[0].name}` : `Uploaded ${sent} files`, 'success');
    } catch (err) {
      const why = plainError(err instanceof Error ? err.message : String(err));
      if (!controller.signal.aborted) showToast(`Uploaded ${sent} of ${files.length}. ${why}`, 'error');
    } finally {
      abort.current = null;
      setProgress(null);
      if (sent > 0) onDone();
    }
  }, [projectPath, onDone]);

  const cancel = useCallback(() => abort.current?.abort(), []);
  return { progress, upload, cancel };
}
