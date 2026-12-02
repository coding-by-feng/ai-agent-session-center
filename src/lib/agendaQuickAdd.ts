/**
 * agendaQuickAdd — reads one line into a task: `Renew cert !high #ops ^fri`.
 * A word counts as a token only when all of it parses, so "issue #42", "Wow
 * !important" and addresses stay in the title. `\#word` keeps a token as text.
 */
import type { AgendaPriority } from '@/types';
import { localDate } from '@/lib/agendaBoard';

export interface QuickAdd {
  title: string;
  priority: AgendaPriority;
  tags: string[];
  dueDate?: string;
}

/** The server's limits (agendaCreateSchema). */
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 100;

const PRIORITIES: Record<string, AgendaPriority> = {
  urgent: 'urgent', u: 'urgent', high: 'high', h: 'high', medium: 'medium', m: 'medium', low: 'low', l: 'low',
};
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function daysFrom(now: Date, days: number): string {
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
}

/** `^fri` is the coming Friday, today included. */
function parseDate(word: string, now: Date): string | undefined {
  const text = word.toLowerCase();
  if (text === 'today') return daysFrom(now, 0);
  if (text === 'tomorrow' || text === 'tmr') return daysFrom(now, 1);
  const relative = /^\+(\d{1,3})([dw])$/.exec(text);
  if (relative) return daysFrom(now, Number(relative[1]) * (relative[2] === 'w' ? 7 : 1));
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) {
    const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return localDate(date) === text ? text : undefined; // refuses Feb 30
  }
  const day = text.length >= 3 ? WEEKDAYS.findIndex((d) => d === text || d.slice(0, 3) === text) : -1;
  return day < 0 ? undefined : daysFrom(now, (day - now.getDay() + 7) % 7);
}

export function parseQuickAdd(line: string, now: Date = new Date()): QuickAdd {
  const title: string[] = [];
  let tags: string[] = [];
  let priority: AgendaPriority = 'medium';
  let dueDate: string | undefined;

  for (const word of line.split(/\s+/).filter(Boolean)) {
    const body = word.slice(1);
    if (word[0] === '!' && Object.hasOwn(PRIORITIES, body.toLowerCase())) {
      priority = PRIORITIES[body.toLowerCase()];
    } else if (word[0] === '#' && body.length <= MAX_TAG_LENGTH && /^(?!\d+$)[\p{L}\p{N}_/-]+$/u.test(body)
      && (tags.length < MAX_TAGS || tags.some((x) => x.toLowerCase() === body.toLowerCase()))) {
      if (!tags.some((x) => x.toLowerCase() === body.toLowerCase())) tags = [...tags, body];
    } else if (word[0] === '^' && parseDate(body, now)) {
      dueDate = parseDate(body, now);
    } else {
      title.push(/^\\[!#^]/.test(word) ? body : word);
    }
  }
  return { title: title.join(' '), priority, tags, dueDate };
}
