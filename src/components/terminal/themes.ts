/**
 * Terminal themes ported from public/js/terminalManager.js.
 */
import type { ITheme } from '@xterm/xterm';

export const THEMES: Record<string, ITheme> = {
  default: {
    background: '#0d1017', foreground: '#f2f5fa', cursor: '#65deff', cursorAccent: '#0d1017',
    selectionBackground: 'rgba(101,222,255,0.32)', selectionForeground: '#ffffff',
    black: '#0d1017', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
    blue: '#779cfa', magenta: '#ff79c6', cyan: '#65deff', white: '#f2f5fa',
    brightBlack: '#85859d', brightRed: '#ff6e6e', brightGreen: '#69ff94',
    brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df',
    brightCyan: '#a4ffff', brightWhite: '#ffffff',
  },
  dark: {
    background: '#1e1e1e', foreground: '#d4d4d4', cursor: '#d4d4d4', cursorAccent: '#1e1e1e',
    selectionBackground: 'rgba(255,255,255,0.15)', selectionForeground: '#ffffff',
    black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510',
    blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
    brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b',
    brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6',
    brightCyan: '#29b8db', brightWhite: '#ffffff',
  },
  monokai: {
    background: '#272822', foreground: '#f8f8f2', cursor: '#f8f8f2', cursorAccent: '#272822',
    selectionBackground: 'rgba(73,72,62,0.6)', selectionForeground: '#ffffff',
    black: '#272822', red: '#ff5b8e', green: '#a6e22e', yellow: '#f4bf75',
    blue: '#84aaff', magenta: '#ae81ff', cyan: '#a1efe4', white: '#f8f8f2',
    brightBlack: '#a7a498', brightRed: '#ff5b8e', brightGreen: '#a6e22e',
    brightYellow: '#f4bf75', brightBlue: '#a5c1ff', brightMagenta: '#ae81ff',
    brightCyan: '#a1efe4', brightWhite: '#f9f8f5',
  },
  dracula: {
    background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', cursorAccent: '#282a36',
    selectionBackground: 'rgba(68,71,90,0.6)', selectionForeground: '#ffffff',
    black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
    blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#90a0cf', brightRed: '#ff6e6e', brightGreen: '#69ff94',
    brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df',
    brightCyan: '#a4ffff', brightWhite: '#ffffff',
  },
  'solarized-dark': {
    background: '#002b36', foreground: '#839496', cursor: '#839496', cursorAccent: '#002b36',
    selectionBackground: 'rgba(62,159,192,0.32)', selectionForeground: '#fdf6e3',
    black: '#073642', red: '#f16c64', green: '#859900', yellow: '#b58900',
    blue: '#3b9fe3', magenta: '#f269a4', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#93a1a1', brightRed: '#ff8361', brightGreen: '#a9c548',
    brightYellow: '#d4b557', brightBlue: '#839496', brightMagenta: '#af99e3',
    brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
  },
  nord: {
    background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', cursorAccent: '#2e3440',
    selectionBackground: 'rgba(67,76,94,0.6)', selectionForeground: '#eceff4',
    black: '#3b4252', red: '#ee9198', green: '#a3be8c', yellow: '#ebcb8b',
    blue: '#81a1c1', magenta: '#c2a2bc', cyan: '#88c0d0', white: '#e5e9f0',
    brightBlack: '#a5acbb', brightRed: '#ee9198', brightGreen: '#a3be8c',
    brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#c2a2bc',
    brightCyan: '#8fbcbb', brightWhite: '#eceff4',
  },
  // The XP-era cmd.exe palette: silver-on-black with the classic 16 console colors.
  'windows-xp': {
    background: '#000000', foreground: '#c0c0c0', cursor: '#c0c0c0', cursorAccent: '#000000',
    selectionBackground: 'rgba(49,106,197,0.45)', selectionForeground: '#ffffff',
    black: '#000000', red: '#800000', green: '#008000', yellow: '#808000',
    blue: '#000080', magenta: '#800080', cyan: '#008080', white: '#c0c0c0',
    brightBlack: '#808080', brightRed: '#ff0000', brightGreen: '#00ff00',
    brightYellow: '#ffff00', brightBlue: '#0000ff', brightMagenta: '#ff00ff',
    brightCyan: '#00ffff', brightWhite: '#ffffff',
  },
  'github-dark': {
    background: '#0d1117', foreground: '#c9d1d9', cursor: '#c9d1d9', cursorAccent: '#0d1117',
    selectionBackground: 'rgba(56,139,253,0.25)', selectionForeground: '#ffffff',
    black: '#484f58', red: '#ff7b72', green: '#3fb950', yellow: '#d29922',
    blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4',
    brightBlack: '#6e7681', brightRed: '#ffa198', brightGreen: '#56d364',
    brightYellow: '#e3b341', brightBlue: '#79c0ff', brightMagenta: '#d2a8ff',
    brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
  },
};

/** The desktop picker stores a default for this browser profile, never an agent or session id. */
export function readTerminalTheme(): string {
  try {
    const saved = localStorage.getItem('terminal-theme');
    return saved && Object.hasOwn(THEMES, saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

export function getThemeNames(): string[] {
  return Object.keys(THEMES);
}

/** Cassette's instrument display is deliberately dark inside a light console. */
export const CASSETTE_DISPLAY: ITheme = {
  background: '#201a15', foreground: '#ffe3ac', cursor: '#ffad4c', cursorAccent: '#201a15',
  selectionBackground: 'rgba(255,168,45,0.34)', selectionForeground: '#fff9e9',
  black: '#100d09', red: '#ff8a70', green: '#ace67b', yellow: '#ffc058',
  blue: '#9fbcfa', magenta: '#dfa3ec', cyan: '#89d8c7', white: '#ffe3ac',
  brightBlack: '#bda78c', brightRed: '#ffb29e', brightGreen: '#caff90',
  brightYellow: '#ffdc80', brightBlue: '#bbd4ff', brightMagenta: '#fbbeef',
  brightCyan: '#b6f7dc', brightWhite: '#fff9e9',
};

/** Canvas text must use a measured fixed-pitch face, even when the surrounding
 * theme uses a proportional UI font (notably Luna). Keep zoom and fit independent. */
export function terminalTypography(preset: string, appearance: string) {
  const name = Object.hasOwn(THEMES, preset) ? preset : appearance;
  const modern = "'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, monospace";
  const humanist = "'SF Mono', 'Source Code Pro', Menlo, Consolas, monospace";
  switch (name) {
    case 'windows-xp':
      return { fontFamily: "Consolas, 'Lucida Console', Monaco, Menlo, monospace", lineHeight: 1.25 };
    case 'cassette':
    case 'classic-mono':
      return { fontFamily: "'Courier Prime', 'Courier New', Courier, monospace", lineHeight: 1.25 };
    case 'blueprint':
    case 'cyberpunk':
      return { fontFamily: "'IBM Plex Mono', 'Cascadia Mono', Monaco, Consolas, monospace", lineHeight: 1.2 };
    case 'warm':
    case 'blonde':
    case 'solarized':
    case 'solarized-dark':
      return { fontFamily: "'Source Code Pro', 'DejaVu Sans Mono', Menlo, Consolas, monospace", lineHeight: 1.3 };
    case 'nord':
    case 'aurora-glass':
    case 'light':
    case 'github-dark':
      return { fontFamily: humanist, lineHeight: 1.25 };
    default:
      return { fontFamily: modern, lineHeight: 1.2 };
  }
}
