/** ComposerPlusSheet — ＋: photos, camera, video, a saved prompt, a command, a file, the model. */
import { useRef } from 'react';
import { ListRow, ListSection, Sheet } from '../kit';
import { MAX_PROMPT_IMAGES } from '@/lib/promptApi';
import { CameraIcon, CommandsIcon, FileIcon, ModelIcon, PhotoIcon, QuickReplyIcon, SnippetIcon, VideoIcon } from './chatIcons';
import { shortReply } from './QuickReplyButton';
import type { ComposerMedia } from './useComposerMedia';

const DETENTS = ['fit'] as const;

export interface ComposerPlusSheetProps {
  open: boolean;
  onClose: () => void;
  media: ComposerMedia;
  onSaved: () => void;
  /** Absent for a session with no commands, or no project. */
  onCommand?: () => void;
  onFile?: () => void;
  /** Its sheet, and why it can't be changed now. */
  model?: { label: string | null; blocked?: string; onOpen: () => void };
  /** The quick reply, where the box has no room for its button. */
  quick?: { reply: string; blocked: string | null; onSend: () => void };
}

export default function ComposerPlusSheet({ open, onClose, media, onSaved, onCommand, onFile, model, quick }: ComposerPlusSheetProps) {
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const { attached, onPhotos } = media;
  const full = attached >= MAX_PROMPT_IMAGES ? `${MAX_PROMPT_IMAGES} already attached` : undefined;
  return (
    <>
      <input ref={photoInput} type="file" accept="image/*,video/*" multiple hidden onChange={onPhotos} data-testid="composer-photo-input" />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={onPhotos} data-testid="composer-camera-input" />
      {/* Its own input: Android's capture turns any video/* in a list into a video-only camera. */}
      <input ref={videoInput} type="file" accept="video/*" capture="environment" hidden onChange={onPhotos} data-testid="composer-video-input" />
      <Sheet open={open} onClose={onClose} title="Add to your message" detents={DETENTS} testId="plus-sheet">
        <ListSection label="Add to your message">
          <ListRow leading={<PhotoIcon />} title="Photos & videos" subtitle={`Up to ${MAX_PROMPT_IMAGES} a message`} onClick={() => { onClose(); photoInput.current?.click(); }} disabledReason={full} />
          <ListRow leading={<CameraIcon />} title="Camera" onClick={() => { onClose(); cameraInput.current?.click(); }} disabledReason={full} />
          <ListRow leading={<VideoIcon />} title="Record video" subtitle="Up to 100 MB" onClick={() => { onClose(); videoInput.current?.click(); }} disabledReason={full} />
          <ListRow leading={<SnippetIcon />} title="Saved prompt" onClick={onSaved} chevron />
          {onCommand && <ListRow leading={<CommandsIcon />} title="Command or skill" onClick={onCommand} chevron />}
          {onFile && <ListRow leading={<FileIcon />} title="File from the project" onClick={onFile} chevron />}
          {model && <ListRow leading={<ModelIcon />} title="Model and effort" value={model.label ?? undefined} onClick={model.onOpen} disabledReason={model.blocked} chevron />}
          {quick && (
            <ListRow
              leading={<QuickReplyIcon />}
              title={`Send “${shortReply(quick.reply)}”`}
              onClick={() => { onClose(); quick.onSend(); }}
              disabledReason={quick.blocked ?? undefined}
            />
          )}
        </ListSection>
      </Sheet>
    </>
  );
}
