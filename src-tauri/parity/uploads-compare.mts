// What comes in with a note, a prompt or a terminal, and conditional requests: random input through the
// TypeScript (or npm's own modules) and the Rust port. Args: replay binary, cases, seed, repo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [bin, count, seed0, repo, dir] = process.argv.slice(2), N = Number(count);
const require = createRequire(join(repo, 'package.json'));
const parseRange = require('range-parser'), fresh = require('fresh'), { z } = require('zod');
process.env.APP_USER_DATA = dir;
const { safeFileName } = await import(join(repo, 'server/terminalFilesRouter.ts'));
const { QUEUE_MEDIA_TYPES } = await import(join(repo, 'server/queueMediaRouter.ts'));
let seed = Number(seed0);
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (n: number) => Math.floor(rnd() * n), pick = <T,>(a: readonly T[]): T => a[int(a.length)], chance = (p: number) => rnd() < p;
const many = (n: number, f: () => string) => Array.from({ length: int(n) }, f).join('');
const NAME = ['a', 'B', '7', '-', '--', '.', '..', '-.-', ' ', '\t', ' ', '　', '/', '\\', '\0', '\x1f', '\x7f', "'", '"', '$', '&', '(', ']', '!', '#', '~', '%', '=', ',', '@', '+', ':', 'é', 'é', 'Å', 'Å', '中', '😀', '﻿', ' ', '_', 'ﬁ', '.png', '.tar.gz', 'longish-name', 'x'.repeat(30), '.' + 'e'.repeat(14), '.' + 'e'.repeat(15), '.' + 'e'.repeat(16)];
// noteMedia.ts and the two routes, as they read a body.
const noteSchema = z.object({ name: z.string().max(255).default(''), dataUrl: z.string().min(1).max(40 * 1024 * 1024) });
const src = readFileSync(join(repo, 'server/noteMedia.ts'), 'utf8');
const ALLOWED: Record<string, string> = Object.fromEntries([...src.matchAll(/'((?:image|video)\/[a-z0-9.+-]+)': '(\w+)'/g)].map((m) => [m[1], m[2]]));
const URL_RE = eval(/const DATA_URL_RE = (\/.*\/i);/.exec(src)![1]) as RegExp;
const api = readFileSync(join(repo, 'server/apiRouter.ts'), 'utf8');
const ERRORS = Object.fromEntries([...api.slice(api.indexOf('const NOTE_MEDIA_ERRORS')).slice(0, 600).matchAll(/'([a-z-]+)': ['`]([^\n]*)['`],/g)].map((m) => [m[1], m[2].replace(/\$\{.*\}/, '25')]));
const IMAGE_RE = eval(/img\.dataUrl\.match\((\/.*\/)\)/.exec(api)![1]) as RegExp;
const imagesSchema = z.object({ images: z.array(z.object({ name: z.string().max(255), dataUrl: z.string() })).max(10) });
if (Object.keys(ALLOWED).length !== 9 || Object.keys(ERRORS).length !== 4) throw new Error('the sources moved');
const url = () => pick([() => `${pick(['data:', 'DATA:', 'data', ''])}${pick([...Object.keys(ALLOWED), 'image/svg+xml', 'IMAGE/PNG', 'image/', '/png', 'im4ge/png', 'image/p_ng', 'text/html', 'image/jpeg', 'image/a.b-c+d', 'ſ/png', 'image/K', 'image/png;x=1'])}${pick([';base64,', ';base64,', ';base64,', ';BASE64,', ';base64', ',', ''])}${pick(['aGk=', 'a G\nk', '', '=', '_-8', 'é中', '\ud800', 'x y', 'AAAA', '!!!'])}`, () => many(6, () => pick(['data:', 'image/', 'png', ';base64,', 'A', '\n', 'é']))])();
const odd = () => pick([undefined, null, 7, '', [], {}, { length: 300 }, { length: 1.5 }, ['a'], true, 'x'.repeat(256), 'x'.repeat(255), '😀'.repeat(128)]);
const body = () => (chance(0.06) ? pick([null, [], 'x', 7, true, {}]) : { ...(chance(0.6) ? { name: chance(0.6) ? many(4, () => pick(NAME)) : odd() } : {}), ...(chance(0.95) ? { dataUrl: chance(0.85) ? url() : odd() } : {}) });
const issues = (e: any) => e.issues.map((i: any) => `${i.path.join('.')}: ${i.message}`).join('; ');
const bytes = (b: Buffer) => [...b];
const DATES = ['Sun, 06 Nov 1994 08:49:37 GMT', 'Sun, 06 Nov 1994 08:49:38 GMT', 'Sat, 05 Nov 1994 08:49:37 GMT', 'Tue, 01 Dec 2026 00:00:00 GMT', '', 'junk', 'Sun, 06 Nov 1994 08:49:37 +0000'];
const TAGS = ['"a"', 'W/"a"', '"b"', 'W/"b-1"', '*', '"a", W/"b-1"', ' "a"', '"a" , "c"', ',', '', 'W/', 'a'];
const jsonSafe = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const gens: Record<string, () => [unknown[], () => unknown]> = {
  name: () => { const n = (chance(0.4) ? pick(['x', 'é', '中']).repeat(100 + int(24)) : '') + many(chance(0.5) ? 3 : 10, () => pick(NAME)); return [[n], () => safeFileName(n).toWellFormed()]; },
  media: () => {
    const b = jsonSafe(body());
    return [[b], () => {
      const p = noteSchema.safeParse(b);
      if (!p.success) return [400, { success: false, error: issues(p.error) }];
      const m = URL_RE.exec(p.data.dataUrl), no = (e: string) => [400, { error: ERRORS[e] }];
      if (!m) return no('invalid-data-url');
      const ext = ALLOWED[m[1].toLowerCase()];
      if (!ext) return no('unsupported-type');
      const buf = Buffer.from(m[2], 'base64');
      return buf.length ? [p.data.name, m[1].toLowerCase(), ext, bytes(buf)] : no('invalid-data-url');
    }];
  },
  images: () => {
    const b = jsonSafe(chance(0.1) ? body() : { images: chance(0.05) ? odd() : chance(0.1) ? Array.from({ length: 9 + int(3) }, () => ({ name: 'n', dataUrl: url() })) : Array.from({ length: chance(0.1) ? 9 + int(3) : int(4) }, () => (chance(0.05) ? odd() ?? null : { name: chance(0.9) ? 'n' : odd(), dataUrl: chance(0.95) ? url() : odd() })) });
    return [[b], () => {
      const p = imagesSchema.safeParse(b);
      if (!p.success) return null;
      return p.data.images.map((i: any) => i.dataUrl.match(IMAGE_RE)).filter(Boolean).map((m: any) => [m[1] === 'jpeg' ? 'jpg' : m[1], bytes(Buffer.from(m[2], 'base64'))]);
    }];
  },
  video: () => { const t = `${pick(['', ' ', '\t', ' '])}${pick(['video/mp4', 'VIDEO/MP4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/ogg', 'constructor', 'İ', ''])}${pick(['', ' ', ';a=b', ' ; x', ' ;'])}`; return [[t], () => { const k = t.split(';')[0].trim().toLowerCase(); return Object.hasOwn(QUEUE_MEDIA_TYPES, k) ? QUEUE_MEDIA_TYPES[k] : null; }]; },
  range: () => {
    const size = pick([0, 1, 5, 10, 100, 1e9]), n = () => pick(['', '0', '1', '4', '5', '9', '10', '99', '100', ' 3', '+2', '3x', 'x', '1e3', '٣', '007', ' 1', '99999999999999999999', '-']);
    const h = `${pick(['bytes=', 'bytes=', 'bytes', ' bytes=', 'items=', '='])}${Array.from({ length: 1 + int(chance(0.4) ? 4 : 1) }, () => `${n()}${pick(['-', '-', '-', '--', ''])}${n()}`).join(pick([',', ', ']))}`;
    return [[size, h], () => { const r = parseRange(size, h, { combine: true }); return typeof r === 'number' ? [] : r.map((x: any) => [x.start, x.end]); }];
  },
  fresh: () => { const [m, s, c, t, d] = [pick(TAGS), pick(DATES.slice(0, 6)), pick(['', 'no-cache', 'max-age=0', 'a, no-cache', 'no-cachex', 'x no-cache', 'no-cache ,b', ' no-cache', 'No-Cache']), pick(['"a"', 'W/"a"', 'W/"b-1"', '']), pick(DATES.slice(0, 4).concat(''))]; return [[m, s, c, t, d], () => fresh({ 'if-none-match': m, 'if-modified-since': s, 'cache-control': c }, { etag: t, 'last-modified': d })]; },
  utc: () => { const ms = int(2 ** 31) * 1000 + int(1000); return [[ms], () => new Date(ms).toUTCString()]; },
};
let bad = 0;
for (const op of Object.keys(gens)) {
  const before = bad, seen = new Set<string>();
  for (let done = 0; done < N; done += 1000) {
    const cases = Array.from({ length: Math.min(1000, N - done) }, () => gens[op]());
    const out = execFileSync(bin, { input: cases.map(([a]) => JSON.stringify([op, ...a])).join('\n') + '\n', maxBuffer: 1 << 30 }).toString().split('\n');
    cases.forEach(([a, f], i) => {
      const want = JSON.stringify(f()) ?? 'null', got = out[i];
      seen.add(want);
      if (want !== got && bad++ < 12) console.log(`DIFFER ${op} ${JSON.stringify(a).slice(0, 300)}\n  node ${want.slice(0, 300)}\n  rust ${got?.slice(0, 300)}`);
    });
  }
  console.log(`${op}: ${N - (bad - before)}/${N} match, ${seen.size} answers`);
}
console.log(bad ? `${bad} DIFFER` : 'uploads match Node');
process.exit(bad ? 1 : 0);
