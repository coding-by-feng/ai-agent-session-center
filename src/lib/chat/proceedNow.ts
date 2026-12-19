/** One-tap Proceed from the phone (plan D2, Dec 19 2026): sendProceed, loaded on the tap so it stays out of the list's chunk. */
export function proceedNow(sessionId: string): Promise<boolean> {
  return import('./sendProceed').then(({ sendProceed }) => sendProceed(sessionId));
}
