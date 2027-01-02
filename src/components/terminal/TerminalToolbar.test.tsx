// TerminalToolbar.test.tsx — the terminal's buttons and its More menu.
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TerminalToolbar from './TerminalToolbar';
import { tooltips } from '@/lib/tooltips';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';

const base = {
  onFullscreen: vi.fn(),
  onSendEscape: vi.fn(),
  onSendArrowUp: vi.fn(),
  onSendArrowDown: vi.fn(),
  onSendEnter: vi.fn(),
  onPaste: vi.fn(),
  isFullscreen: false,
};

const openMore = () => fireEvent.click(screen.getByRole('button', { name: 'More terminal actions' }));
const items = () => screen.getAllByRole('menuitem').map((el) => el.textContent);
const all = {
  onAttachFiles: vi.fn(), onToggleAiPopup: vi.fn(), onScrollToBottom: vi.fn(), agentVoice: 'toggle' as const, onAgentVoiceToggle: vi.fn(),
  onCall: vi.fn(), onToggleSearch: vi.fn(), onToggleAutoScroll: vi.fn(), autoScrollEnabled: false, onRefreshOutput: vi.fn(),
  onClearOutput: vi.fn(), onRestart: vi.fn(), onClone: vi.fn(), onFork: vi.fn(), onPopOut: vi.fn(), onToggleReader: vi.fn(),
};

describe('TerminalToolbar — eight buttons, the rest in More by name', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps what you use while reading, with More before full screen', () => {
    const { container } = render(<TerminalToolbar {...base} {...all} />);
    const shown = [...container.querySelectorAll<HTMLElement>('button')].filter((b) => !b.className.includes('touchOnlyBtn'));
    expect(shown.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Attach files', tooltips.termAiPopupOff.label, tooltips.termScrollBottom.label, 'Start Codex voice', tooltips.termCall.label,
      'Find in terminal', 'More terminal actions', 'Fullscreen terminal',
    ]);
  });

  it('names every other action', () => {
    render(<TerminalToolbar {...base} {...all} />);
    openMore();
    expect(items()).toEqual([
      'Auto-scroll: off', 'Refresh the screen', 'Clear output', 'Restart session', 'Clone session', 'Fork session', 'Pop out to a window', 'Formatted view',
    ]);
  });

  it.each([
    ['Auto-scroll: off', 'onToggleAutoScroll'], ['Refresh the screen', 'onRefreshOutput'], ['Clear output', 'onClearOutput'], ['Restart session', 'onRestart'],
    ['Clone session', 'onClone'], ['Fork session', 'onFork'], ['Pop out to a window', 'onPopOut'], ['Formatted view', 'onToggleReader'],
  ] as const)('%s does it, and closes the menu', (name, handler) => {
    render(<TerminalToolbar {...base} {...all} />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name }));
    expect(all[handler]).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('offers only what this terminal can do, and no More without any of it', () => {
    const { rerender } = render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} />);
    openMore();
    expect(items()).toEqual(['Refresh the screen']);
    rerender(<TerminalToolbar {...base} />);
    expect(screen.queryByRole('button', { name: 'More terminal actions' })).toBeNull();
  });

  it('a restart under way can not be fired twice', () => {
    render(<TerminalToolbar {...base} {...all} restartPending />);
    expect(screen.getByRole('button', { name: 'More terminal actions' })).toHaveAttribute('aria-busy', 'true');
    openMore();
    const restart = screen.getByRole('menuitem', { name: 'Restart session' });
    expect(restart).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(restart);
    expect(all.onRestart).not.toHaveBeenCalled();
  });

  it('offers Make Global Central by name, and not while a restart is under way', () => {
    const onMakeGlobalCentral = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} {...all} onMakeGlobalCentral={onMakeGlobalCentral} restartPending />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make Global Central' }));
    expect(onMakeGlobalCentral).not.toHaveBeenCalled();
    rerender(<TerminalToolbar {...base} {...all} onMakeGlobalCentral={onMakeGlobalCentral} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make Global Central' }));
    expect(onMakeGlobalCentral).toHaveBeenCalledTimes(1);
  });

  it('says how to leave the Formatted view while it is open', () => {
    render(<TerminalToolbar {...base} {...all} readerOpen />);
    openMore();
    expect(items()?.at(-1)).toBe('Back to the terminal');
  });

  it('Switch agent lists the agents in the same menu, and opening it again starts over', async () => {
    useSessionStore.setState({ sessions: new Map([['s1', { sessionId: 's1', status: 'idle', cliSource: 'claude', startupCommand: 'claude' } as unknown as Session]]) });
    render(<TerminalToolbar {...base} {...all} switchAgentSessionId="s1" />);
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch agent' }));
    expect(items()).toEqual(['Codex', 'OpenCode', 'Antigravity'].map((n) => expect.stringContaining(n)));
    expect(screen.getByRole('menu').contains(document.activeElement)).toBe(true);
    openMore();
    expect(screen.queryByRole('menu')).toBeNull();
    openMore();
    expect(items()).toContain('Switch agent');
  });
});

