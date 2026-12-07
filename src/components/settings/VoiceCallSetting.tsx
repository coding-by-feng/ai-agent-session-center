/**
 * VoiceCallSetting — Settings → ADVANCED "Voice calls" (Nov 15 2026, server/voice/).
 *
 * The phone app's Sessions → the call button talks to OpenAI's GPT-Live voice; the Voice central (a global central session)
 * does the work. The OpenAI key is kept on this Mac (voice.json, owner-only) and never shown again: the section
 * says only whether one is set and its last four characters. This Mac only: any other device gets 404 and sees
 * nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import CallMemoryReview from '@/components/voice/CallMemoryReview';
import { useMcpStore } from '@/stores/mcpStore';
import { globalCentrals } from '@/lib/centralChoice';
import styles from '@/styles/modules/Settings.module.css';

interface VoiceSettingsView {
  configured: boolean;
  keyHint: string | null;
  voice: string;
  brainCentralId?: string | null;
  /** Dec 8 2026: how the person speaks, and whether their typed words help speech-to-text. */
  language?: SpeechLanguage;
  vocabularyFromPrompts?: boolean;
}

type SpeechLanguage = 'auto' | 'en' | 'zh';

const LANGUAGE_WORDS: Record<SpeechLanguage, string> = { auto: 'Detect it', en: 'English', zh: 'Chinese (with English terms)' };

type BrainState = 'ready' | 'no_central' | 'no_choice' | 'not_running' | 'centrals_off';

interface VoiceStatus {
  brain: { state: BrainState; title: string | null; shared: boolean };
}

const SETTINGS = '/api/voice/settings';
const STATUS = '/api/voice/status';

/** GPT-Live's English voices (developers.openai.com/api/docs/guides/live-conversations); marin is its default. */
const VOICES = ['marin', 'quartz', 'ripple', 'vesper', 'willow', 'stone', 'gleam', 'meridian', 'beacon', 'delta', 'cinder'];

const BRAIN_WORDS: Record<BrainState, string> = {
  ready: '',
  no_central: 'Start a global central session: it answers the calls.',
  no_choice: 'Choose a Voice central above: several global centrals are running.',
  not_running: 'The Voice central isn’t running: reconnect it, or choose another.',
  centrals_off: 'Turn on central sessions above and restart AASC: a central answers the calls.',
};

function brainLine(status: VoiceStatus | null): string | null {
  if (!status) return null;
  const { brain } = status;
  if (brain.state !== 'ready') return BRAIN_WORDS[brain.state];
  const name = brain.title ? `“${brain.title}”` : 'The central session';
  return brain.shared
    ? `${name} answers calls.`
    : `${name} answers calls from this Mac. Share it (📡) to call from your phone.`;
}

async function readJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const body = (await res.json()) as { data?: T };
  return body.data ?? null;
}

