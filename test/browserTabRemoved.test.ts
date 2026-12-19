// browserTabRemoved.test.ts — the session BROWSER tab (each session's own browser, its pop-out, AI tab names and the
// 16 browser_* MCP tools) was removed on Dec 18 2026. This fails if its modules, IPC channels, tools or <webview>
// windows come back. Web links open the person's own browser again.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { allTools } from '../server/mcp/registry.js';
import { ALL_TOOLSETS } from '../server/mcp/types.js';

const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the session BROWSER tab stays removed', () => {
  const code = ['server', 'src', 'electron'].flatMap((d) => sources(join(ROOT, d))).map((p) => [p.replace(`${ROOT}/`, ''), readFileSync(p, 'utf8')] as const);

  it('its modules are gone', () => {
    for (const gone of [
      'electron/browserInstances.ts', 'electron/browserKeys.ts', 'electron/browserPageScripts.ts', 'electron/browserPane.ts',
      'electron/browserPanePolicy.ts', 'electron/browserTabsModel.ts', 'server/browserControl.ts', 'server/browserNaming.ts',
      'server/browserTabNames.ts', 'server/mcp/tools/browser.ts', 'src/components/session/BrowserTab.tsx',
      'src/components/session/BrowserTabNative.tsx', 'src/lib/browserOverlay.ts', 'src/lib/browserUrl.ts',
      'src/styles/modules/BrowserTab.module.css', 'src/types/webview.d.ts',
    ]) {
      expect(existsSync(join(ROOT, gone)), gone).toBe(false);
    }
  });

  it('no code names its modules, IPC channels or <webview> windows', () => {
    const re = /browserInstances|browserTabsModel|browserPane|browserControl|browserNaming|browserTabNames|browserOverlay|lib\/browserUrl|BrowserTabNative|browserTabs:|window:open-browser|openBrowserWindow|webviewTag: true|<webview/;
    expect(code.filter(([, text]) => re.test(text)).map(([p]) => p)).toEqual([]);
  });

  it('no session panel tab is called BROWSER', () => {
    const tabs = readFileSync(join(ROOT, 'src/components/session/DetailTabs.tsx'), 'utf8');
    expect(tabs).not.toMatch(/id: 'browser'|label: 'BROWSER'/);
  });

  it('no MCP tool or toolset drives a browser', () => {
    expect(ALL_TOOLSETS as readonly string[]).not.toContain('browser');
    expect(allTools().map((t) => t.name).filter((n) => n.startsWith('browser_'))).toEqual([]);
  });
});
