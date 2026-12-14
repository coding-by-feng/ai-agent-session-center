/**
 * @module proceedRequest
 * Does a finished answer end by asking the user to reply "proceed" (Oct 23 2026)? A review-first
 * turn ends that way ("Reply **proceed** to build…") and the session then just looks idle, so the
 * store marks it (`Session.pendingProceedAt`) and the rail, the LIVE board and the phone show a P
 * until someone replies.
 *
 * Only the end of the answer counts, outside code blocks: an ask is the answer's last word, and a
 * plan that quotes "reply proceed" earlier, in a code block or as multi-word inline code asks
 * nothing, and neither does a negated one ("no need to reply proceed"). Pure: the store reads the
 * transcript a resumed session needs and hands `lastAnswerAsksForProceed` its lines.
 */

/** How much of the answer's end is read: the closing paragraph or two. */
export const PROCEED_TAIL_CHARS = 600;

const CODE_BLOCK_RE = /```[\s\S]*?(```|$)/g;
/** Inline code of more than one word (`reply proceed`) quotes something; one word (`proceed`) is just the word. */
const QUOTED_CODE_RE = /`[^`\n]*\s[^`\n]*`/g;
/** Markdown emphasis and quotes around the word: **proceed**, `proceed`, "proceed", “proceed”, 「proceed」, « continuer », „weiter“. */
const DECORATION_RE = /[*_`"'“”‘’„‚«»‹›「」『』＂＇《》]/g;
/** Just before an ask, these turn it around: "No need to reply proceed", "you don't have to type proceed". */
const NEGATED_RE = /(?:\bno need to|\bdont|\bdo not|\bnever|\bnot)\s+(?:\w+\s+){0,3}$/i;
/**
 * The same in the other languages (Dec 9 2026): 不用回复… · 无需输入… · 返信は必要ありません… · no hace falta responder ·
 * pas besoin de répondre · nicht nötig, … zu antworten · não precisa responder. CJK has no spaces, so a negation there
 * counts within the few characters before the ask.
 */
const NEGATED_INTL_RE =
  /(?:不用|无需|無需|不必|不需要|没必要|沒必要|别|別|不要)[^。！？\n]{0,4}$|(?:no\s+hace\s+falta|no\s+es\s+necesario|no\s+necesitas|pas\s+besoin\s+de|inutile\s+de|nicht\s+nötig|kein\s+bedarf|não\s+precisa(?:s)?(?:\s+de)?|não\s+é\s+necessário)\s+(?:\S+\s+){0,3}$/iu;

/**
 * The same asks in other languages (Dec 9 2026): an agent answering in Chinese, Japanese, Korean, Spanish, French,
 * German or Portuguese rarely writes "proceed". Two shapes, as in English: a reply verb with the go-word right after
 * it (the word alone in a sentence asks nothing), and a "shall I go ahead?" question, which must end with its own
 * question mark (？ ? か 까요 吗), so a statement ("我会继续实施。") never counts. "Can I …?" forms (可以…吗, puis-je,
 * posso) stay out, as "Can I proceed?" does: an answer often repeats the person's own question.
 */
const INTL_ASK_PATTERNS: readonly RegExp[] = [
  // 回复继续 · 输入「开始」 · 说确认 (quotes are stripped before matching)
  /(?:回复|回覆|输入|輸入|发送|發送|键入|說|说|告诉我|告訴我)\s*[:：]?\s*(?:继续|繼續|开始|開始|执行|執行|确认|確認|实施|實施)/gu,
  // 要我开始实施吗？ · 需要我继续吗 · 要不要我现在执行？
  /(?:要|需要|要不要)我[^。！？\n]{0,20}(?:继续|繼續|开始|開始|执行|執行|实施|實施|动手|動手|进行|進行|构建|構建)[^。！？\n]{0,40}?(?:吗|嗎|么|麼)?\s*[?？]/gu,
  /(?:要|需要)我[^。！？\n]{0,20}(?:继续|繼續|开始|開始|执行|執行|实施|實施|动手|動手|进行|進行|构建|構建)[^。！？\n]{0,40}?(?:吗|嗎)/gu,
  // 是否开始实施？ · 是否继续？
  /是否(?:要|需要)?(?:现在|現在)?(?:继续|繼續|开始|開始|执行|執行|实施|實施|进行|進行)[^。！？\n]{0,40}[?？]/gu,
  // 确认后我就开始实施 · 同意后再继续
  /(?:确认|確認|同意|批准)(?:后|後|之后|之後)[^。！？\n]{0,6}(?:开始|開始|继续|繼續|执行|執行|实施|實施|动手|動手)/gu,
  // 続行しますか？ · 進めてよろしいですか？ · 実行してもいいですか
  /(?:続行|進め|実行|開始|実装)(?:し|して)?(?:ます|ましょう|て(?:も)?(?:よろしい|いい))(?:です)?か\s*[?？]?/gu,
  // 「proceed」と返信してください
  /(?:proceed|続行|進めて)\s*と\s*(?:返信|入力|送信|お?答え|言って)/gu,
  // 진행할까요? · 계속하시겠어요? · 시작해도 될까요?
  /(?:진행|계속|시작|실행)(?:할까요|하시겠어요|하시겠습니까|해도\s*될까요|하면\s*될까요)\s*[?？]?/gu,
  // "proceed"라고 답해 주세요
  /(?:proceed|진행|계속)\s*(?:이?라고)\s*(?:답|입력|보내|말)/gu,
  // Spanish: ¿Procedo? · ¿Quieres que continúe con …? · Responde continuar
  /¿?\s*(?:procedo|contin[uú]o|sigo|empiezo|lo\s+implemento)\s*\?/giu,
  /\b(?:quieres|quiere|deseas|desea)\s+que\s+(?:proceda|contin[uú]e|siga|empiece|lo\s+implemente)\b[^?\n]{0,120}\?/giu,
  /\b(?:responde|respóndeme|responda|escribe|escriba|di)\s*(?:con\s+)?[:：]?\s*(?:proceed|proceder|continuar|procede|sigue)\b/giu,
  // French: Dois-je continuer ? · Voulez-vous que je procède ? · Répondez « continuer »
  /\b(?:dois-je|voulez-vous\s+que\s+je|veux-tu\s+que\s+je|souhaitez-vous\s+que\s+je)\s+(?:continuer|procéder|poursuivre|continue|procède|poursuive|commence|lance)\b[^?\n]{0,120}\?/giu,
  /\b(?:répondez|réponds|tapez|tape|écrivez|écris)\s*(?:par\s+)?[:：]?\s*(?:proceed|continuer|procéder)\b/giu,
  // German: Soll ich fortfahren? · Möchtest du, dass ich weitermache? · Antworte mit „weiter“
  /\bsoll\s+ich\s+(?:(?:jetzt|damit|so)\s+)?(?:fortfahren|weitermachen|loslegen|beginnen|starten|anfangen|es\s+umsetzen)\b[^?\n]{0,120}\?/giu,
  /\b(?:möchtest\s+du|möchten\s+sie|willst\s+du|wollen\s+sie)\b[^?\n]{0,60}\b(?:fortfahre|weitermache|loslege|beginne|umsetze)\b[^?\n]{0,60}\?/giu,
  /\b(?:antworte|antworten\s+sie|schreib|schreibe|schreiben\s+sie|tippe)\s+(?:mit\s+)?[:：]?\s*(?:proceed|weiter|fortfahren)\b/giu,
  // Portuguese: Devo prosseguir? · Quer que eu continue? · Responda prosseguir
  /\b(?:devo|quer\s+que\s+eu|queres\s+que\s+eu|deseja\s+que\s+eu)\s+(?:prosseguir|continuar|prossiga|continue|comece|implemente)\b[^?\n]{0,120}\?/giu,
  /\b(?:responda|responde|digite|escreva)\s*(?:com\s+)?[:：]?\s*(?:proceed|prosseguir|continuar)\b/giu,
];

const ASK_PATTERNS: readonly RegExp[] = [
  // Reply proceed · Reply: proceed · Say "proceed" · Type `proceed` · Reply with proceed
  /\b(?:reply|say|type|send|answer|respond)(?:\s+with)?\s*[:：]?\s*proceed\b/gi,
  // Reply with the key and proceed · Type the folder name and proceed (Nov 30 2026). The verb opens
  // its sentence (an instruction, not "I'll reply … and proceed"), and "and proceed" follows within
  // the same sentence, so "Reply with changes and I'll proceed" asks nothing.
  /(?:^|[.!?。！？:：]\s+|\n\s*)(?:reply|say|type|send|answer|respond)\b[^.!?。！？\n]{0,80}?\band\s+proceed\b/gi,
  // Reply "go" or "proceed"
  /\b(?:reply|say|type|send)\s+\S+\s+or\s+proceed\b/gi,
  // … wait for your proceed (confirmation)
  /\bwait(?:ing)?\s+for\s+(?:your|my|a|an)?\s*(?:explicit\s+)?proceed\b/gi,
  // Shall I proceed? · Should I proceed with X (i.e. Y)? · Want me to proceed? · Ready to proceed?
  // ("Can I proceed …?" is left out: an answer often repeats the user's own question.)
  /\b(?:shall|should)\s+i\s+proceed\b[^?\n]{0,160}\?/gi,
  /\b(?:want|like)\s+me\s+to\s+proceed\b[^?\n]{0,160}\?/gi,
  /\bready\s+to\s+proceed\b[^?\n]{0,160}\?/gi,
  // 回复 proceed · 输入 proceed · 发送 proceed
  /(?:回复|回覆|输入|輸入|发送|發送|键入)\s*proceed\b/gi,
  ...INTL_ASK_PATTERNS,
];

/**
 * After an ask, later paragraphs may add at most this much (Dec 10 2026): "Nothing is committed." keeps the P, a
 * closing summary paragraph does not, since then the ask was a status line about something else ("EE-147: still
 * waiting for your proceed."). Text in the ask's own paragraph never counts against it.
 */
export const PROCEED_TRAILER_CHARS = 160;
const PARAGRAPH_BREAK_RE = /\n[ \t]*\n/;

function endsTheAnswer(after: string): boolean {
  const brk = PARAGRAPH_BREAK_RE.exec(after);
  return !brk || after.slice(brk.index).trim().length <= PROCEED_TRAILER_CHARS;
}

/** True when the end of `text` asks the user to reply "proceed". */
export function asksForProceed(text: string): boolean {
  if (!text) return false;
  const prose = text
    .replace(CODE_BLOCK_RE, ' ')
    .replace(QUOTED_CODE_RE, ' ')
    .replace(DECORATION_RE, '');
  const tail = prose.slice(-PROCEED_TAIL_CHARS);
  return ASK_PATTERNS.some((re) =>
    [...tail.matchAll(re)].some(
      (m) => {
        const before = tail.slice(Math.max(0, m.index - 40), m.index);
        return !NEGATED_RE.test(before) && !NEGATED_INTL_RE.test(before)
          && endsTheAnswer(tail.slice(m.index + m[0].length));
      },
    ),
  );
}

interface TranscriptEntry {
  type?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  message?: { content?: unknown } | null;
}

interface Block {
  type?: unknown;
  text?: unknown;
}

/** What Claude Code writes as a user entry without the user replying: a local command, its output, a notice. */
const HARNESS_LINE_RE =
  /^<(?:command-(?:name|message|args)|local-command-|system-reminder|task-notification|bash-(?:input|stdout|stderr))/;

function parse(raw: string): TranscriptEntry | null {
  const line = raw.trim();
  if (!line) return null;
  try {
    const e = JSON.parse(line) as unknown;
    return e && typeof e === 'object' ? (e as TranscriptEntry) : null;
  } catch {
    return null; // junk, or the line Claude Code is still writing
  }
}

function blocks(content: unknown): Block[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content)
    ? (content.filter((b) => b && typeof b === 'object') as Block[])
    : [];
}

/**
 * Pure. A Claude Code transcript's lines, oldest → newest: does its last answer ask for proceed,
 * with nothing typed since? Walking back, the first thing the user typed (or a pasted image)
 * means answered; a harness line (`HARNESS_LINE_RE`: `<local-command-stdout>`, `<command-name>`…),
 * a meta or side-chain entry and any system entry are skipped; the first assistant text decides,
 * and a tool call means the turn did not end on an answer.
 */
export function lastAnswerAsksForProceed(lines: readonly string[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const e = parse(lines[i]);
    if (!e || e.isMeta === true || e.isSidechain === true) continue;
    const content = blocks(e.message?.content);
    if (e.type === 'user') {
      if (content.some((b) => b.type === 'tool_result' || b.type === 'image')) return false; // a pasted image is a reply
      const typed = content
        .map((b) => (typeof b.text === 'string' ? b.text : ''))
        .join('')
        .trim();
      if (!typed || HARNESS_LINE_RE.test(typed)) continue;
      return false; // a reply, or "[Request interrupted by user]"
    }
    if (e.type === 'assistant') {
      if (content.some((b) => b.type === 'tool_use')) return false;
      const said = content
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string);
      if (said.length > 0) return asksForProceed(said.join('\n'));
    }
  }
  return false;
}
