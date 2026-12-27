// geminiSetup.ts — how a call's line to Gemini Live opens: the endpoint, the first message, and why it would not open
// (split from geminiLive.ts, Dec 27 2026).

import type { LiveFailure } from './liveApi.js';

/** The Live model calls use: BidiGenerateContent only (Google recommends gemini-live-1 for new work; one-line swap). */
export const GEMINI_LIVE_MODEL = 'gemini-4-live';

export const GEMINI_LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** What the device sends: raw 16-bit little-endian mono PCM at 16 kHz. Gemini answers 24 kHz PCM. */
export const INPUT_AUDIO_MIME = 'audio/pcm;rate=16000';

/** The voice hands every AASC request to the Voice central (or the called session) through this function. */
export const ASK_TOOL = 'ask_aasc';
/** Answered at once on the Mac with the latest status digest, so "what's running?" needs no central. */
export const STATUS_TOOL = 'aasc_status';

const ASK_DECLARATION = {
  name: ASK_TOOL,
  description:
    'Pass the user\'s request to AASC, which acts on their AI coding sessions and answers. Use it for anything about their sessions, agents, projects, queue, agenda, notes, files, or research. The answer arrives later as this function\'s result: say it to the user then.',
  parameters: {
    type: 'OBJECT',
    properties: { request: { type: 'STRING', description: 'What the user asked, in their own words.' } },
    required: ['request'],
  },
  behavior: 'NON_BLOCKING',
};

const STATUS_DECLARATION = {
  name: STATUS_TOOL,
  description: 'The current state of the user\'s AI coding sessions in AASC (which are working, waiting, or need them). Instant; use it to answer a quick status question yourself.',
};

/** The first message on every socket: the model, the voice, the instructions, both tools and both transcripts. */
export function setupMessage(input: { instructions: string; voice: string; handle: string | null }): Record<string, unknown> {
  return {
    setup: {
      model: `models/${GEMINI_LIVE_MODEL}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice } } },
      },
      systemInstruction: { parts: [{ text: input.instructions }] },
      tools: [{ functionDeclarations: [ASK_DECLARATION, STATUS_DECLARATION] }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      sessionResumption: input.handle ? { handle: input.handle } : {},
      contextWindowCompression: { slidingWindow: {} },
    },
  };
}

/** Why a socket that never reached `setupComplete` closed, from its close code and reason. */
export function setupFailure(code: number, reason: string): LiveFailure {
  const r = reason.toLowerCase();
  if (/api key|api_key|unauthenticated|permission_denied.*key/.test(r)) return 'key';
  if (code === 1008) return /quota|exhausted|rate/.test(r) ? 'rate' : 'access';
  if (code === 1007) return 'bad_request';
  if (code === 1011 && /quota|exhausted|429|rate/.test(r)) return 'rate';
  if (code === 1006) return 'network';
  return 'upstream';
}

/** A `ws` error before the socket opened: "Unexpected server response: 403" or a network failure. */
export function errorFailure(err: Error): LiveFailure {
  const status = /Unexpected server response: (\d{3})/.exec(err.message)?.[1];
  if (status === '400') return 'key'; // Google answers a bad key on the upgrade with 400
  if (status === '401') return 'key';
  if (status === '403') return 'access';
  if (status === '429') return 'rate';
  if (status) return 'upstream';
  return 'network';
}
