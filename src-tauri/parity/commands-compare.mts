// Node's command list, command use counts and known projects (server/commandIndex.ts, commandUsage.ts,
// knownProjects.ts) against liteplus-server's (examples/commands_replay), over random folder trees with a
// scratch HOME. Run through offline-compare.sh.
import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const [bin, countArg, seedArg, repo, dir, known] = process.argv.slice(2);
const N = Number(countArg ?? 20000);
let seed = Number(seedArg ?? 1);
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T,>(a: readonly T[]): T => a[int(a.length)];
const chance = (p: number) => rnd() < p;
const home = join(dir, 'home');
if (process.env.HOME !== home) throw new Error('HOME is not the scratch one');
const C = await import(join(repo, 'server/commandIndex.ts'));
const U = await import(join(repo, 'server/commandUsage.ts'));
const K = await import(join(repo, 'server/knownProjects.ts'));

const NAMES = ['review', 'raab', 'plan', 'krt-work', 'commit', 'x.y', 'é', '中文', '1st', 'README', '_shared', '.system', '.hidden', 'a b', '__proto__', 'constructor', 'compact', '0', '10', 'ship'];
const KEYS = ['name', 'description', 'description', 'desc-2', 'x_y', 'Name', '1a', '__proto__', 'allowed-tools', ''];
const VALUES = ['Does a thing', '"quoted"', "'one'", '"', "''", '"mixed\'', '>', '|', '>-', '|+2', '|2+', '>22', '>0', '|1', '|--', '> # note', '>#x', '>\t#', '> x', '| ', '', '  padded  ', 'a: b', 'x'.repeat(260), '中'.repeat(250), 'a b', ' b', 'tail  ', 'r\rx', '😀'.repeat(121), '`a` *b* _c_', '"ab'];
const LINES = ['', ' ', '# Title', '  # in', '*Bold* `x` _y_', 'plain text', '\tplain', ' more', '  and more ', 'no colon', '---', '--- ', '----', 'key : v', '-a: b', ' # t', '﻿text', 'y'.repeat(210), '😀'.repeat(101)];
const eol = () => pick(['\n', '\n', '\n', '\r\n', '\r\r\n']);
const doc = () => {
  const line = () => chance(0.65) ? `${pick(KEYS)}:${pick([' ', ' ', '', '\t', ' ', '  '])}${pick(VALUES)}` : pick(LINES);
  const some = (n: number, f: () => string) => Array.from({ length: int(n) }, () => f() + eol()).join('');
  const end = pick(['---', '---', '---', '---\n', '---\r\n', '----', '', '---x\n']);
  return `${pick(['---\n', '---\n', '---\n', '---\r\n', '--- \n', '---', '﻿---\n', '', '--'])}${some(7, line)}${end}${some(4, () => pick(LINES))}`;
};
const makeDir = (at: string) => { try { mkdirSync(at, { recursive: true }); } catch { /* a file of that name */ } };
const lock = (file: string) => { try { if (lstatSync(file).isFile()) chmodSync(file, 0); } catch { /* not made */ } };
const put = (file: string, text: string | Buffer) => { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); } catch { /* taken */ } };
const some = (n: number, f: () => void) => { for (let i = int(n); i > 0; i--) f(); };
const commands = (at: string) => some(5, () => {
  const k = rnd(), file = join(at, `${pick(NAMES)}${pick(['.md', '.md', '.md', '.MD', '.txt', ''])}`);
  if (k < 0.04) makeDir(file);
  else if (k < 0.08) put(join(at, '.md'), doc());
  else if (k < 0.12) { put(file, 'secret'); lock(file); }
  else if (k < 0.16) put(file, Buffer.from([0x23, 0xff, 0x0a, 0xe4, 0xb8, 0x41, 0xc3]));
  else if (k < 0.2) { makeDir(at); try { symlinkSync('gone', file); } catch { /* taken */ } }
  else put(file, doc());
});
const skills = (at: string) => some(5, () => {
  const k = rnd(), name = pick(NAMES), file = join(at, name, 'SKILL.md');
  if (k < 0.05) put(join(at, name), 'a file');
  else if (k < 0.1) makeDir(file);
  else if (k < 0.15) { put(join(at, '_shared', 'real', 'SKILL.md'), doc()); try { symlinkSync('_shared/real', join(at, `link${int(3)}`)); } catch { /* taken */ } }
  else if (k < 0.2) makeDir(join(at, name));
  else if (k < 0.24) { put(file, 'x'); lock(file); }
  else put(file, doc());
});
const full = (at: string) => { commands(join(at, 'commands')); commands(join(at, 'prompts')); skills(join(at, 'skills')); if (chance(0.4)) skills(join(at, 'skills/.system')); };
const PLUGINS = ['one@m', 'two@m', 'three', '@x', 'a@b@c', '10@m', '2@m', 'é@m'];
const odd = () => pick<unknown>([null, 0, 1, '', 'abc', true, false, [], [1], {}, { a: 1 }, 'x']);
const enabledFile = (file: string) => {
  if (chance(0.4)) return;
  put(file, chance(0.08) ? '{bad' : JSON.stringify(chance(0.08) ? odd() : { other: 1, enabledPlugins: chance(0.1) ? odd() : Object.fromEntries(Array.from({ length: int(5) }, () => [pick(PLUGINS), pick([true, false, false, 'false', 0, null])])) }));
};
const install = (project: string) => chance(0.06) ? odd() : {
  ...(chance(0.8) ? { scope: pick(['user', 'user', 'project', 'local', 'PROJECT', 1]) } : {}),
  ...(chance(0.7) ? { projectPath: pick<unknown>([project, project, `${project}/`, `${project}/sub`, dirname(project), '/', project + '2', `${project}/../p`, '', chance(0.1) ? 5 : project, null]) } : {}),
  ...(chance(0.95) ? { installPath: pick<unknown>([join(home, 'plug/a'), join(home, 'plug/b'), join(home, 'plug/a/'), join(home, 'plug/none'), '', 7, null]) } : {}),
};
const manifest = (project: string) => {
  const plugins = chance(0.06) ? odd() : Object.fromEntries(Array.from({ length: int(6) }, () => [pick(PLUGINS), chance(0.06) ? odd() : Array.from({ length: int(3) }, () => install(project))]));
  return chance(0.04) ? '{' : JSON.stringify(chance(0.04) ? odd() : { version: 2, ...(chance(0.95) ? { plugins } : {}) });
};
const project = join(dir, 'p');
const projects = () => pick<string | null>([null, project, project, project, `${project}/`, `${project}/sub`, `${dir}/./p`, join(dir, 'none'), join(dir, 'file'), `${project}\0`, `/${'x'.repeat(1030)}`]);
const tree = () => {
  for (const d of [home, project, join(dir, 'codex')]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
  put(join(dir, 'file'), '');
  mkdirSync(join(project, 'sub'), { recursive: true });
  for (const d of [join(home, '.claude'), join(home, '.codex'), join(home, 'plug/a'), join(home, 'plug/b'), join(project, '.claude'), join(project, '.codex'), join(project, 'sub/.claude'), join(dir, 'codex')]) if (chance(0.8)) full(d);
  if (chance(0.9)) put(join(home, '.claude/plugins/installed_plugins.json'), manifest(project));
  for (const f of [join(home, '.claude/settings.json'), join(project, '.claude/settings.json'), join(project, '.claude/settings.local.json')]) enabledFile(f);
};
const TOKENS = ['/raab', '/krt-work', '$skill', '/a:b', '/a.b.c', '/a:', '/1x', '/-x', '/', '$', '/é', '/_x', '/commit-commands:commit', '/tmp/x.png', '/x:y.z', '$a-b_c', '/a::b', '/a.', '/review'];
const AROUND = [' ', ' ', ' ', '\n', '', '', '(', '"', "'", '`', '[', ']', '](', ')', '.', ',', ';', ':', '!', '?', '\t', ' ', '﻿', ' ', '​', 'x', '...', '中', '-', '/', '😀', '\0'];
const prompt = () => Array.from({ length: int(7) }, () => pick(AROUND) + pick(TOKENS) + pick(AROUND)).join('');
let bad = 0;
const run = (cases: [string, unknown[], unknown][]) => {
  const out = execFileSync(bin, { input: cases.map(([op, args]) => JSON.stringify([op, ...args])).join('\n') + '\n', maxBuffer: 1 << 30 }).toString().split('\n');
  cases.forEach(([op, args, want], i) => {
    if (JSON.stringify(want) === out[i]) return;
    if (bad++ < 10) { const a = JSON.stringify(want), b = out[i] ?? ''; let k = 0; while (k < a.length && a[k] === b[k]) k++; console.log(`DIFFER ${op} ${JSON.stringify(args).slice(0, 200)}\n  node …${a.slice(Math.max(0, k - 120), k + 120)}\n  rust …${b.slice(Math.max(0, k - 120), k + 120)}`); }
  });
};
const part = (name: string, n: number, f: () => [string, unknown[], unknown]) => {
  const before = bad;
  for (let done = 0; done < n; done += 1000) run(Array.from({ length: Math.min(1000, n - done) }, f));
  console.log(`${name}: ${n - (bad - before)}/${n} match`);
};
part('tokens', N, () => { const t = prompt(); return ['tokens', [t], [...U.promptTokens(t)]]; });
const PATHS = ['/a', '/a/b', '/A', '/é', '/😀', '/￮', '/a-b', '/z', '/.claude/worktrees/x', '/a/.claude', '/a/.claude/worktrees'];
part('rank', N, () => {
  const paths = [...new Set(Array.from({ length: int(8) }, () => pick(PATHS)))];
  const rows = Array.from({ length: int(8) }, () => [`${pick(PATHS)}${pick(['', '', '', '/.claude/worktrees/x', '\\.claude\\worktrees\\y', '/.claude/worktrees', '/.claude/worktrees/x/.claude/worktrees/y', '/.claude.worktrees/'])}`, int(3), pick([null, 1, 2, 3.5, 0, -1])] as const);
  if (chance(0.2)) rows.push(['/.claude/worktrees/x', 1, 9]);
  return ['rank', [paths, rows], K.rankRecentProjects(paths, rows.map(([project_path, recent, last]) => ({ project_path, recent, last })))];
});
const trees = Math.ceil(N / 40);
{
  // What random trees seldom hold together: a block value's lines, and installs that turn on one field.
  const before = bad;
  const BLOCK = [' one', '  two ', '1a: x', 'a-b: y', '-a: z', 'k:', ' k: v', '', '\tt', 'plain'];
  const clean = () => { for (const d of [home, project, join(dir, 'p2'), join(dir, 'codex')]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); } };
  const ask = (p: string | null): [string, unknown[], unknown] => { delete process.env.CODEX_HOME; C.clearCommandIndexCache(); return ['list', ['claude', p, home, null], C.getCommandIndex('claude', p)]; };
  for (let t = 0; t < Math.ceil(trees / 10); t++) {
    clean();
    for (let i = 0; i < 20; i++) put(join(home, `.claude/commands/c${i}.md`), `---\ndescription: ${pick(['>', '|', '>0', '>1', '|-'])}\n${Array.from({ length: 1 + int(6) }, () => pick(BLOCK) + '\n').join('')}---\n\nBody ${i}\n`);
    run([ask(null)]);
  }
  const good = { scope: 'user', installPath: join(home, 'plug/a') }, at = (projectPath: unknown, scope = 'project') => ({ ...good, scope, projectPath });
  const LISTS = [[good], [null, good], [at(5), good], [at(project)], [at(project, 'local')], [at(join(dir, 'p'))], [at(join(dir, 'none'))], [at(project + '/')], [at('/')], [at(dir)], [{ ...good, installPath: join(home, 'plug/none') }], [{ ...good, installPath: '' }]];
  for (const list of LISTS) for (const off of [null, home, project, 'local']) for (const p of [null, project, join(dir, 'p2'), join(dir, 'none'), `${project}/`]) {
    clean(); put(join(home, 'plug/a/commands/x.md'), 'X');
    put(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'two@m': [good], 'one@m': list } }));
    if (off) put(off === 'local' ? join(project, '.claude/settings.local.json') : join(off, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { 'one@m': false, 'two@m': true } }));
    run([ask(p)]);
  }
  console.log(`plugins and blocks: ${bad === before ? 'match' : 'DIFFER'}`);
}
{
  const before = bad; let entries = 0, plugin = 0;
  for (let t = 0; t < trees; t++) {
    tree();
    const cases: [string, unknown[], unknown][] = [];
    for (let k = 0; k < 4; k++) {
      const [cli, p, codex] = [pick(['claude', 'claude', 'codex']), projects(), pick([null, join(dir, 'codex'), `${join(dir, 'codex')}/`])];
      if (codex) process.env.CODEX_HOME = codex; else delete process.env.CODEX_HOME;
      C.clearCommandIndexCache();
      const want = C.getCommandIndex(cli, p);
      entries += want.length; plugin += want.filter((e: any) => e.source === 'plugin').length;
      cases.push(['list', [cli, p, home, codex], want]);
      if (cli === 'claude') {
        const texts = Array.from({ length: int(6) }, () => chance(0.5) ? prompt() : want.slice(-12).map((e: any) => pick(['/', '/', '$']) + (e.pluginName && chance(0.5) ? `${e.pluginName}:` : '') + e.name).join(' '));
        cases.push(['usage', [p, home, null, ...texts], U.usageForEntries(U.countCommandTokens(texts), want)]);
      }
    }
    run(cases);
  }
  console.log(`lists: ${bad === before ? 'match' : 'DIFFER'} (${trees} trees, ${entries} entries, ${plugin} from plugins)`);
}
{
  // Known projects: folders whose names the encoding makes ambiguous, found again on this disk.
  // `known` is a folder whose own path the encoding can be undone for (a scratchpad's `/-` can't be).
  const base = join(known, 'k'), before = bad; let found = 0;
  const SEG = ['a', 'b', 'a-b', 'a_b', 'a b', 'a.b', '.a', '.claude', 'worktrees', 'é', '😀', '中文', 'x--y', '-', '--', 'b-', '_', 'A'];
  const enc = (p: string) => p.replace(/[^A-Za-z0-9]/g, '-');
  for (let t = 0; t < Math.ceil(trees / 2); t++) {
    rmSync(base, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
    const made = Array.from({ length: 2 + int(6) }, () => join(base, ...Array.from({ length: int(4) }, () => pick(SEG))));
    for (const d of made) mkdirSync(d, { recursive: true });
    const names = made.map((d) => enc(chance(0.8) ? d : `${d}/${pick(SEG)}`)).concat(chance(0.2) ? ['-', 'plain', '-nowhere-x', `${enc(base)}--`, `${enc(base)}-`] : []);
    for (const n of names) { const at = join(home, '.claude/projects', n), k = rnd(); if (k < 0.1) put(at, ''); else if (k < 0.15) { makeDir(dirname(at)); try { symlinkSync(base, at); } catch { /* taken */ } } else makeDir(at); }
    const want = K.listKnownProjects(); found += want.length;
    run([['known', [home], want], ...names.map((n) => ['decode', [n], K.decodeProjectDir(n)] as [string, unknown[], unknown])]);
  }
  // A name two folders could have, and a list whose encoded order is not its own.
  for (const dirs of [['a/b', 'a-b'], ['a/b/c', 'a-b/c', 'a/b-c', 'a-b-c'], ['a_b', 'a/c'], ['a b', 'a-b', 'a.b']]) {
    rmSync(base, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true });
    for (const d of dirs) { mkdirSync(join(base, d), { recursive: true }); makeDir(join(home, '.claude/projects', enc(join(base, d)))); }
    run([['known', [home], K.listKnownProjects()], ...dirs.map((d) => ['decode', [enc(join(base, d))], K.decodeProjectDir(enc(join(base, d)))] as [string, unknown[], unknown])]);
  }
  rmSync(home, { recursive: true, force: true });
  run([['known', [home], K.listKnownProjects()]]);
  if (!found) throw new Error('no known project was found');
  console.log(`known projects: ${bad === before ? 'match' : 'DIFFER'} (${found} found)`);
}
console.log(bad ? `${bad} DIFFER` : 'commands and known projects match Node');
process.exit(bad ? 1 : 0);
