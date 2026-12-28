/**
 * useMacSoundOff — while a call is being heard here (`active`), is this Mac's sound muted or at zero? Asked of the
 * desktop app every few seconds (electron/ipc/soundHandlers.ts), so the call panel can say why the voice is silent and
 * stop saying it once the person turns the sound on. Always false in a browser, on Windows and on Linux.
 */
import { useCallback, useEffect, useState } from 'react';

export const SOUND_CHECK_MS = 3_000;

export function useMacSoundOff(active: boolean): { off: boolean; turnOn: () => void } {
  const [off, setOff] = useState(false);

  useEffect(() => {
    const sound = window.electronAPI?.sound;
    if (!active || !sound) return undefined;
    let stopped = false;
    const check = () => {
      sound.isOff().then((v) => { if (!stopped) setOff(v === true); }, () => undefined);
    };
    check();
    const timer = setInterval(check, SOUND_CHECK_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [active]);

  const turnOn = useCallback(() => {
    window.electronAPI?.sound?.turnOn().then((v) => setOff(v === true), () => undefined);
  }, []);
  return { off: active && off, turnOn };
}
