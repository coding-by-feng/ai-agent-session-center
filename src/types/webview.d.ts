// webview.d.ts — the part of Electron's <webview> the session BROWSER tab calls (Dec 8 2026). React's own types
// already know the element; Electron defines it only in windows with `webviewTag: true` (electron/main.ts), and
// browserPane.ts hardens every one.
export interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>;
  reload(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
}
