//! For the screen readers' comparison (`parity/readers-compare.mts`): `[what, ...args]` per line.
use liteplus_jsjson::{parse, stringify, units, Json};
use liteplus_server::text16::{lossy, text};
use liteplus_server::vt::Drawn;
use liteplus_server::{btw, input_box, interruption, suggestion};

fn list(v: &Json) -> &[Json] {
    match v {
        Json::Arr(a) => a,
        _ => &[],
    }
}
fn s(v: &Json) -> String {
    match v {
        Json::Str(t) => lossy(t),
        _ => String::new(),
    }
}
fn n(v: &Json) -> f64 {
    match v {
        Json::Num(n) => *n,
        _ => 0.0,
    }
}
fn cells(v: &Json) -> Vec<Vec<Drawn>> {
    let cell = |c: &Json| Drawn {
        ch: s(&list(c)[0]),
        dim: list(c)[1] == Json::Bool(true),
    };
    let row = |r: &Json| list(r).iter().map(cell).collect();
    list(v).iter().map(row).collect()
}
fn strings(v: &Json) -> Vec<String> {
    list(v).iter().map(s).collect()
}
fn or_null(v: Option<Json>) -> Json {
    v.unwrap_or(Json::Null)
}

fn events(v: &Json) -> impl Iterator<Item = (String, String, f64)> + '_ {
    let each = |e: &Json| (s(&list(e)[0]), s(&list(e)[1]), n(&list(e)[2]));
    list(v).iter().map(each)
}

fn answer(a: &[Json]) -> Json {
    let arr = Json::Arr;
    match s(&a[0]).as_str() {
        "btw" => {
            let lines = strings(&a[1]);
            // What the capture keeps of it, cut to the caps, from a watch that saw nothing before.
            let kept = btw::Watch::default().saw(&lines);
            let found = btw::parse(&lines);
            or_null(found.map(|(q, t)| {
                let (kq, ka) = kept.unwrap_or_default();
                arr(vec![text(&q), text(&t), Json::Str(kq), Json::Str(ka)])
            }))
        }
        "box" => {
            let found = input_box::parse(&cells(&a[1]));
            or_null(found.map(|r| {
                arr(vec![
                    text(&r.text),
                    Json::Num(r.rows as f64),
                    text(&input_box::clear_keys(r.rows)),
                    Json::Bool(input_box::has_paste(&r.text)),
                    text(&input_box::without_images(&r.text)),
                ])
            }))
        }
        "suggestion" => or_null(suggestion::parse(&cells(&a[1])).map(Json::Str)),
        "fault" => {
            let mut d = interruption::Detector::default();
            let found = events(&a[1]).map(|(_, chunk, now)| {
                let found = d.scan(&chunk, now);
                or_null(found.map(|f| arr(vec![text(f.kind.name()), text(&f.line)])))
            });
            arr(found.collect())
        }
        "typing" => Json::Bool(suggestion::is_typing(&s(&a[1]))),
        "with" => btw::with_answer(Some(&a[1]), units(&s(&a[2])), units(&s(&a[3])), n(&a[4])),
        "typed" => {
            let mut t = input_box::Typed::default();
            let roots = strings(&a[2]);
            let roots: Vec<&str> = roots.iter().map(String::as_str).collect();
            let found = events(&a[1]).map(|(what, data, now)| {
                match what.as_str() {
                    "sent" => t.sent(&data, now),
                    "forget" => t.forget(),
                    _ => t.typed(&data),
                }
                let images = t.images(&roots).iter().map(|p| text(p)).collect();
                arr(vec![Json::Bool(t.sending(now)), arr(images)])
            });
            arr(found.collect())
        }
        "btwseq" => {
            let mut w = btw::Watch::default();
            let found = events(&a[1]).map(|(what, data, now)| match what.as_str() {
                "look" => {
                    w.looking(now);
                    Json::Null
                }
                _ => or_null(w.note(&data, now).map(Json::Num)),
            });
            arr(found.collect())
        }
        _ => {
            let mut w = suggestion::Watch::default();
            let found = events(&a[1]).map(|(what, data, now)| {
                let looks = match what.as_str() {
                    "arm" => w.arm(now),
                    "disarm" => {
                        w.disarm();
                        false
                    }
                    _ => w.note(&data, now),
                };
                Json::Bool(looks)
            });
            arr(found.collect())
        }
    }
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(a)) = parse(&units(&line)) else {
            continue;
        };
        println!("{}", lossy(&stringify(&answer(&a))));
    }
}
