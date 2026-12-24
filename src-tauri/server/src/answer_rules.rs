//! Answering a waiting request from its card (`server/requestAnswer.ts`, `server/answerKeys/`): the body a card sends
//! (`AnswerSchema`, strict), and the keys that give that answer to the request the session waits on, or none when
//! AASC can't be sure what they would pick. The route types only these keys, never bytes from the client.
use liteplus_jsjson::{units, Json, Object, Units};

/// `ANSWERS_PER_MINUTE`.
pub const ANSWERS_PER_MINUTE: u32 = 30;
/// `ANSWER_KEY_GAP_MS`: keys sent in one burst are dropped by Claude.
pub const ANSWER_KEY_GAP_MS: u64 = 400;
/// `TYPED_ANSWER_MAX`.
pub const TYPED_ANSWER_MAX: usize = 500;

const ESC: &str = "\x1b";
const ENTER: &str = "\r";
const TAB: &str = "\t";
const DOWN: &str = "\x1b[B";
/// "1. Submit answers" on the review screen after the last question.
const SUBMIT_ANSWERS: &str = "1";

/// `QuestionAnswer`.
#[derive(Clone, Debug, PartialEq)]
pub struct QuestionAnswer {
    pub picks: Vec<u32>,
    pub other: Option<Units>,
}

/// `Answer`.
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub choice: String,
    pub option_index: Option<u32>,
    pub option_indexes: Option<Vec<u32>>,
    pub answers: Option<Vec<QuestionAnswer>>,
}

/// The keys: one write, or separate steps `ANSWER_KEY_GAP_MS` apart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Keys {
    One(Units),
    Steps(Vec<Units>),
}

impl Keys {
    pub fn to_json(&self) -> Json {
        match self {
            Keys::One(k) => Json::Str(k.clone()),
            Keys::Steps(s) => Json::Arr(s.iter().cloned().map(Json::Str).collect()),
        }
    }
}

const CHOICES: [&str; 6] = [
    "allow_once",
    "allow_always",
    "deny",
    "option",
    "options",
    "answers",
];

/// `z.number().int().min(0).max(99)`.
fn index(v: &Json) -> Option<u32> {
    match v {
        Json::Num(n) if n.fract() == 0.0 && (0.0..=99.0).contains(n) => Some(*n as u32),
        _ => None,
    }
}

/// An array of indexes, `min..=max` long.
fn indexes(v: &Json, min: usize, max: usize) -> Option<Vec<u32>> {
    let Json::Arr(items) = v else { return None };
    if items.len() < min || items.len() > max {
        return None;
    }
    items.iter().map(index).collect()
}

fn strict(o: &Object, allowed: &[&str]) -> bool {
    o.iter().all(|(k, _)| allowed.iter().any(|a| units(a) == k))
}

fn question_answer(v: &Json) -> Option<QuestionAnswer> {
    let Json::Obj(o) = v else { return None };
    if !strict(o, &["picks", "other"]) {
        return None;
    }
    let picks = indexes(o.get(&units("picks"))?, 0, 9)?;
    let other = match o.get(&units("other")) {
        None => None,
        Some(Json::Str(t)) if t.len() <= 2000 => Some(t.clone()),
        Some(_) => return None,
    };
    Some(QuestionAnswer { picks, other })
}

/// `AnswerSchema.safeParse(req.body)`: the answer, or none (400 `Invalid answer`).
pub fn parse_answer(body: Option<&Json>) -> Option<Answer> {
    let Some(Json::Obj(o)) = body else {
        return None;
    };
    if !strict(o, &["choice", "optionIndex", "optionIndexes", "answers"]) {
        return None;
    }
    let choice = match o.get(&units("choice")) {
        Some(Json::Str(c)) => String::from_utf16(c)
            .ok()
            .filter(|c| CHOICES.contains(&c.as_str()))?,
        _ => return None,
    };
    let option_index = match o.get(&units("optionIndex")) {
        None => None,
        Some(v) => Some(index(v)?),
    };
    let option_indexes = match o.get(&units("optionIndexes")) {
        None => None,
        Some(v) => Some(indexes(v, 1, 8)?),
    };
    let answers = match o.get(&units("answers")) {
        None => None,
        Some(Json::Arr(items)) if (1..=8).contains(&items.len()) => Some(
            items
                .iter()
                .map(question_answer)
                .collect::<Option<Vec<_>>>()?,
        ),
        Some(_) => return None,
    };
    let needs = match choice.as_str() {
        "answers" => answers.is_some(),
        "option" => option_index.is_some(),
        "options" => option_indexes.is_some(),
        _ => true,
    };
    needs.then_some(Answer {
        choice,
        option_index,
        option_indexes,
        answers,
    })
}

