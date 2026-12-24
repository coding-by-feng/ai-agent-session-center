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
  daily_reviews: 'day, summary, model, prompt_count, session_count, fingerprint, generated_at',
};
const dump = (file, table) => execFileSync('sqlite3', ['-json', `file:${file}?mode=ro`, `SELECT ${TABLES[table]} FROM ${table} ORDER BY rowid`], { maxBuffer: 2 ** 30 }).toString().trim() || '[]';
// LABEL_IDS=1: session ids (uuids, term-* ids) become labels by first appearance in each file, for
// runs whose ids are random (the terminal scenario).
const labeller = () => { const m = new Map(); return (r) => JSON.parse(JSON.stringify(r).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|term-\d+-[a-z0-9]+/g, (t) => (m.has(t) || m.set(t, `<${m.size + 1}>`), m.get(t))).replace(/Resumed from ([0-9a-f]{8})/g, (all, head) => `Resumed from ${[...m].find(([k]) => k.startsWith(head))?.[1] ?? (m.set(head, `<${m.size + 1}>`), m.get(head))}`)); };
const [la, lb] = [labeller(), labeller()];
let bad = 0;
for (const t of Object.keys(TABLES)) {
  const [x, y] = [JSON.parse(dump(a, t)), JSON.parse(dump(b, t))].map((rows, k) => process.env.LABEL_IDS === '1' ? rows.map(k ? lb : la) : rows);
  const i = x.findIndex((r, k) => JSON.stringify(r) !== JSON.stringify(y[k]));
  const same = x.length === y.length && i < 0;
  if (!same) bad++;
  console.log(`${t}: ${x.length} vs ${y.length} rows ${same ? 'same' : `DIFFER at row ${i < 0 ? Math.min(x.length, y.length) : i}`}`);
  if (!same && i >= 0) console.log(`  node: ${JSON.stringify(x[i]).slice(0, 300)}\n  rust: ${JSON.stringify(y[i]).slice(0, 300)}`);
}
process.exit(bad ? 1 : 0);
