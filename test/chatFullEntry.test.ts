// A reply longer than a chat page carries (Dec 16 2026): read whole, on request, by its entry key.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFullAssistantEntry } from '../server/chat/fullEntry.js';
import { readClaudeChatPage } from '../server/chat/claudeTranscript.js';
import { readCodexChatPage } from '../server/chat/codexTranscript.js';
import { claude, codex, tempDir, writeJsonl } from './chatFixtures.js';
import { TEXT_CAP } from '../server/chat/chatEntries.js';

const long = '服务端统一管理发言顺序。'.repeat(3000); // 36 000 characters, past the 16K a page carries

const file = (records: unknown[]): string => writeJsonl(join(tempDir('aasc-full-'), 't.jsonl'), records);

describe('readFullAssistantEntry', () => {
  it('gives a Claude reply whole that the page cut, by the key the page gave it', async () => {
    const path = file([claude.user('plan it'), claude.assistant([claude.text('short'), claude.text(long)])]);
    const page = await readClaudeChatPage(path);
    const cut = page.entries.find((e) => e.kind === 'assistant' && e.truncated);
    expect(cut && cut.kind === 'assistant' ? cut.text.length : 0).toBe(TEXT_CAP);
    const whole = await readFullAssistantEntry(path, 'claude', cut!.key);
    expect(whole).toEqual({ text: long });
  });

  it('does the same for a Codex reply', async () => {
    const path = file([codex.assistant(long)]);
    const page = await readCodexChatPage(path);
    const cut = page.entries.find((e) => e.kind === 'assistant' && e.truncated);
    expect(cut).toBeDefined();
    expect(await readFullAssistantEntry(path, 'codex', cut!.key)).toEqual({ text: long });
  });

  it('answers null for a key that is not an assistant reply, not a line start, or not a key', async () => {
    const path = file([claude.user('a secret prompt'), claude.assistant('ok')]);
    const page = await readClaudeChatPage(path);
    const user = page.entries.find((e) => e.kind === 'user')!;
    expect(await readFullAssistantEntry(path, 'claude', user.key)).toBeNull();
    const reply = page.entries.find((e) => e.kind === 'assistant')!;
    const [offset] = reply.key.split(':');
    expect(await readFullAssistantEntry(path, 'claude', `${Number(offset) + 3}:0`)).toBeNull();
    expect(await readFullAssistantEntry(path, 'claude', `${offset}:9`)).toBeNull();
    expect(await readFullAssistantEntry(path, 'claude', 'nope')).toBeNull();
    expect(await readFullAssistantEntry(path, 'claude', '999999:0')).toBeNull();
  });
});