export default function VoiceCallSetting() {
  const [settings, setSettings] = useState<VoiceSettingsView | null>(null);
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const centrals = useMcpStore((s) => s.centrals);

  const refreshStatus = useCallback(() => {
    readJson<VoiceStatus>(STATUS).then(setStatus).catch(() => setStatus(null));
  }, []);

  // Which of them run decides the status line: read it again when one starts or ends.
  const running = [...centrals.keys()].sort().join(' ');
  const shown = settings !== null;
  useEffect(() => {
    if (shown) refreshStatus();
  }, [running, shown, refreshStatus]);

  useEffect(() => {
    let cancelled = false;
    readJson<VoiceSettingsView>(SETTINGS)
      .then((data) => {
        if (cancelled) return;
        if (!data) { setHidden(true); return; }
        setSettings(data);
      })
      .catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, []);

  const save = useCallback(async (
    patch: { apiKey?: string | null; voice?: string; brainCentralId?: string | null; language?: SpeechLanguage; vocabularyFromPrompts?: boolean },
    done: string,
  ) => {
    setBusy(true);
    try {
      const res = await fetch(SETTINGS, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data: VoiceSettingsView };
      setSettings(body.data);
      if (patch.apiKey !== undefined) setKeyDraft('');
      showToast(done, 'success');
      refreshStatus();
    } catch {
      showToast(patch.apiKey !== undefined ? 'Couldn’t save the key. Check it and try again.' : 'Couldn’t save that. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }, [refreshStatus]);

  if (hidden || !settings) return null;
  const draft = keyDraft.trim();
  const line = brainLine(status);
  const globals = globalCentrals(centrals);
  const chosen = settings.brainCentralId ?? '';
  const askWhich = globals.length > 1 || chosen !== '';

  return (
    <div className={styles.section}>
      <h4>Voice calls</h4>
      <p className={styles.settingsHint}>
        Call AASC from the phone app (Sessions → the call button). OpenAI’s GPT-Live voice listens and talks; your Voice central
        does the work. OpenAI bills about $0.05 a minute to this key.
      </p>
      <div className={styles.voiceField}>
        <label className={styles.voiceLabel} htmlFor="voice-api-key">
          OpenAI API key · {settings.configured ? `set (${settings.keyHint ?? 'saved'})` : 'no key set'}
        </label>
        <div className={styles.apiKeyRow}>
          <input
            id="voice-api-key"
            type="password"
            autoComplete="off"
            className={styles.apiKeyInput}
            placeholder={settings.configured ? 'Paste a new key to replace it' : 'sk-…'}
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
          />
          <button
            type="button"
            className={styles.fontBtn}
            disabled={busy || draft.length < 20}
            onClick={() => void save({ apiKey: draft }, 'Key saved on this Mac')}
          >
            Save key
          </button>
          {settings.configured && (
            <button type="button" className={styles.fontBtn} disabled={busy} onClick={() => void save({ apiKey: null }, 'Key removed')}>
              Remove
            </button>
          )}
        </div>
      </div>
      <div className={styles.voiceField}>
        <label className={styles.voiceLabel} htmlFor="voice-name">Voice</label>
        <select
          id="voice-name"
          className={`${styles.apiKeyInput} ${styles.voiceSelect}`}
          value={settings.voice}
          disabled={busy}
          onChange={(e) => void save({ voice: e.target.value }, 'Voice saved')}
        >
          {(VOICES.includes(settings.voice) ? VOICES : [settings.voice, ...VOICES]).map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      </div>
      <div className={styles.voiceField}>
        <label className={styles.voiceLabel} htmlFor="voice-language">Language you speak</label>
        <select
          id="voice-language"
          className={`${styles.apiKeyInput} ${styles.voiceSelect}`}
          value={settings.language ?? 'auto'}
          disabled={busy}
          onChange={(e) => void save({ language: e.target.value as SpeechLanguage }, 'Language saved')}
        >
          {(Object.keys(LANGUAGE_WORDS) as SpeechLanguage[]).map((l) => (
            <option key={l} value={l}>{LANGUAGE_WORDS[l]}</option>
          ))}
        </select>
      </div>
      <label className={styles.toggleLabel}>
        <input
          type="checkbox"
          checked={settings.vocabularyFromPrompts !== false}
          disabled={busy}
          onChange={(e) => void save({ vocabularyFromPrompts: e.target.checked }, e.target.checked ? 'Using your typed words' : 'Not using your typed words')}
        />
        <span className={styles.toggleSwitch} />
        <span>Hear my project words: learn them from the prompts I type</span>
      </label>
      <p className={styles.settingsHint}>
        Calls and dictation expect your session and project names, kept corrections and the words you often type. Only
        the words go to OpenAI, never your prompts.
      </p>
      {askWhich && (
        <div className={styles.voiceField}>
          <label className={styles.voiceLabel} htmlFor="voice-central">Voice central</label>
          <select
            id="voice-central"
            className={`${styles.apiKeyInput} ${styles.voiceSelect}`}
            value={chosen}
            disabled={busy}
            onChange={(e) => void save({ brainCentralId: e.target.value || null }, 'Voice central saved')}
          >
            <option value="">{globals.length > 1 ? 'None chosen' : 'The only global central'}</option>
            {globals.map((c) => (
              <option key={c.centralId} value={c.centralId}>{`★ ${c.name ?? 'Global'}`}</option>
            ))}
            {chosen !== '' && !globals.some((c) => c.centralId === chosen) && <option value={chosen}>The chosen one (not running)</option>}
          </select>
        </div>
      )}
      {line && <p className={styles.settingsHint} role="status">{line}</p>}
      <h4>Call memory</h4>
      <p className={styles.settingsHint}>
        After a call, AASC suggests what to remember: preferences, misheard words, habits. It uses only what you keep, on this Mac.
      </p>
      <CallMemoryReview />
    </div>
  );
}
