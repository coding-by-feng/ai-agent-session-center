/**
 * The feature-docs Stop hook (.claude/hooks/feature-docs-autoupdate.py) asks once per edit,
 * not once per stop (Nov 28 2026: one session got the same 15-file ask after 39 stops in a row,
 * because the list only reset when /update-feature-docs ran).
 *
 * Runs the real script against a throwaway project + fake transcript; touches nothing real.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HOOK = resolve(__dirname, '../.claude/hooks/feature-docs-autoupdate.py');
const MARKER = 'Automatic feature-doc update: .claude/hooks/feature-docs-autoupdate.py, asked once per stop.';

let root: string;

function edit(rel: string): object {
  return { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', input: { file_path: join(root, rel) } }] } };
}

function bashEdit(rel: string): object {
  return { type: 'user', toolUseResult: { bashEditDiff: { files: [{ filePath: join(root, rel) }] } } };
}

/** How Claude Code records a Stop hook's block in the transcript (shape seen Nov 28 2026). */
function hookAsked(): object {
  return {
    type: 'attachment',
    attachment: {
      type: 'hook_blocking_error',
      hookName: 'Stop',
      hookEvent: 'Stop',
      blockingError: { blockingError: `Feature docs are behind for 1 source file(s) this session changed:\n- server/a.ts -> a.md\n\n(${MARKER})` },
    },
  };
}

/** Claude quoting the hook's reason in its own tool call must not count as the hook asking. */
function quotedInToolCall(): object {
  return { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'rar', args: `the hook says (${MARKER})` } }] } };
}

function runHook(lines: object[]): string {
  const transcript = join(root, 'transcript.jsonl');
  writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = spawnSync('python3', [HOOK], {
    input: JSON.stringify({ transcript_path: transcript, cwd: root, stop_hook_active: false }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: 'utf-8',
  });
  return r.stdout.trim();
}

function listed(out: string): string[] {
  if (!out) return [];
  const reason: string = JSON.parse(out).reason;
  return [...reason.matchAll(/^- (server\/\S+)/gm)].map((m) => m[1]);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'fdhook-')));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'server'));
  mkdirSync(join(root, 'docs', 'feature'), { recursive: true });
  writeFileSync(join(root, 'server', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, 'server', 'b.ts'), 'export const b = 1;\n');
  // Stale hashes: both files are "behind" their docs.
  writeFileSync(
    join(root, 'docs', 'feature', '.manifest.json'),
    JSON.stringify({ features: [{ doc: 'a.md', sources: ['server/a.ts', 'server/b.ts'], source_hashes: { 'server/a.ts': 'old', 'server/b.ts': 'old' } }] }),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('feature-docs-autoupdate Stop hook', () => {
  it('asks about a source file this session edited', () => {
    const out = runHook([edit('server/a.ts')]);
    expect(JSON.parse(out).decision).toBe('block');
    expect(listed(out)).toEqual(['server/a.ts']);
  });

  it('counts files a Bash command changed', () => {
    expect(listed(runHook([bashEdit('server/b.ts')]))).toEqual(['server/b.ts']);
  });

  it('stays silent once it has already asked about those edits', () => {
    expect(runHook([edit('server/a.ts'), hookAsked()])).toBe('');
  });

  it('asks again only about edits made after its last ask', () => {
    expect(listed(runHook([edit('server/a.ts'), hookAsked(), bashEdit('server/b.ts')]))).toEqual(['server/b.ts']);
  });

  it('does not treat a quoted reason in a tool call as an ask', () => {
    expect(listed(runHook([edit('server/a.ts'), quotedInToolCall()]))).toEqual(['server/a.ts']);
  });

  it('still resets after /update-feature-docs runs', () => {
    const ran = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'update-feature-docs' } }] } };
    expect(runHook([edit('server/a.ts'), ran])).toBe('');
  });

  it('keeps the reason text and the reset check in step (one MARKER)', () => {
    const reason: string = JSON.parse(runHook([edit('server/a.ts')])).reason;
    expect(reason).toContain(MARKER);
  });
});
