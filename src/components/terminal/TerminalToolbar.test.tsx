// TerminalToolbar.test.tsx — the "Clear output" button.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TerminalToolbar from './TerminalToolbar';
import { useSettingsStore } from '@/stores/settingsStore';
import { tooltips } from '@/lib/tooltips';

const base = {
  themeName: 'auto',
  onThemeChange: vi.fn(),
  onFullscreen: vi.fn(),
  onSendEscape: vi.fn(),
  onSendArrowUp: vi.fn(),
  onSendArrowDown: vi.fn(),
  onSendEnter: vi.fn(),
  onPaste: vi.fn(),
  isFullscreen: false,
};

describe('TerminalToolbar — Clear output', () => {
  it('is an icon button named for screen readers, and calls back on click', () => {
    const onClearOutput = vi.fn();
    render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} onClearOutput={onClearOutput} />);
    const clear = screen.getByRole('button', { name: 'Clear output' });
    expect(clear.textContent).toBe('');
    expect(clear.querySelector('svg')).not.toBeNull();
    fireEvent.click(clear);
    expect(onClearOutput).toHaveBeenCalledTimes(1);
  });

  it('sits right after Refresh, its nearest relative', () => {
    render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} onClearOutput={vi.fn()} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    const refresh = names.indexOf('Refresh terminal');
    expect(refresh).toBeGreaterThanOrEqual(0);
    expect(names[refresh + 1]).toBe('Clear output');
  });

  it('is not offered without a handler', () => {
    render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Clear output' })).toBeNull();
  });
});

describe('TerminalToolbar — Restart session', () => {
  it('is an icon button named for screen readers, and calls back on click', () => {
    const onRestart = vi.fn();
    render(<TerminalToolbar {...base} onRestart={onRestart} />);
    const restart = screen.getByRole('button', { name: 'Restart session' });
    expect(restart.textContent).toBe('');
    expect(restart.querySelector('svg')).not.toBeNull();
    fireEvent.click(restart);
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('sits right after Clear output, before Clone, and apart from the Refresh arrow it must not be mistaken for', () => {
    render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} onClearOutput={vi.fn()} onRestart={vi.fn()} onClone={vi.fn()} />);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    const clear = names.indexOf('Clear output');
    expect(names[clear + 1]).toBe('Restart session');
    expect(names[clear + 2]).toBe('Clone session');

    const glyph = (label: string) => screen.getByRole('button', { name: label }).querySelector('svg')!.innerHTML;
    expect(glyph('Restart session')).not.toBe(glyph('Refresh terminal'));
  });

  it('is not offered without a handler', () => {
    render(<TerminalToolbar {...base} onRefreshOutput={vi.fn()} onClearOutput={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Restart session' })).toBeNull();
  });

  it('is disabled and marked busy while a restart is pending, so it cannot be fired twice', () => {
    const onRestart = vi.fn();
    render(<TerminalToolbar {...base} onRestart={onRestart} restartPending />);
    const restart = screen.getByRole('button', { name: 'Restart session' });
    expect(restart).toBeDisabled();
    expect(restart).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(restart);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it('is enabled and not busy otherwise', () => {
    render(<TerminalToolbar {...base} onRestart={vi.fn()} />);
    const restart = screen.getByRole('button', { name: 'Restart session' });
    expect(restart).toBeEnabled();
    expect(restart).not.toHaveAttribute('aria-busy');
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

describe('TerminalToolbar — Formatted view', () => {
  it('is a pressed-state icon button that calls back on click', () => {
    const onToggleReader = vi.fn();
    const { rerender } = render(<TerminalToolbar {...base} onToggleReader={onToggleReader} />);
    const btn = screen.getByRole('button', { name: 'Formatted view' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(onToggleReader).toHaveBeenCalledTimes(1);
    rerender(<TerminalToolbar {...base} onToggleReader={onToggleReader} readerOpen />);
    expect(screen.getByRole('button', { name: 'Formatted view' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('is not offered without a handler', () => {
    render(<TerminalToolbar {...base} />);
    expect(screen.queryByRole('button', { name: 'Formatted view' })).toBeNull();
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
  it('names the active Auto palette and preserves the manual picker values', () => {
    const previous = useSettingsStore.getState().themeName;
    try {
      useSettingsStore.setState({ themeName: 'windows-xp' });
      const onThemeChange = vi.fn();
      render(<TerminalToolbar {...base} onThemeChange={onThemeChange} />);
      const field = screen.getByRole('combobox', { name: 'Terminal theme' });
      expect(field).toHaveTextContent('Auto (Windows XP)');
      expect(field).toHaveAttribute('title', tooltips.termThemePicker.description);
      expect(tooltips.termThemePicker.description).not.toContain('per session');
      fireEvent.click(field);
      fireEvent.mouseDown(screen.getByRole('option', { name: 'Windows XP Console' }));
      expect(onThemeChange).toHaveBeenCalledWith('windows-xp');
    } finally {
      useSettingsStore.setState({ themeName: previous });
    }
  });
});
