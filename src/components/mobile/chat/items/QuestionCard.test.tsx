// QuestionCard.test.tsx — an agent's question as a card in the phone chat (Nov 2 2026): Claude's open
// AskUserQuestion answered through the Mac's checked route (and the waiting card stops repeating its
// choices), Codex's question answered by sending the pick as the next message, and closed questions
// with their pick marked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DevicePresence, PendingRequest, Session } from '@/types';
import type { ChatEntry } from '@/types/chat';

vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'phone', getClientLabel: () => 'iPhone', getWindowOriginId: () => 'phone:w' }));
vi.mock('@/lib/presenceClient', () => ({
  claimControl: vi.fn(async () => ({ ok: true, controller: null })),
  requestControl: vi.fn(async () => ({ ok: true })),
  grantControl: vi.fn(async () => ({ ok: true, controller: null })),
  releaseControl: vi.fn(async () => ({ ok: true, released: true })),
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/promptApi', () => ({
  sendPrompt: vi.fn(async () => ({ ok: true, key: 'k1' })),
  waitForPrompt: vi.fn(() => new Promise(() => {})),
  promptOutcome: vi.fn(() => ({ ok: true })),
}));

import QuestionCard from './QuestionCard';
import WaitingCard from '../WaitingCard';
import { ChatTerminalContext } from '../chatQuestions';
import { buildChatItems, type QuestionItem } from '@/lib/chat/buildChatItems';
import { waitingCardModel } from '@/lib/chat/waitingCardModel';
import { sendPrompt } from '@/lib/promptApi';
import { usePresenceStore } from '@/stores/presenceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useQueueStore } from '@/stores/queueStore';

const T0 = Date.parse('2026-11-02T10:00:00.000Z');
const stream = (...drafts: Array<Record<string, unknown>>): ChatEntry[] =>
  drafts.map((d, i) => ({ key: `${i * 100}:0`, timestamp: T0 + i * 1000, ...d }) as ChatEntry);