describe('TerminalToolbar — Find in terminal', () => {
  it('offers Find just before Fullscreen, lit while the bar is open', () => {
    const onToggleSearch = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} onToggleSearch={onToggleSearch} />);
    const find = screen.getByRole('button', { name: 'Find in terminal' });
    expect(find).toHaveAttribute('aria-pressed', 'false');
    const buttons = screen.getAllByRole('button');
    expect(buttons[buttons.indexOf(find) + 1]).toHaveAccessibleName('Fullscreen terminal');
    find.click();
    expect(onToggleSearch).toHaveBeenCalledTimes(1);
    rerender(<TerminalToolbar {...base} onToggleSearch={onToggleSearch} searchOpen />);
    expect(screen.getByRole('button', { name: 'Find in terminal' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('has no Find without a handler', () => {
    render(<TerminalToolbar {...base} />);
    expect(screen.queryByRole('button', { name: 'Find in terminal' })).toBeNull();
  });
});

describe('TerminalToolbar — agent CLI voice', () => {
  it('Claude: one click starts, the next stops; releasing or leaving does nothing', () => {
    const start = vi.fn();
    const stop = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} agentVoice="hold" onAgentVoiceStart={start} onAgentVoiceStop={stop} />);
    const btn = screen.getByRole('button', { name: 'Talk to Claude' });
    // The terminal keeps the focus, so a key typed next goes to Claude and not to this button.
    expect(fireEvent.mouseDown(btn)).toBe(false);
    fireEvent.pointerUp(btn);
    fireEvent.pointerLeave(btn);
    fireEvent.click(btn);
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    rerender(<TerminalToolbar {...base} agentVoice="hold" agentVoiceActive onAgentVoiceStart={start} onAgentVoiceStop={stop} />);
    const on = screen.getByRole('button', { name: 'Stop talking to Claude' });
    expect(on.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(on);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('Codex: one click toggles, and the name says what the next click does', () => {
    const toggle = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} agentVoice="toggle" onAgentVoiceToggle={toggle} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Codex voice' }));
    expect(toggle).toHaveBeenCalledTimes(1);
    rerender(<TerminalToolbar {...base} agentVoice="toggle" agentVoiceActive onAgentVoiceToggle={toggle} />);
    const stopBtn = screen.getByRole('button', { name: 'Stop Codex voice' });
    expect(stopBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('is not offered without a kind', () => {
    render(<TerminalToolbar {...base} onAgentVoiceStart={vi.fn()} onAgentVoiceStop={vi.fn()} onAgentVoiceToggle={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Claude|Codex voice/ })).toBeNull();
  });
});

describe('TerminalToolbar — Attach files (Nov 26 2026)', () => {
  it('is an icon button after the touch-only keys (Paste … Enter) that opens a file picker for several files', () => {
    render(<TerminalToolbar {...base} onAttachFiles={vi.fn()} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names[names.indexOf('Send Enter') + 1]).toBe('Attach files');
    const attach = screen.getByRole('button', { name: 'Attach files' });
    expect(attach.textContent).toBe('');
    expect(attach.querySelector('svg')).not.toBeNull();
    const input = screen.getByTestId('terminal-attach-input') as HTMLInputElement;
    expect(input.type).toBe('file');
    expect(input.multiple).toBe(true);
    const click = vi.spyOn(input, 'click');
    fireEvent.click(attach);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('hands the picked files over, then clears the picker so the same file can be picked again', () => {
    const onAttachFiles = vi.fn();
    render(<TerminalToolbar {...base} onAttachFiles={onAttachFiles} />);
    const input = screen.getByTestId('terminal-attach-input') as HTMLInputElement;
    const a = new File(['a'], 'a.pdf');
    const b = new File(['b'], 'b.txt');
    fireEvent.change(input, { target: { files: [a, b] } });
    expect(onAttachFiles).toHaveBeenCalledWith([a, b]);
    expect(input.value).toBe('');
  });

  it('is not offered without a handler', () => {
    render(<TerminalToolbar {...base} />);
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
    expect(screen.queryByTestId('terminal-attach-input')).toBeNull();
  });
});

// Dec 2 2026: on a desktop the touch-only keys are display:none, but their Tooltip <span> stayed in the
// flex row and each still took a 6px gap: ~36px of dead space between the theme picker and the first icon.
describe('TerminalToolbar — touch-only keys leave no gap on a desktop', () => {
  it('hides each touch-only key\'s Tooltip wrapper along with the key', () => {
    render(<TerminalToolbar {...base} />);
    const names = ['Send Escape', 'Paste from clipboard', 'Send Up arrow', 'Send Down arrow', 'Send Enter'];
    for (const name of names) {
      const btn = screen.getByRole('button', { name });
      const touchClass = [...btn.classList].find((c) => /touchOnly/.test(c));
      expect(touchClass, `${name} is touch-only`).toBeDefined();
      expect(btn.parentElement?.classList.contains(touchClass!), `${name}'s wrapper`).toBe(true);
    }
  });
});

// Dec 3 2026: Codex voice and an AASC call share this Mac's one microphone, so one dims the other.
describe('TerminalToolbar — one microphone', () => {
  it('📞 is dimmed while Codex voice is on, keeps its tooltip, and a click starts nothing', () => {
    const onCall = vi.fn();
    render(<TerminalToolbar {...base} onCall={onCall} callBlockedBy="Textpier" />);
    const btn = screen.getByRole('button', { name: "Can't call while Codex voice is on" });
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.hasAttribute('disabled')).toBe(false);
    fireEvent.click(btn);
    expect(onCall).not.toHaveBeenCalled();
  });

  // Code review (Dec 24 2026): a paused call read "Call this session", and a click resumed it, pausing the live one.
  it('📞 of a paused call says Resume call (label and tooltip), not Call', () => {
    const onCall = vi.fn();
    render(<TerminalToolbar {...base} onCall={onCall} callPaused />);
    const btn = screen.getByRole('button', { name: 'Resume call' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(onCall).toHaveBeenCalledTimes(1);
  });

  it('🎙 can\'t start during a call, but a Codex voice already on can still be stopped', () => {
    const toggle = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} agentVoice="toggle" onAgentVoiceToggle={toggle} voiceBlockedBy="KTS review" />);
    const blocked = screen.getByRole('button', { name: "Can't use voice during a call" });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(blocked);
    expect(toggle).not.toHaveBeenCalled();
    rerender(<TerminalToolbar {...base} agentVoice="toggle" agentVoiceActive onAgentVoiceToggle={toggle} voiceBlockedBy="KTS review" />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Codex voice' }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});

describe('TerminalToolbar — appearance', () => {
  it('leaves appearance to the app in both toolbar layouts', () => {
    const { rerender } = render(<TerminalToolbar {...base} />);
    for (const isFullscreen of [false, true]) {
      rerender(<TerminalToolbar {...base} isFullscreen={isFullscreen} />);
      expect(screen.getByRole('button', { name: /fullscreen/i })).toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: /terminal theme/i })).toBeNull();
      expect(screen.queryByText(/^Auto \(/)).toBeNull();
    }
  });
});
