// callControl.ts — pause / resume one call and the list of live calls: the phone app's own module (Dec 24 2026), used
// by the desktop's calls as voiceCall.ts and voiceAudio.ts are.
export {
  parseActiveCalls, requestActiveCalls, requestPause, type CallWaiting, type PauseResult, type VoiceCallSummary,
} from '../../../mobile/shell/src/callControl';