const ask = {
  questions: [{ question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Cards', description: 'One per project' }, { label: 'List' }] }],
};
const request: PendingRequest = {
  id: 'toolu_q', toolUseId: 'toolu_q', kind: 'question', cli: 'claude', tool: 'AskUserQuestion', raisedAt: 1, source: 'pre_tool_use',
  input: ask, options: [{ label: 'Cards', description: 'One per project' }, { label: 'List' }],
};

function questionOf(entries: ChatEntry[], live = false): QuestionItem {
  return buildChatItems(entries, live ? { live: true, awaiting: true } : {}).find((i): i is QuestionItem => i.kind === 'question')!;
}

function device(clientId: string, isLocal: boolean): DevicePresence {
  return { clientId, label: clientId === 'desk' ? 'MacBook' : 'iPhone', address: '', isLocal, connections: 1, connectedAt: 1, lastSeenAt: 1 };
}

function setSession(patch: Partial<Session>) {
  const s = { sessionId: 's1', status: 'input', cliSource: 'claude', projectName: 'agent-manager', projectPath: '/p', terminalId: 'term-1', pendingRequest: null, ...patch } as unknown as Session;
  useSessionStore.setState({ sessions: new Map([['s1', s]]) });
  return s;
}

function stubAnswer() {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    return { ok: true, status: 202, json: async () => ({ success: true, data: { accepted: true } }) };
  }));
  return calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  usePresenceStore.setState({ pendingRequests: new Map() });
  usePresenceStore.getState().applyPresence({ devices: [device('phone', false), device('desk', true)], controllers: [], restoreOwner: 'desk', workspaceWriter: 'desk' });
  useQueueStore.setState({ queues: new Map() });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('QuestionCard — Claude', () => {
  const entries = stream({ kind: 'user', text: 'build it' }, { kind: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: ask });

  it('answers the open request from the chat, and the waiting card stops repeating the choices', async () => {
    const calls = stubAnswer();
    const s = setSession({ pendingRequest: request });
    render(
      <>
        <QuestionCard item={questionOf(entries, true)} sessionId="s1" />
        <WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />
      </>,
    );
    expect(within(screen.getByTestId('chat-question')).getByRole('heading', { name: 'Claude asks' })).toBeInTheDocument();
    expect(within(screen.getByTestId('chat-question')).getByText('Layout')).toBeInTheDocument();
    // One set of buttons: the chat's. The waiting card keeps Other… and the terminal.
    expect(screen.getAllByRole('button', { name: /^List/ })).toHaveLength(1);
    expect(screen.getByTestId('waiting-card-in-chat')).toHaveTextContent('Answer above');
    expect(screen.getByRole('button', { name: /Other…/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^List/ }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'option', optionIndex: 1 }));
    expect(calls[0]?.url).toContain('/api/sessions/s1/requests/toolu_q/answer');
    expect(await screen.findByText('Answered. Waiting for Claude to go on…')).toBeInTheDocument();
  });

  // Nov 5 2026: the pinned card repeated the whole question under the chat's own copy, grew to a
  // third of the screen and covered the chat's answer buttons.
  it('shrinks the waiting card while the chat shows the question: no second copy of what is asked', () => {
    stubAnswer();
    const s = setSession({ pendingRequest: request });
    render(
      <>
        <QuestionCard item={questionOf(entries, true)} sessionId="s1" />
        <WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />
      </>,
    );
    const pinned = screen.getByTestId('waiting-card');
    expect(within(pinned).queryByText('Which layout?')).toBeNull();
    expect(within(pinned).queryByText('Layout')).toBeNull();
    expect(within(pinned).queryByText(/in agent-manager/)).toBeNull();
    expect(within(screen.getByTestId('chat-question')).getByText('Which layout?')).toBeInTheDocument();
    // Still there: the title, the pointer to the chat, Other… and the terminal.
    expect(within(pinned).getByRole('heading', { name: 'Claude asks' })).toBeInTheDocument();
    expect(within(pinned).getByRole('button', { name: /Other…/ })).toBeInTheDocument();
    expect(within(pinned).getByTestId('waiting-card-terminal')).toBeInTheDocument();
  });

  it('"Answer above" scrolls the chat to the question', () => {
    stubAnswer();
    const s = setSession({ pendingRequest: request });
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
    try {
      render(
        <>
          <QuestionCard item={questionOf(entries, true)} sessionId="s1" />
          <WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />
        </>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Answer above' }));
      expect(scrolled).toEqual([screen.getByTestId('chat-question')]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('leaves the waiting card its buttons when no chat card answers', () => {
    stubAnswer();
    const s = setSession({ pendingRequest: request });
    render(<WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />);
    expect(screen.getByRole('button', { name: /^List/ })).toBeInTheDocument();
    expect(screen.queryByTestId('waiting-card-in-chat')).toBeNull();
  });

  it('sends a question only the terminal can answer there', () => {
    setSession({ pendingRequest: { ...request, options: undefined } });
    const onTerminal = vi.fn();
    render(
      <ChatTerminalContext.Provider value={onTerminal}>
        <QuestionCard item={questionOf(entries, true)} sessionId="s1" />
      </ChatTerminalContext.Provider>,
    );
    expect(screen.queryByRole('button', { name: /^List/ })).toBeNull();
    fireEvent.click(screen.getByTestId('chat-question-terminal'));
    expect(onTerminal).toHaveBeenCalled();
  });

  it('marks the pick of an answered question', () => {
    setSession({ status: 'working' });
    const item = questionOf(stream(
      { kind: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: ask },
      { kind: 'tool_result', toolUseId: 'toolu_q', isError: false, output: 'User has answered your questions: "Which layout?"="Cards". You can now continue', truncated: false },
    ));
    render(<QuestionCard item={item} sessionId="s1" />);
    expect(screen.getByRole('heading', { name: 'Claude asked' })).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('(chosen)').closest('li')).toHaveTextContent('Cards');
  });
});

// Nov 6 2026: Claude asked two questions at once and the phone said "Answer it in the terminal".
describe('QuestionCard — Claude, several questions in one call', () => {
  const twoAsk = {
    questions: [
      { question: 'Which theme?', header: 'Theme', multiSelect: false, options: [{ label: 'Warm' }, { label: 'Clean' }] },
      { question: 'What scope?', header: 'Scope', multiSelect: false, options: [{ label: 'AASC' }, { label: 'General' }] },
    ],
  };
  const twoRequest: PendingRequest = {
    id: 'toolu_2q', toolUseId: 'toolu_2q', kind: 'question', cli: 'claude', tool: 'AskUserQuestion', raisedAt: 1, source: 'pre_tool_use',
    input: twoAsk, questions: twoAsk.questions.map(({ question, header, options }) => ({ question, header, options })),
  };
  const twoEntries = stream({ kind: 'user', text: 'draw it' }, { kind: 'tool_use', id: 'toolu_2q', name: 'AskUserQuestion', input: twoAsk });

  it('picks one per question in the chat, sends them together, and the waiting card points up', async () => {
    const calls = stubAnswer();
    const s = setSession({ pendingRequest: twoRequest });
    render(
      <>
        <QuestionCard item={questionOf(twoEntries, true)} sessionId="s1" />
        <WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />
      </>,
    );
    expect(screen.queryByText(/takes several picks|more than one pick/)).toBeNull();
    expect(screen.getByTestId('waiting-card-in-chat')).toHaveTextContent('Answer above');
    const send = screen.getByRole('button', { name: 'Send answers' });
    expect(send).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: /^Clean/ }));
    fireEvent.click(send);
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /^AASC/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'answers', answers: [{ picks: [1] }, { picks: [0] }] }));
    expect(calls[0]?.url).toContain('/api/sessions/s1/requests/toolu_2q/answer');
    expect(await screen.findByText('Answered. Waiting for Claude to go on…')).toBeInTheDocument();
  });

  it('the waiting card answers on its own when the chat isn’t showing the question', async () => {
    const calls = stubAnswer();
    const s = setSession({ pendingRequest: twoRequest });
    render(<WaitingCard session={s} card={waitingCardModel(s)!} onTerminal={vi.fn()} onTell={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Warm/ }));
    fireEvent.click(screen.getByRole('button', { name: /^General/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'answers', answers: [{ picks: [0] }, { picks: [1] }] }));
  });
});

