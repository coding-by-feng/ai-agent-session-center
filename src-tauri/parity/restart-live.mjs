// Restart live, run twice by restart-live.sh around a quit and a start of the front door ($RUST). STEP=1 makes a hook
// card (a living pid) and two terminal cards and prints what step 2 needs; STEP=2 checks what came back.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const { RUST, DATA, MQ, HOME_DIR, STEP } = process.env;
const { WebSocket } = await import(process.env.WS);
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (method, path, body, client) => fetch(`${RUST}${path}`, { method, headers: { 'content-type': 'application/json', ...(client ? { 'x-aasc-client-id': client } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text() }));
const json = (r) => { try { return JSON.parse(r.text); } catch { return {}; } };
const until = async (what, test, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await tick(150); } };
const cards = async () => { const s = json(await send('GET', '/api/sessions')); return Array.isArray(s) ? s : Object.values(s.sessions ?? s); };
let bad = 0, checks = 0;
const must = (what, ok, seen) => { checks++; if (!ok) { bad++; console.error(`NOT REACHED: ${what}${seen === undefined ? '' : ` (${JSON.stringify(seen).slice(0, 400)})`}`); } else if (process.env.SHOW) console.error(`ok: ${what}`); };
const SID = '0a1b2c3d-0000-4000-8000-0000000000a1';
const hook = (pid, o) => ({ session_id: SID, claude_pid: pid, cwd: '/p/one', tty_path: '/dev/ttys91', cli_source: 'claude', transcript_path: '', hook_sent_at: Date.now(), ...o });
const screens = join(DATA, 'liteplus-scrollback');
try {
  if (STEP === 'down') {
    const { pid } = JSON.parse(readFileSync(0, 'utf8'));
    appendFileSync(MQ, `${JSON.stringify(hook(pid, { hook_event_name: 'SessionStart', source: 'startup' }))}\n`);
  } else if (STEP === '1') {
    const agent = spawn('sleep', ['600'], { stdio: 'ignore', detached: true }); agent.unref();
    appendFileSync(join(DATA, '..', 'agents'), `${agent.pid}\n`);
    for (const o of [{ hook_event_name: 'SessionStart', source: 'startup' }, { hook_event_name: 'UserPromptSubmit', prompt: 'hi' }]) await send('POST', '/api/hooks', hook(agent.pid, o));
    await until('the hook card', async () => (await cards()).some((c) => c.sessionId === SID && c.status === 'prompting'));
    const ws = new WebSocket(`${RUST.replace('http', 'ws')}/?clientId=restart-live&label=live`);
    const out = new Map();
    ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.type === 'terminal_output') out.set(m.terminalId, (out.get(m.terminalId) ?? '') + Buffer.from(m.data ?? '', 'base64').toString('utf8')); });
    await new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); });
    const terms = [];
    for (const title of ['kept', 'closed']) {
      const r = await send('POST', '/api/terminals', { workingDir: join(HOME_DIR), forceNew: true, command: 'claude', sessionTitle: title });
      const t = json(r).terminalId; must(`launch ${title}`, r.status === 200 && t, r);
      ws.send(JSON.stringify({ type: 'terminal_subscribe', terminalId: t }));
      ws.send(JSON.stringify({ type: 'terminal_input', terminalId: t, data: `echo RESTART-MARK-${title}\r` }));
      await until(`${title} printed`, () => (out.get(t) ?? '').length > 0);
      const card = await until(`${title} card`, async () => (await cards()).find((c) => c.terminalId === t));
      terms.push({ title, terminalId: t, sessionId: card.sessionId });
    }
    ws.close();
    // The stub agent's own hooks re-key each card: read their ids once they settle.
    for (const t of terms) t.sessionId = (await until(`${t.title} re-keyed`, async () => (await cards()).find((c) => c.terminalId === t.terminalId && c.sessionId !== t.terminalId), 45000)).sessionId;
    // A periodic save lands within 10 s.
    await until('a periodic save', () => existsSync(join(DATA, 'liteplus-sessions.json')) && terms.every((t) => readFileSync(join(DATA, 'liteplus-sessions.json'), 'utf8').includes(t.sessionId)), 25000);
    console.log(JSON.stringify({ pid: agent.pid, terms }));
  } else {
    const { pid, terms } = JSON.parse(readFileSync(0, 'utf8'));
    const [kept, closed] = terms;
    // Saved at the quit: the cards and both screens.
    const file = JSON.parse(readFileSync(join(DATA, 'liteplus-sessions.json'), 'utf8'));
    must('the quit saved every card', [SID, kept.sessionId, closed.sessionId].every((id) => file.sessions[id]), Object.keys(file.sessions));
    for (const t of terms) must(`the quit saved ${t.title}'s screen`, existsSync(join(screens, `${t.sessionId}.bin`)));
    const after = await cards();
    const a = after.find((c) => c.sessionId === SID);
    // As in Node, only a dashboard terminal's card (source ssh) comes back; a hook-only card does not.
    // (Its id is back only because the hook queued while down made a new card, with no restart mark.)
    must('the hook-only card stayed in the file but was not restored', file.sessions[SID] && !a?.events?.some((e) => e.type === 'ServerRestart'), a?.events);
    const k = after.find((c) => c.sessionId === kept.sessionId);
    must('a terminal card came back idle with its terminal gone', k && k.terminalId === null && k.lastTerminalId === kept.terminalId && k.status === 'idle' && k.events?.some((e) => e.type === 'ServerRestart'), k);
    // A hook written to the queue while the server was down (STEP=down) is read after the start: the reader resumed
    // at the saved offset, not at the file's end.
    must('the saved offset is where the down hook begins', file.mqOffset === readFileSync(MQ, 'utf8').lastIndexOf('{'), [file.mqOffset]);
    await until('the queued SessionStart', async () => (await cards()).some((c) => c.sessionId === SID));
    must('the queued SessionStart was read', true);
    // A closed card's screen goes with it.
    const del = await send('DELETE', `/api/sessions/${closed.sessionId}`);
    must('closed', del.status === 200, del);
    must('the closed card\'s screen is gone', !existsSync(join(screens, `${closed.sessionId}.bin`)));
    // The restore's clear hands the saved screen out once, under its card's id.
    const claim = json(await send('POST', '/api/workspace/restore-claim', {}, 'restart-live'));
    must('restore claim', claim.granted, claim);
    const cleared = json(await send('POST', '/api/sessions/clear-all', { suppressBroadcast: true }, 'restart-live'));
    const got = (cleared.savedOutputs ?? []).find((o) => o.sessionId === kept.sessionId);
    must('the restore got the saved screen', got && Buffer.from(got.data, 'base64').toString('utf8').includes('RESTART-MARK-kept') && got.key === `kept\0${HOME_DIR}`, cleared);
    must('and only once', !existsSync(join(screens, `${kept.sessionId}.bin`)));
  }
} catch (e) { bad++; console.error(`NOT REACHED: ${e.message}`); }
console.error(bad ? `step ${STEP}: ${bad} of ${checks} DIFFER` : `step ${STEP}: ${checks} match`);
process.exit(bad ? 1 : 0);
