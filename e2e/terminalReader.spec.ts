// e2e/terminalReader.spec.ts — the terminal's Formatted view (TerminalReader), Dec 5 2026.
//
// Runs only against a SCRATCH server: it starts a shell terminal, links a fake Claude session to it
// through /api/hooks, and writes that session's transcript into the server's own HOME. Set
// AASC_E2E_HOME to the scratch server's HOME (the folder it reads ~/.claude/projects from) and
// AASC_E2E_WORK to a scratch folder the shell may write files in. Without both, every test skips, so
// a plain `npm run test:e2e` against a real AASC on :3333 never touches it.
//
// Nothing here may reach a real process: kill, close and terminate requests are aborted in the page.
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';

const HOME = process.env.AASC_E2E_HOME ?? '';
const WORK = process.env.AASC_E2E_WORK ?? '';

const ANSWER = `## Release plan

Here is what changes:

- **Server**: one-command setup
- **Client**: \`aasc remote setup\`

\`\`\`bash
aasc remote setup you@host
\`\`\`

| Step | Where it runs | What it checks before it continues |
|---|---|---|
| Preflight | the remote machine | Linux x64, Node 22, jq and a systemd user session before anything is downloaded |
| Install | the remote machine | SHA-256 of the downloaded tarball against the checksum file published beside it |
| Add | this computer | the SSH owner token, read over a Unix-socket tunnel with no open port |

Reply \`proceed\` to continue. NEEDLEWORD appears once here.`;

interface Fixture { sessionId: string; terminalId: string; dir: string; keys: string }

/**
 * Stands in for the agent CLI in the terminal (a `node` process, which the server accepts as an agent in
 * front): raw mode, logs every byte it receives (keys.log) and echoes them. The tests read what the dashboard really sent to the PTY, not what a shell
 * made of it (a shell's line editor reacts to the Claude-only input handling).
 */
const FAKE_CLI = `const fs = require('fs');
const log = fs.openSync(process.argv[2], 'a');
process.stdin.setRawMode(true);
process.stdout.write('fake agent ready\\r\\n> ');
process.stdin.on('data', (b) => {
  fs.writeSync(log, b);
  if (b.includes(3) || b.includes(4)) process.exit(0);
  process.stdout.write(b.toString('latin1').replace(/\\r/g, '\\r\\n> '));
});
`;

/** A shell terminal with a Claude session linked to it, whose transcript holds ANSWER. */
async function makeSession(request: APIRequestContext): Promise<Fixture> {
  const sessionId = `e2e-reader-${Date.now()}`;
  // Its own folder: the server reuses a terminal already open on the same folder.
  const work = join(WORK, sessionId);
  mkdirSync(work, { recursive: true });
  const cli = join(WORK, 'fake-cli.cjs');
  writeFileSync(cli, FAKE_CLI);
  const keys = join(work, 'keys.log');
  writeFileSync(keys, '');
  const res = await request.post('/api/terminals', { data: { host: 'localhost', workingDir: work, command: `node ${cli} ${keys}` } });
  expect(res.ok()).toBeTruthy();
  const { terminalId } = (await res.json()) as { terminalId: string };
  const dir = join(HOME, '.claude', 'projects', '-e2e-work');
  mkdirSync(dir, { recursive: true });
  const transcript = join(dir, `${sessionId}.jsonl`);
  const rows = [
    { type: 'user', uuid: 'u1', timestamp: new Date(Date.now() - 6000).toISOString(), sessionId, message: { role: 'user', content: 'plan the release' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: new Date(Date.now() - 1000).toISOString(), sessionId, message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: ANSWER }] } },
  ];
  writeFileSync(transcript, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    const hook = await request.post('/api/hooks', {
      data: { session_id: sessionId, hook_event_name: event, cwd: work, transcript_path: transcript, agent_terminal_id: terminalId, cli_source: 'claude', prompt: 'plan the release' },
    });
    expect(hook.ok()).toBeTruthy();
  }
  return { sessionId, terminalId, dir: work, keys };
}

async function hook(request: APIRequestContext, f: Fixture, event: string, extra: Record<string, unknown> = {}): Promise<void> {
  const res = await request.post('/api/hooks', { data: { session_id: f.sessionId, hook_event_name: event, cwd: f.dir, agent_terminal_id: f.terminalId, cli_source: 'claude', ...extra } });
  expect(res.ok()).toBeTruthy();
}

