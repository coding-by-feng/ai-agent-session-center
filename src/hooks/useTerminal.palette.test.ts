/**
 * An explicit palette (the phone app's theme, AASC-58), through the REAL
 * useTerminal hook (real xterm.js in jsdom, as in useTerminal.fitMode.test.ts):
 * it wins over the saved terminal theme when the terminal opens, and a new one
 * restyles the open terminal without reopening it.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Terminal, type ITheme } from '@xterm/xterm';

vi.mock('@/lib/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/platform')>();
  return { ...actual, useIsMobile: () => true, useIsNativeMobileApp: () => false };
});

import { useTerminal } from './useTerminal';
import { useSettingsStore } from '@/stores/settingsStore';
import { phoneTerminalTheme } from '@/lib/chat/phoneThemes';
import { THEMES } from '@/components/terminal/themes';

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  class NoopObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
  }
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ??= NoopObserver;
  (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver ??= NoopObserver;
});

afterEach(() => {
  localStorage.removeItem('terminal-theme');
  vi.restoreAllMocks();
});

function sizedContainer() {
  const div = document.createElement('div');
  document.body.appendChild(div);
  Object.defineProperty(div, 'offsetWidth', { value: 390, configurable: true });
  Object.defineProperty(div, 'offsetHeight', { value: 300, configurable: true });
  return div;
}

const PHONE: ITheme = { ...THEMES.default, background: '#fdf8ef', foreground: '#292420' };

describe('useTerminal — an explicit palette', () => {
  it('opens in the palette rather than the saved theme, and repaints on a new one', async () => {
    localStorage.setItem('terminal-theme', 'monokai');
    const opened: Terminal[] = [];
    const realOpen = Terminal.prototype.open;
    vi.spyOn(Terminal.prototype, 'open').mockImplementation(function (this: Terminal, parent: HTMLElement) {
      opened.push(this);
      return realOpen.call(this, parent);
    });
    const ws = { readyState: 1, send: vi.fn() } as unknown as WebSocket;
    const hook = renderHook(({ palette }) => useTerminal({ ws, palette }), { initialProps: { palette: PHONE } });
    const container = sizedContainer();
    act(() => { hook.result.current.containerRef.current = container; });
    await act(async () => {
      hook.result.current.attach('term-1');
      await new Promise((r) => setTimeout(r, 300));
    });
    const term = opened.at(-1)!;
    expect(term.options.theme?.background).toBe('#fdf8ef');
    expect(container.style.background).toBe('rgb(253, 248, 239)');

    hook.rerender({ palette: THEMES.dracula });
    expect(opened.at(-1)).toBe(term); // same xterm, restyled
    expect(term.options.theme?.background).toBe(THEMES.dracula.background);
    expect(container.style.background).toBe('rgb(40, 42, 54)');
    expect(localStorage.getItem('terminal-theme')).toBe('monokai'); // the desktop's saved theme is not touched
    hook.unmount();
  });
});

describe('useTerminal — desktop Auto and manual themes', () => {
  it.each([false, true])('follows appearance without recreating xterm or moving its view (remote=%s)', async (remote) => {
    const saved = useSettingsStore.getState().themeName;
    useSettingsStore.setState({ themeName: 'warm' });
    const container = sizedContainer();
    const fullscreen = sizedContainer();
    const hook = renderHook(() => useTerminal({ ws: null, remote }));
    try {
      act(() => { hook.result.current.containerRef.current = container; });
      await act(async () => {
        hook.result.current.attach('term-auto');
        await new Promise((r) => setTimeout(r, 300));
      });
      const term = hook.result.current.getTerminal()!;
      expect(term.options.theme?.background).toBe(phoneTerminalTheme('warm').background);
      const warmFace = term.options.fontFamily;
      const size = term.options.fontSize;
      expect(warmFace).toContain('Source Code Pro');
      await act(async () => new Promise<void>(done => term.write('preserved', done)));
      act(() => hook.result.current.reparent(fullscreen));
      act(() => useSettingsStore.setState({ themeName: 'dracula' }));
      expect(hook.result.current.getTerminal()).toBe(term);
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('preserved');
      expect(term.options.theme?.background).toBe(THEMES.dracula.background);
      expect(term.options.fontFamily).not.toBe(warmFace);
      expect(term.options.fontSize).toBe(size);
      expect(fullscreen.style.background).toBe('rgb(40, 42, 54)');
      expect(localStorage.getItem('terminal-theme')).toBeNull();

      act(() => hook.result.current.setTheme('monokai'));
      act(() => useSettingsStore.setState({ themeName: 'windows-xp' }));
      expect(term.options.theme?.background).toBe(THEMES.monokai.background);
      expect(term.options.fontFamily).toContain('JetBrains Mono');
      expect(container.style.background).toBe('rgb(39, 40, 34)');
      expect(localStorage.getItem('terminal-theme')).toBe('monokai');
      act(() => hook.result.current.setTheme('auto'));
      expect(term.options.theme?.background).toBe(phoneTerminalTheme('windows-xp').background);
      expect(term.options.fontFamily).toContain('Lucida Console');
      expect(term.options.lineHeight).toBe(1.25);
      expect(term.options.fontSize).toBe(size);
      expect(localStorage.getItem('terminal-theme')).toBe('auto');
    } finally {
      hook.unmount();
      container.remove();
      fullscreen.remove();
      useSettingsStore.setState({ themeName: saved });
    }
  });
});
