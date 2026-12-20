/**
 * VoiceCallSetting — Settings → ADVANCED "Voice calls" (Nov 15 2026, server/voice/).
 *
 * The phone app's Sessions → the call button (and the desktop 📞) talks to Google's Gemini Live voice through this Mac
 * (Dec 20 2026; OpenAI's GPT-Live before); the Voice central (a global central session) does the work. Two keys, both
 * kept on this Mac (voice.json, owner-only) and never shown again: Gemini for calls, OpenAI for dictation. The section
 * says only whether each is set and its last four characters. This Mac only: any other device gets 404 and sees
 * nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import CallMemoryReview from '@/components/voice/CallMemoryReview';
import { useMcpStore } from '@/stores/mcpStore';
import { globalCentrals } from '@/lib/centralChoice';
import styles from '@/styles/modules/Settings.module.css';

interface VoiceSettingsView {
  /** The Gemini key (calls). */
  configured: boolean;
  keyHint: string | null;
  /** The OpenAI key (dictation). */
  dictationConfigured?: boolean;
  dictationKeyHint?: string | null;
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

/** Gemini Live voices (ai.google.dev/gemini-api/docs/speech-generation#voices); Kore is AASC's default. */
const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr'];

type KeyName = 'geminiApiKey' | 'apiKey';

type SavePatch = {
  apiKey?: string | null; geminiApiKey?: string | null; voice?: string; brainCentralId?: string | null;
  language?: SpeechLanguage; vocabularyFromPrompts?: boolean;
};

/** One saved key: whether it is set (its last four), a field to paste a new one, Save and Remove. */
function KeyField(props: {
  id: string; label: string; placeholder: string; set: boolean; hint: string | null | undefined; busy: boolean;
  onSave: (key: string) => void; onRemove: () => void;
}) {
  const [draft, setDraft] = useState('');
  const key = draft.trim();
  return (
    <div className={styles.voiceField}>
      <label className={styles.voiceLabel} htmlFor={props.id}>
        {props.label} · {props.set ? `set (${props.hint ?? 'saved'})` : 'no key set'}
      </label>
      <div className={styles.apiKeyRow}>
        <input
          id={props.id}
          type="password"
          autoComplete="off"
          className={styles.apiKeyInput}
          placeholder={props.set ? 'Paste a new key to replace it' : props.placeholder}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          type="button"
          className={styles.fontBtn}
          disabled={props.busy || key.length < 20}
          onClick={() => { props.onSave(key); setDraft(''); }}
        >
          Save key
        </button>
        {props.set && (
          <button type="button" className={styles.fontBtn} disabled={props.busy} onClick={props.onRemove}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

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

  const save = useCallback(async (patch: SavePatch, done: string) => {
    setBusy(true);
    try {
      const res = await fetch(SETTINGS, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data: VoiceSettingsView };
      setSettings(body.data);
      showToast(done, 'success');
      refreshStatus();
    } catch {
      const keyChange = patch.apiKey !== undefined || patch.geminiApiKey !== undefined;
      showToast(keyChange ? 'Couldn’t save the key. Check it and try again.' : 'Couldn’t save that. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }, [refreshStatus]);

  if (hidden || !settings) return null;
  const saveKey = (name: KeyName) => (key: string) => void save({ [name]: key }, 'Key saved on this Mac');
  const removeKey = (name: KeyName) => () => void save({ [name]: null }, 'Key removed');
  const line = brainLine(status);
  const globals = globalCentrals(centrals);
  const chosen = settings.brainCentralId ?? '';
  const askWhich = globals.length > 1 || chosen !== '';

  return (
    <div className={styles.section}>
      <h4>Voice calls</h4>
      <p className={styles.settingsHint}>
        Call AASC from the phone app (Sessions → the call button). Google’s Gemini Live voice listens and talks through this
        Mac; your Voice central does the work. Google bills the calls to the Gemini key.
      </p>
      <KeyField
        id="voice-gemini-key" label="Gemini API key (calls)" placeholder="AIza…" set={settings.configured} hint={settings.keyHint}
        busy={busy} onSave={saveKey('geminiApiKey')} onRemove={removeKey('geminiApiKey')}
      />
      <KeyField
        id="voice-api-key" label="OpenAI API key (dictation)" placeholder="sk-…" set={settings.dictationConfigured === true}
        hint={settings.dictationKeyHint} busy={busy} onSave={saveKey('apiKey')} onRemove={removeKey('apiKey')}
      />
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
        the words go to Google (calls) and OpenAI (dictation), never your prompts.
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
