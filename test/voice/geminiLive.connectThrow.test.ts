// Review Dec 24 2026: a connect() that throws during a resume must settle the resume, not retry forever.
import { it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { openGeminiCall } from '../../server/voice/geminiLive.js';

class S extends EventEmitter {
  readyState = 0;
  sent: unknown[] = [];
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
}

it('a resume whose connect throws keeps trying for a while (Dec 27 2026: a moment offline), then rejects and ends the call', async () => {
  vi.useFakeTimers();
  try {
    const socks: S[] = [];
    let fail = false;
    let attempts = 0;
    const call = openGeminiCall({
      apiKey: 'k', instructions: 'i', voice: 'Kore', reconnectDelaysMs: [10, 10],
      connect: () => {
        if (fail) { attempts += 1; throw new Error('boom'); }
        const s = new S(); socks.push(s); return s as never;
      },
    });
    const closed = vi.fn();
    call.onClose(closed);
    const s = socks[0];
    s.readyState = 1; s.emit('open'); s.emit('message', JSON.stringify({ setupComplete: {} }));
    s.emit('message', JSON.stringify({ sessionResumptionUpdate: { resumable: true, newHandle: 'h1' } }));
    // goAway → reconnect with the handle, so the line has a handle when it is suspended
    s.emit('message', JSON.stringify({ goAway: {} }));
    await vi.advanceTimersByTimeAsync(20);
    const s2 = socks[1];
    s2.readyState = 1; s2.emit('open'); s2.emit('message', JSON.stringify({ setupComplete: {} }));
    call.suspend!();
    fail = true;
    let settled = 'pending';
    call.resume!(() => '').then((h) => { settled = h; }, () => { settled = 'rejected'; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe('rejected');
    expect(attempts).toBeGreaterThan(2);
    const tried = attempts;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toBe(tried); // over: nothing keeps opening lines
    expect(closed).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
