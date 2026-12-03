// stepExplainStore (Dec 3 2026): one request per question, kept and saved answers reused, every fresh answer saved.
// fetch is stubbed and the IndexedDB helpers are mocked: no request leaves the test, nothing is stored.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useStepExplainStore } from './stepExplainStore';
import { findExplanation, saveExplanation } from '@/lib/translationLog';
import type { ExplainSubject } from '@/lib/stepExplain';

vi.mock('@/lib/translationLog', () => ({
  findExplanation: vi.fn(async () => undefined),
  saveExplanation: vi.fn(async () => 'u1'),
}));

const SUBJECT: ExplainSubject = {
  sessionId: 's1', projectName: 'p', sessionTitle: 'Title',
  target: { kind: 'step', at: 5, tool: 'Bash', nth: 0 },
  title: 'Bash · leader · 10:00:00', text: 'npm test',
};
const KEY = 'explain-step|s1|step|5|Bash|0|simple';
const answer = () => useStepExplainStore.getState().answers.get(KEY);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  useStepExplainStore.setState({ answers: new Map() });
  vi.mocked(findExplanation).mockReset().mockResolvedValue(undefined);
  vi.mocked(saveExplanation).mockReset().mockResolvedValue('u1');
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { text: 'Runs the tests.' } }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('stepExplainStore.ask', () => {
  it('asks, keeps the answer with its saved entry, and asks no more for the same question', async () => {
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(answer()).toEqual({ status: 'done', text: 'Runs the tests.', logUuid: 'u1' });
    expect(saveExplanation).toHaveBeenCalledWith({
      key: KEY, selection: 'Bash · leader · 10:00:00 · Simple\nnpm test', response: 'Runs the tests.',
      originSessionId: 's1', originProjectName: 'p', originSessionTitle: 'Title',
    });
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a second ask while the first runs is the same request', async () => {
    const { ask } = useStepExplainStore.getState();
    await Promise.all([ask(SUBJECT, 'simple'), ask(SUBJECT, 'simple')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a saved answer is used without asking; again asks and saves a new one', async () => {
    vi.mocked(findExplanation).mockResolvedValue({ response: 'Saved text', uuid: 'old' } as never);
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(answer()).toEqual({ status: 'done', text: 'Saved text', logUuid: 'old' });
    expect(findExplanation).toHaveBeenCalledWith('s1', KEY);
    expect(fetchMock).not.toHaveBeenCalled();
    await useStepExplainStore.getState().ask(SUBJECT, 'simple', { again: true });
    expect(answer()).toEqual({ status: 'done', text: 'Runs the tests.', logUuid: 'u1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('no IndexedDB: asks, and shows the answer unsaved', async () => {
    vi.mocked(findExplanation).mockRejectedValue(new Error('no idb'));
    vi.mocked(saveExplanation).mockRejectedValue(new Error('no idb'));
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(answer()).toEqual({ status: 'done', text: 'Runs the tests.', logUuid: null });
  });

  it('a failure keeps the server’s words, and the next ask tries again', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error: 'Two explanations are already being written. Try again in a moment.' }), { status: 429 }));
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(answer()).toEqual({ status: 'error', error: 'Two explanations are already being written. Try again in a moment.' });
    expect(saveExplanation).not.toHaveBeenCalled();
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    expect(answer()).toMatchObject({ status: 'done' });
  });

  it('depths are separate questions', async () => {
    await useStepExplainStore.getState().ask(SUBJECT, 'simple');
    await useStepExplainStore.getState().ask(SUBJECT, 'detailed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ kind: 'step', at: 5, tool: 'Bash', nth: 0, depth: 'detailed' });
  });
});
