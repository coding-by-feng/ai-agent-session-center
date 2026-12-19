// test/sharedDailyReview.test.ts — plan D14 (Dec 19 2026): PROMPTS → Days for remote devices. The real router
// (GET /api/shared-daily-review behind the phone profile) lists only sessions the device may see and never the
// day's kept summary, which was written from every session. No model runs; the database is a fake.
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDailyReviewService, type DailyReviewDeps } from '../server/dailyReview.js';
import { createPhoneProfile, phoneRuleFor } from '../server/mobile/phoneProfile.js';
import type { DailyPromptRow } from '../src/lib/dailyReview.js';

const DAY = '2026-11-20';
const at = (m: number) => new Date(2026, 10, 20, 9, m).getTime();
const row = (id: number, session: string, title: string): DailyPromptRow => ({
  id, session_id: session, text: `prompt ${id} of ${title}`, timestamp: at(id), project_name: 'agent-manager', project_path: '/w/am', session_title: title,
});
const rows = [row(1, 'shared', 'Shared work'), row(2, 'hidden', 'Private plan'), row(3, 'shared', 'Shared work')];

let server: Server | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
});

function deps(over: Partial<DailyReviewDeps> = {}): DailyReviewDeps {
  return {
    readPrompts: () => rows,
    roomOf: () => () => null,
    getSummary: () => ({ day: DAY, summary: 'Worked on the Private plan and Shared work', model: 'haiku', promptCount: 3, sessionCount: 2, fingerprint: 'x', generatedAt: 1 }),
    saveSummary: vi.fn(),
    runModel: vi.fn(async () => 'never'),
    isShared: (id) => id === 'shared',
    ...over,
  };
}

async function serve(d: DailyReviewDeps): Promise<string> {
  const app = express();
  app.use('/api', createPhoneProfile({
    phoneOf: (req) => (req.get('x-phone') ? 'phone-1234567890' : null),
    sharedProjectPaths: () => [], knownProjectPaths: () => [], isOpsTerminal: () => false, isSharedSession: () => true,
    sessionOfTerminal: () => null, terminalOfSession: () => null, foregroundProcess: () => null,
  }), createDailyReviewService(d).router);
  server = createServer(app);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const a = server.address();
  return `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
}

const phone = { headers: { 'x-phone': '1' } };

describe('shared daily review (plan D14)', () => {
  it('is open to a phone read only; the whole day and the summary are not', () => {
    expect(phoneRuleFor('GET', '/shared-daily-review')).toBe('allow');
    expect(phoneRuleFor('GET', '/daily-review')).toBeNull();
    expect(phoneRuleFor('POST', '/daily-review/2026-11-20/summary')).toBeNull();
  });

  it('lists only shared sessions, without the kept summary, and starts no model run', async () => {
    const d = deps();
    const base = await serve(d);
    const res = await fetch(`${base}/api/shared-daily-review?day=${DAY}`, phone);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ day: DAY, promptCount: 2, sessionCount: 1, summary: null, summarizing: false });
    expect(text).not.toContain('Private plan');
    expect(d.runModel).not.toHaveBeenCalled();
  });

  it('names only rooms a remote device may see (security review, Dec 19 2026)', async () => {
    const d = deps({ roomOf: () => () => 'Secret room', sharedRoomOf: () => (id) => (id === 'shared' ? null : 'Secret room') });
    const base = await serve(d);
    const text = await (await fetch(`${base}/api/shared-daily-review?day=${DAY}`, phone)).text();
    expect(text).not.toContain('Secret room');
  });

  it('lists nothing when no visibility rule is given, and refuses a bad day', async () => {
    const base = await serve(deps({ isShared: undefined }));
    expect((await (await fetch(`${base}/api/shared-daily-review?day=${DAY}`, phone)).json()).promptCount).toBe(0);
    expect((await fetch(`${base}/api/shared-daily-review?day=2026-02-30`, phone)).status).toBe(400);
  });
});