const moreButton = (page: Page) => page.getByRole('button', { name: 'More terminal actions' });

/** The Formatted view's item in the terminal's More menu: it names what it does next, so it says whether the view is open. */
async function toggleReader(page: Page): Promise<void> {
  await moreButton(page).click();
  await page.getByRole('menuitem', { name: /^(Formatted view|Back to the terminal)$/ }).click();
}

async function expectReaderClosed(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Release plan' })).toBeHidden();
}

async function openTerminal(page: Page, f: Fixture): Promise<void> {
  await page.route(/\/(kill|close|terminate)(\b|$)/, (r) => r.abort());
  await page.goto('/');
  const card = page.locator(`[data-session-id="${f.sessionId}"]`).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
  await expect(moreButton(page)).toBeVisible({ timeout: 10_000 });
}

async function openReader(page: Page): Promise<void> {
  const heading = page.getByRole('heading', { name: 'Release plan' });
  if (!(await heading.isVisible())) {
    await moreButton(page).click();
    const open = page.getByRole('menuitem', { name: 'Formatted view' });
    if (await open.isVisible()) await open.click();
    else await page.keyboard.press('Escape');
  }
  await expect(page.getByRole('heading', { name: 'Release plan' })).toBeVisible({ timeout: 10_000 });
}

/** What the terminal's program has received so far. */
const received = (f: Fixture): string => (existsSync(f.keys) ? readFileSync(f.keys, 'latin1') : '');

/** Waits until the terminal's program has received `text` (and, with `enter`, a CR after it). */
async function terminalGot(f: Fixture, text: string, enter = false): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const got = received(f);
    const at = got.indexOf(text);
    if (at >= 0 && (!enter || got.slice(at + text.length).includes('\r'))) return got;
    await new Promise((r) => setTimeout(r, 250));
  }
  return received(f);
}

