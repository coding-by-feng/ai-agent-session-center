// The fake Claude of readers-live: an input box at the bottom of the screen. What it is sent goes into the box
// (an Enter empties it, Ctrl+U clears it); a file `say` in its folder is printed as it is, `mode` changes the box.
import { existsSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
const out = (t) => process.stdout.write(t);
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim() : '');
let box = '', images = 4;
process.stdin.setRawMode?.(true);
const draw = () => {
  const mode = read('mode'), cols = process.stdout.columns ?? 120, rule = '─'.repeat(cols - 1);
  const shown = box.replace(/\/\S+?\.(?:png|jpe?g|gif|webp)/g, () => `[Image #${++images}]`); images = 4;
  const rows = []; for (let t = shown; t || !rows.length; t = t.slice(cols - 5)) rows.push(t.slice(0, cols - 5));
  out('\x1b[2J\x1b[H');
  if (mode === 'dialog') { out(`Do you want to proceed?\r\n${rule}\r\n❯ 1. Yes\r\n  2. No\r\n`); return; }
  if (mode === 'none') { out('$ '); return; }
  out(`Claude Code\r\n\r\n${'─'.repeat(60)} my session ─\r\n❯ ${mode === 'hint' ? '\x1b[2mTry "fix it"\x1b[22m' : rows.join('\r\n  ')}\r\n${rule}\r\n  \x1b[2m⏸ manual mode on\x1b[22m\r\n`);
};
process.stdin.on('data', (b) => {
  let t = b.toString();
  const mode = read('mode');
  if (t.includes('\x15')) { if (mode === 'stuck') box = box.slice(0, -1); else box = ''; t = t.replaceAll('\x15', ''); }
  t = t.replace(/\x1b\[20[01]~/g, '');
  if (t.includes('\x04')) process.exit(0);
  box = t.includes('\r') ? '' : box + t.replace(/\x1b\[[<\d;]*[A-Za-z]/g, '');
  draw();
});
setInterval(() => { if (!existsSync('say')) return; renameSync('say', 'saying'); const t = readFileSync('saying', 'utf8'); unlinkSync('saying'); if (t === 'DRAW') draw(); else for (const part of t.split('\x00')) out(part); }, 30);
draw();