// Nov 18 2026 (probed on Claude Code 2.1.327): the card takes what Claude's own dialog takes: a typed
// answer ("Type something") and multi-select questions, so they no longer need the terminal.
describe('QuestionCard — Claude, typed answers and multi-select', () => {
  const mixedAsk = {
    questions: [
      { question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Which toppings?', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Ham' }, { label: 'Olives' }] },
    ],
  };
  const mixedRequest: PendingRequest = {
    id: 'toolu_mix', toolUseId: 'toolu_mix', kind: 'question', cli: 'claude', tool: 'AskUserQuestion', raisedAt: 1, source: 'pre_tool_use', canType: true,
    input: mixedAsk,
    questions: [
      { question: 'Which color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Blue' }] },
      { question: 'Which toppings?', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Ham' }, { label: 'Olives' }] },
    ],
  };
  const mixedEntries = stream({ kind: 'user', text: 'order' }, { kind: 'tool_use', id: 'toolu_mix', name: 'AskUserQuestion', input: mixedAsk });
  const entries = stream({ kind: 'user', text: 'build it' }, { kind: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: ask });

  it('one question: your own words go to the Mac as a typed answer', async () => {
    const calls = stubAnswer();
    setSession({ pendingRequest: { ...request, canType: true } });
    render(<QuestionCard item={questionOf(entries, true)} sessionId="s1" />);
    const field = screen.getByRole('textbox', { name: 'Your own answer' });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.change(field, { target: { value: '  A table instead  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'answers', answers: [{ picks: [], other: 'A table instead' }] }));
    expect(await screen.findByText('Answered. Waiting for Claude to go on…')).toBeInTheDocument();
    expect(screen.getByText('(your own answer)').closest('li')).toHaveTextContent('A table instead');
  });

  it('one question: no typed field when the request does not say the dialog takes one', () => {
    setSession({ pendingRequest: request });
    render(<QuestionCard item={questionOf(entries, true)} sessionId="s1" />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('several: a typed answer replaces the pick, a multi-select ticks any, and all go together', async () => {
    const calls = stubAnswer();
    setSession({ pendingRequest: mixedRequest });
    render(<QuestionCard item={questionOf(mixedEntries, true)} sessionId="s1" />);
    expect(screen.getByText('Pick any that apply.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Red/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your own answer to Color' }), { target: { value: 'Teal' } });
    expect(screen.getByRole('button', { name: /^Red/ })).not.toHaveTextContent('(chosen)');
    const olives = screen.getByRole('button', { name: /Olives/ });
    expect(olives).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(olives);
    fireEvent.click(screen.getByRole('button', { name: /Cheese/ }));
    fireEvent.click(screen.getByRole('button', { name: /Olives/ }));
    expect(screen.getByRole('button', { name: /Cheese/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Olives/ })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.change(screen.getByRole('textbox', { name: 'Something else for Toppings' }), { target: { value: 'Corn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'answers', answers: [{ picks: [], other: 'Teal' }, { picks: [0], other: 'Corn' }] }));
  });

  it('several: Send answers waits until every question has a pick, a tick or words', () => {
    const calls = stubAnswer();
    setSession({ pendingRequest: mixedRequest });
    render(<QuestionCard item={questionOf(mixedEntries, true)} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /^Blue/ }));
    expect(screen.getByRole('button', { name: 'Send answers' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(calls).toHaveLength(0);
  });

  it('one multi-select question is answered here too', async () => {
    const calls = stubAnswer();
    const ask1 = { questions: [mixedAsk.questions[1]] };
    setSession({ pendingRequest: { ...mixedRequest, id: 'toolu_one', toolUseId: 'toolu_one', input: ask1, questions: [mixedRequest.questions![1]] } });
    render(<QuestionCard item={questionOf(stream({ kind: 'tool_use', id: 'toolu_one', name: 'AskUserQuestion', input: ask1 }), true)} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: /Ham/ }));
    fireEvent.click(screen.getByRole('button', { name: /Olives/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ choice: 'answers', answers: [{ picks: [1, 2] }] }));
  });

  it('an answered card shows words you typed, and a multi-select’s ticks with them', () => {
    const item = questionOf(stream(
      { kind: 'tool_use', id: 'toolu_mix', name: 'AskUserQuestion', input: mixedAsk },
      { kind: 'tool_result', toolUseId: 'toolu_mix', isError: false, output: 'User has answered your questions: "Which color?"="Teal", "Which toppings?"="Cheese, Corn". You can now continue', truncated: false },
    ));
    render(<QuestionCard item={item} sessionId="s1" />);
    const typed = screen.getAllByText('(your own answer)').map((el) => el.closest('li')?.textContent);
    expect(typed).toEqual(['Teal (your own answer)', 'Corn (your own answer)']);
    expect(screen.getByText('(chosen)').closest('li')).toHaveTextContent('Cheese');
  });
});

describe('QuestionCard — Codex', () => {
  const codexAsk = { questions: [{ title: 'Deploy which?', options: ['Current (recommended)', 'Local'] }] };
  const asked = stream(
    { kind: 'user', text: 'deploy' },
    { kind: 'tool_use', id: 'call_1', name: 'request_user_input_async', input: codexAsk },
    { kind: 'tool_result', toolUseId: 'call_1', isError: false, output: '{"accepted":true}', truncated: false },
  );

  it('sends the pick as the next message while Codex waits', async () => {
    setSession({ status: 'waiting', cliSource: 'codex' });
    render(<QuestionCard item={questionOf(asked)} sessionId="s1" />);
    expect(screen.getByRole('heading', { name: 'Codex asks' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Local' }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith('s1', expect.objectContaining({ text: 'Local', mode: 'now' })));
  });

  it('sends it while Codex is still working too', async () => {
    setSession({ status: 'working', cliSource: 'codex' });
    render(<QuestionCard item={questionOf(asked)} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Local' }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith('s1', expect.objectContaining({ text: 'Local', mode: 'now' })));
    expect(useQueueStore.getState().queues.get('s1') ?? []).toEqual([]);
  });

  it('collects one pick per question, then sends them together', async () => {
    setSession({ status: 'waiting', cliSource: 'codex' });
    const two = stream(
      { kind: 'tool_use', id: 'call_2', name: 'request_user_input', input: { questions: [{ title: 'Owner?', options: ['Me', 'Team'] }, { title: 'Region?', options: ['NZ', 'AU'] }] } },
      { kind: 'tool_result', toolUseId: 'call_2', isError: false, output: '{"accepted":true}', truncated: false },
    );
    render(<QuestionCard item={questionOf(two)} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Team' }));
    expect(sendPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'NZ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    await waitFor(() => expect(sendPrompt).toHaveBeenCalledWith('s1', expect.objectContaining({ text: 'Owner?: Team\nRegion?: NZ' })));
  });

  it('never types into an open dialog', () => {
    setSession({ status: 'approval', cliSource: 'codex', pendingRequest: { ...request, kind: 'permission', cli: 'codex', tool: 'shell' } });
    render(<QuestionCard item={questionOf(asked)} sessionId="s1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Local' }));
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(screen.getByText('Answer the card below first')).toBeInTheDocument();
  });

  it('closes once you reply, marking an exact pick', () => {
    setSession({ status: 'working', cliSource: 'codex' });
    const replied = [...asked, { key: '900:0', timestamp: T0 + 9000, kind: 'user', text: 'Local' } as ChatEntry];
    render(<QuestionCard item={questionOf(replied)} sessionId="s1" />);
    expect(screen.getByRole('heading', { name: 'Codex asked' })).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText('(chosen)').closest('li')).toHaveTextContent('Local');
  });
});
