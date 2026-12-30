/**
 * cloudNoticeText — the one sentence RESOURCES says about AASC Cloud when it can't be used, and the one
 * thing to do about it. Sync shows it as its empty page and Projects as a line over the list
 * (CloudNotice), so the two never disagree (Dec 30 2026: signed in but offline, Sync said "Connect").
 */
import type { CloudSession } from './cloudSession';

export interface CloudNoticeText {
  /** What is wrong. */
  title: string;
  /** What still works, or what to do. */
  hint: string;
  /** `connect` opens the account; `retry` asks the cloud again. */
  action: 'connect' | 'retry';
  label: string;
  tone: 'plain' | 'warning';
}

/** Null while the cloud works, or before the first answer. */
export function cloudNotice({
  status,
  loaded,
  changed,
  error,
}: Pick<CloudSession, 'status' | 'loaded' | 'changed' | 'error'>): CloudNoticeText | null {
  if (!loaded) return null;
  if (error)
    return { title: 'The cloud connection couldn’t be read.', hint: error, action: 'retry', label: 'Try again', tone: 'warning' };
  if (status.state === 'revoked')
    return {
      title: 'This computer was signed out of AASC Cloud.',
      hint: 'Everything on this computer is still here.',
      action: 'connect',
      label: 'Reconnect',
      tone: 'warning',
    };
  if (changed)
    return {
      title: 'The cloud account changed.',
      hint: 'Check again before you go on. Your drafts are kept.',
      action: 'retry',
      label: 'Check again',
      tone: 'warning',
    };
  if (status.state === 'offline')
    return {
      title: 'AASC Cloud isn’t answering.',
      hint: 'You’re still signed in, and everything on this computer works.',
      action: 'retry',
      label: 'Try again',
      tone: 'warning',
    };
  if (status.state === 'disconnected')
    return {
      title: 'This computer isn’t connected to AASC Cloud.',
      hint: 'Connect to save projects and clone, pull or push them here.',
      action: 'connect',
      label: 'Connect',
      tone: 'plain',
    };
  return null;
}