fn is_control(u: u16) -> bool {
    u <= 0x1f || (0x7f..=0x9f).contains(&u)
}

/// `cleanTypedAnswer`: one line of printable characters, at most 500 units.
pub fn clean_typed_answer(raw: &[u16]) -> Units {
    let mut out: Units = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let u = raw[i];
        if matches!(u, 0x0d | 0x0a | 0x09) {
            while i < raw.len() && matches!(raw[i], 0x0d | 0x0a | 0x09) {
                i += 1;
            }
            out.push(0x20);
            continue;
        }
        if !is_control(u) {
            out.push(u);
        }
        i += 1;
    }
    let mut squeezed: Units = Vec::with_capacity(out.len());
    for u in out {
        if u == 0x20 && squeezed.last() == Some(&0x20) {
            continue;
        }
        squeezed.push(u);
    }
    let mut t = crate::prompt_rules::trim(&squeezed).to_vec();
    t.truncate(TYPED_ANSWER_MAX);
    t
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn text(o: &Object, key: &str) -> Option<String> {
    match o.get(&units(key)) {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}

/// A question's `options.length` and `multiSelect`.
struct Question {
    count: usize,
    multi: bool,
}

fn options_len(v: Option<&Json>) -> usize {
    match v {
        Some(Json::Arr(a)) => a.len(),
        _ => 0,
    }
}

fn questions(request: &Object) -> Option<Vec<Question>> {
    match request.get(&units("questions")) {
        Some(Json::Arr(qs)) => Some(
            qs.iter()
                .map(|q| match q {
                    Json::Obj(q) => Question {
                        count: options_len(q.get(&units("options"))),
                        multi: truthy(q.get(&units("multiSelect"))),
                    },
                    _ => Question {
                        count: 0,
                        multi: false,
                    },
                })
                .collect(),
        ),
        _ => None,
    }
}

fn digit(n: usize) -> Units {
    units(&n.to_string())
}

/// `questionKeys`.
fn question_keys(q: &Question, answer: &QuestionAnswer) -> Option<Vec<Units>> {
    let picks = &answer.picks;
    let mut seen = std::collections::HashSet::new();
    if !picks
        .iter()
        .all(|p| (*p as usize) < q.count && seen.insert(*p))
    {
        return None;
    }
    let typed = answer
        .other
        .as_deref()
        .map(clean_typed_answer)
        .unwrap_or_default();
    if answer.other.is_some() && typed.is_empty() {
        return None;
    }
    if q.multi {
        if picks.is_empty() && typed.is_empty() {
            return None;
        }
        let mut sorted = picks.clone();
        sorted.sort_unstable();
        let mut keys: Vec<Units> = sorted.iter().map(|p| digit(*p as usize + 1)).collect();
        if typed.is_empty() {
            keys.push(units(TAB));
        } else {
            keys.extend(std::iter::repeat_n(units(DOWN), q.count));
            keys.extend([typed, units(TAB), units(ENTER)]);
        }
        return Some(keys);
    }
    if !typed.is_empty() {
        if !picks.is_empty() || q.count + 1 > 9 {
            return None;
        }
        return Some(vec![digit(q.count + 1), typed, units(ENTER)]);
    }
    match picks.as_slice() {
        [p] => Some(vec![digit(*p as usize + 1)]),
        _ => None,
    }
}

/// `answersKeys`.
fn answers_keys(request: &Object, answers: &[QuestionAnswer]) -> Option<Keys> {
    let listed = questions(request);
    let alone = listed.is_none() && truthy(request.get(&units("options")));
    let qs = match (listed, alone) {
        (Some(qs), _) => qs,
        (None, true) => vec![Question {
            count: options_len(request.get(&units("options"))),
            multi: false,
        }],
        (None, false) => return None,
    };
    if answers.len() != qs.len() {
        return None;
    }
    let mut keys = Vec::new();
    for (q, a) in qs.iter().zip(answers) {
        keys.extend(question_keys(q, a)?);
    }
    if !alone {
        keys.push(units(SUBMIT_ANSWERS));
    }
    Some(Keys::Steps(keys))
}

/// `claudeAnswerKeys`.
fn claude_keys(request: &Object, answer: &Answer) -> Option<Keys> {
    let kind = text(request, "kind");
    let choice = answer.choice.as_str();
    if kind.as_deref() == Some("permission") {
        let can_always = matches!(
            request.get(&units("canAlwaysAllow")),
            Some(Json::Bool(true))
        );
        return match choice {
            "allow_always" if !can_always => None,
            "allow_once" => Some(Keys::One(units("1"))),
            "allow_always" => Some(Keys::One(units("2"))),
            "deny" => Some(Keys::One(units(ESC))),
            _ => None,
        };
    }
    if kind.as_deref() != Some("question") {
        return None;
    }
    match choice {
        "answers" => answers_keys(request, answer.answers.as_deref()?),
        "options" => {
            let qs = questions(request);
            if qs.as_ref().is_some_and(|qs| qs.iter().any(|q| q.multi)) {
                return None;
            }
            let (qs, picks) = (qs?, answer.option_indexes.as_ref()?);
            if picks.len() != qs.len()
                || !picks.iter().zip(&qs).all(|(p, q)| (*p as usize) < q.count)
            {
                return None;
            }
            let mut keys: Vec<Units> = picks.iter().map(|p| digit(*p as usize + 1)).collect();
            keys.push(units(SUBMIT_ANSWERS));
            Some(Keys::Steps(keys))
        }
        "option" => {
            let options = request.get(&units("options"));
            let pick = answer.option_index?;
            if !truthy(options) || (pick as usize) >= options_len(options) {
                return None;
            }
            Some(Keys::One(digit(pick as usize + 1)))
        }
        _ => None,
    }
}

/// `codexAnswerKeys`.
fn codex_keys(request: &Object, answer: &Answer, codex_off: bool) -> Option<Keys> {
    if codex_off || text(request, "kind").as_deref() != Some("permission") {
        return None;
    }
    match answer.choice.as_str() {
        "allow_once" => Some(Keys::One(units("y"))),
        "deny" => Some(Keys::One(units(ESC))),
        "allow_always" => match text(request, "tool").as_deref() {
            Some("Bash") => Some(Keys::One(units("p"))),
            Some("apply_patch") => Some(Keys::One(units("a"))),
            _ => None,
        },
        _ => None,
    }
}

/// `answerKeysFor`. `codex_off`: `AASC_CODEX_ANSWER_KEYS=0`.
pub fn answer_keys(request: &Object, answer: &Answer, codex_off: bool) -> Option<Keys> {
    let source = text(request, "source");
    if matches!(source.as_deref(), Some("timer" | "notification"))
        || truthy(request.get(&units("ambiguous")))
    {
        return None;
    }
    match text(request, "cli").as_deref() {
        Some("claude") => claude_keys(request, answer),
        Some("codex") => codex_keys(request, answer, codex_off),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use liteplus_jsjson::parse;

    fn obj(t: &str) -> Object {
        match parse(&units(t)) {
            Some(Json::Obj(o)) => o,
            _ => panic!("{t}"),
        }
    }

    #[test]
    fn keys() {
        let body = |t: &str| parse_answer(parse(&units(t)).as_ref());
        assert!(body(r#"{"choice":"deny","x":1}"#).is_none());
        assert!(body(r#"{"choice":"option"}"#).is_none());
        let deny = body(r#"{"choice":"deny"}"#).unwrap();
        let perm = obj(r#"{"cli":"claude","kind":"permission"}"#);
        assert_eq!(
            answer_keys(&perm, &deny, false),
            Some(Keys::One(units(ESC)))
        );
        let always = body(r#"{"choice":"allow_always"}"#).unwrap();
        assert_eq!(answer_keys(&perm, &always, false), None);
        let q = obj(r#"{"cli":"claude","kind":"question","options":["a","b"]}"#);
        let typed =
            body(r#"{"choice":"answers","answers":[{"picks":[],"other":" hi\n\tthere "}]}"#)
                .unwrap();
        assert_eq!(
            answer_keys(&q, &typed, false),
            Some(Keys::Steps(vec![
                units("3"),
                units("hi there"),
                units(ENTER)
            ]))
        );
        assert_eq!(clean_typed_answer(&units("a\u{1b}b  c")), units("ab c"));
    }
}
