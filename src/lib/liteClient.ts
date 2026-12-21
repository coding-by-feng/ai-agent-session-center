import { IS_LITE } from './edition';

// Only the remote-only Client injects this marker, before the renderer loads.
// This selects UI, never permissions. A Lite server also serves phones and browsers.
export const IS_LITE_CLIENT = IS_LITE && typeof document !== 'undefined'
  && !!document.querySelector('meta[name="aasc-remote-client"]');