test.describe('Formatted view', () => {
  test.skip(!HOME || !WORK, 'needs a scratch server: set AASC_E2E_HOME and AASC_E2E_WORK');

  let f: Fixture;
  test.beforeEach(async ({ request }) => {
    f = await makeSession(request);
  });

  for (const width of [1440, 900]) {
    test(`renders the answer's Markdown edge to edge at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openTerminal(page, f);
      await openReader(page);
      const reader = page.locator('[data-testid="composer"]').locator('xpath=ancestor::*[contains(@class,"reader")][1]');
      const box = await reader.boundingBox();
      const composer = await page.getByTestId('composer').boundingBox();
      expect(box && composer).toBeTruthy();
      // 16px gutter each side (plus the composer's own 1px border), no centred column with empty sides.
      expect(composer!.x - box!.x).toBeLessThanOrEqual(18);
      expect(box!.x + box!.width - (composer!.x + composer!.width)).toBeLessThanOrEqual(18);
      // Markdown: list items, inline and block code, a table.
      await expect(page.getByText('one-command setup')).toBeVisible();
      await expect(page.locator('pre code', { hasText: 'aasc remote setup you@host' })).toBeVisible();
      const table = page.locator('table', { hasText: 'Preflight' });
      await expect(table).toBeVisible();
      // A table a little wider than the panel narrows its columns instead of hiding the last one.
      const fits = await table.evaluate((t) => {
        const scroller = t.parentElement as HTMLElement;
        return { table: t.getBoundingClientRect().right, holder: scroller.getBoundingClientRect().right, scrolls: scroller.scrollWidth > scroller.clientWidth + 1 };
      });
      expect(fits.scrolls, JSON.stringify(fits)).toBe(false);
      await expect(page.getByRole('cell', { name: /open port/ })).toBeInViewport();
    });
  }

  test('🔍 searches the chat while the view is up', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await page.getByRole('button', { name: 'Find in terminal' }).click();
    const field = page.getByRole('searchbox', { name: /Search this chat/ }).or(page.getByLabel(/Search this chat/));
    await expect(field.first()).toBeVisible();
    await field.first().fill('NEEDLEWORD');
    // Typing counts and lights the matches; Enter steps to the first one (the phone's design: 0/1, then 1/1).
    await expect(page.getByLabel('0 of 1')).toBeVisible();
    await field.first().press('Enter');
    await expect(page.getByLabel('1 of 1')).toBeVisible();
    await field.first().fill('no-such-word-zz');
    await expect(page.getByText('None')).toBeVisible();
  });

  test('Copy puts the answer on the clipboard', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await page.getByRole('button', { name: /^Copy/ }).last().click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('Release plan');
    expect(copied).toContain('NEEDLEWORD');
  });

  test('the composer sends to the terminal, once', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await page.getByTestId('composer-input').fill('SENT-FROM-COMPOSER');
    await page.getByTestId('composer-send').click();
    const got = await terminalGot(f, 'SENT-FROM-COMPOSER', true);
    expect(got).toContain('SENT-FROM-COMPOSER');
    expect(got.split('SENT-FROM-COMPOSER').length - 1, 'sent exactly once').toBe(1);
    await expect(page.getByTestId('composer-input')).toHaveValue('');
  });

  test('while the agent works, Q adds to the queue and types nothing', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await hook(request, f, 'UserPromptSubmit', { prompt: 'keep going' });
    await hook(request, f, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/tmp/x' } });
    await page.getByTestId('composer-input').fill('QUEUED-WHILE-WORKING');
    await page.getByTestId('composer-queue').click();
    await expect(page.getByText(/QUEUE\s*\(1 active/)).toBeVisible({ timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 1500));
    expect(received(f), 'a queued prompt must not reach the terminal while the agent works').not.toContain('QUEUED-WHILE-WORKING');
  });

  test('the waiting card shows the request, and Deny answers it', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await hook(request, f, 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: `toolu_${Date.now()}` });
    await expect(page.getByText('npm run build')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Allow once' })).toBeVisible();
    const answer = page.waitForRequest((r) => r.method() === 'POST' && /\/answer/.test(r.url()));
    await page.getByRole('button', { name: 'Deny', exact: true }).first().click();
    await answer;
  });

  test('typing on the chat goes to the live terminal', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await page.getByRole('heading', { name: 'Release plan' }).click();
    await page.keyboard.type('typed-through');
    await expectReaderClosed(page);
    // Every key reaches the terminal, the first one (which closed the view) included, once each.
    const got = await terminalGot(f, 'typed-through');
    expect(got).toContain('typed-through');
    expect(got.split('typed-through').length - 1).toBe(1);
  });

  test('turning the view off gives the terminal its typing back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await toggleReader(page);
    await expectReaderClosed(page);
    await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
    await page.keyboard.type('after-toggle-off');
    await page.keyboard.press('Enter');
    const got = await terminalGot(f, 'after-toggle-off', true);
    expect(got).toContain('after-toggle-off');
    expect(got.split('after-toggle-off').length - 1).toBe(1);
  });

  test('the view stays off after a reload once turned off', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTerminal(page, f);
    await openReader(page);
    await toggleReader(page);
    await page.reload();
    const card = page.locator(`[data-session-id="${f.sessionId}"]`).first();
    await card.click();
    await expectReaderClosed(page);
  });

  // Dec 8 2026: the sheets opened UNDER the session panel (their z-index token was 40 on <body>, the panel is 100),
  // so ＋ / @, the model chip and the rest looked dead. Each must open on top and close with Escape.
  test('the composer\'s ＋ / @ and model sheets open on top, and Stop writes Esc', async ({ page, request }) => {
    await openTerminal(page, f);
    await openReader(page);
    await hook(request, f, 'UserPromptSubmit', { prompt: 'go' });
    for (const name of ['Add a photo or video, saved prompt, command or file', 'Commands and skills', 'Mention a file', /^Model .*: change$/]) {
      await page.getByRole('button', { name, exact: typeof name === 'string' }).click();
      const sheet = page.getByRole('dialog').last();
      await expect(sheet).toBeVisible();
      // Measured once its rise animation is over, or the box is where it slid from.
      await sheet.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((x) => x.finished)));
      const box = await sheet.boundingBox();
      const onTop = await page.evaluate(([x, y]) => {
        const sheets = document.querySelectorAll('[role="dialog"]');
        return !!sheets[sheets.length - 1]?.contains(document.elementFromPoint(x, y));
      }, [box!.x + box!.width / 2, box!.y + Math.min(box!.height / 2, 120)]);
      expect(onTop, `${String(name)}: its sheet is painted on top`).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Stop the agent (Esc)' }).click();
    expect(await terminalGot(f, '\x1b')).toContain('\x1b');
  });
});
