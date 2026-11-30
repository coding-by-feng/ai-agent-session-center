// Compares the hook tables of two sessions.db files (Node's and the Rust front door's) row by row,
// in insert order. Row ids and times are masked: each server stamps its own Date.now.
import { execFileSync } from 'node:child_process';
const [a, b] = process.argv.slice(2);
const TABLES = {
  sessions: 'id, project_path, project_name, title, model, status, source, label, summary, remark, team_id, team_role, character_model, accent_color, started_at IS NULL, ended_at IS NULL, last_activity_at IS NULL, total_prompts, total_tool_calls, archived, remote_visible, ai_popup_enabled',
  prompts: 'session_id, text, typeof(timestamp)',
  responses: 'session_id, text_excerpt, typeof(timestamp)',
  tool_calls: 'session_id, tool_name, tool_input_summary, typeof(timestamp)',
  events: 'session_id, event_type, detail, typeof(timestamp)',
  // Made on the first daily-review read; a table only one side has is a difference.
  daily_reviews: 'day, summary, model, prompt_count, session_count, fingerprint, generated_at',
};
const OPTIONAL = new Set(['daily_reviews']);
const dumpRaw = (file, table) => execFileSync('sqlite3', ['-json', `file:${file}?mode=ro`, `SELECT ${TABLES[table]} FROM ${table} ORDER BY rowid`], { maxBuffer: 2 ** 30 }).toString().trim() || '[]';
const dump = (file, table) => {
  try { return dumpRaw(file, table); } catch (err) { if (OPTIONAL.has(table)) return '["(no table)"]'; throw err; }
};
let bad = 0;
for (const t of Object.keys(TABLES)) {
  const [x, y] = [JSON.parse(dump(a, t)), JSON.parse(dump(b, t))];
  const i = x.findIndex((r, k) => JSON.stringify(r) !== JSON.stringify(y[k]));
  const same = x.length === y.length && i < 0;
  if (!same) bad++;
  console.log(`${t}: ${x.length} vs ${y.length} rows ${same ? 'same' : `DIFFER at row ${i < 0 ? Math.min(x.length, y.length) : i}`}`);
  if (!same && i >= 0) console.log(`  node: ${JSON.stringify(x[i]).slice(0, 300)}\n  rust: ${JSON.stringify(y[i]).slice(0, 300)}`);
}
process.exit(bad ? 1 : 0);
