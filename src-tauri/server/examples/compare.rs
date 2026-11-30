//! For `port/bench/server-compare.mjs`: each stdin line is a JSON array `[fn, ...args]` as hex
//! UTF-16; prints the result as JSON the same way. `null` stands for `undefined`.
use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::{queue_codec as queue, session_trim as trim};
use std::io::{BufRead, Write};

fn text(v: &Json) -> Units {
    if let Json::Str(s) = v {
        s.clone()
    } else {
        Vec::new()
    }
}
fn opt(v: &Json) -> Option<f64> {
    if let Json::Num(n) = v {
        Some(*n)
    } else {
        None
    }
}
fn list(v: &Json) -> &[Json] {
    if let Json::Arr(a) = v {
        a
    } else {
        &[]
    }
}
fn obj(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    pairs.into_iter().for_each(|(k, v)| o.set(units(k), v));
    Json::Obj(o)
}
fn maybe(v: Option<Units>) -> Json {
    v.map_or(Json::Null, Json::Str)
}
fn num(v: &Json) -> f64 {
    opt(v).unwrap_or(0.0)
}

fn call(name: &str, a: &[Json]) -> Json {
    match name {
        "encode" => {
            let (items, automation) = queue::encode(list(&a[0]), &a[1]);
            obj(vec![
                ("items", Json::Str(items)),
                ("automation", maybe(automation)),
            ])
        }
        "decode" => {
            let automation = if let Json::Str(s) = &a[2] {
                Some(s.clone())
            } else {
                None
            };
            let row = queue::QueueRow {
                session_id: text(&a[0]),
                items: text(&a[1]),
                automation,
                updated_at: num(&a[3]),
            };
            queue::decode(row).map_or(Json::Null, |r| {
                let id = Json::Str(r.session_id);
                obj(vec![
                    ("sessionId", id),
                    ("items", Json::Arr(r.items)),
                    ("automation", r.automation),
                    ("updatedAt", Json::Num(r.updated_at)),
                ])
            })
        }
        "version" => Json::Num(queue::next_version(opt(&a[0]), num(&a[1]))),
        "stale" => Json::Bool(queue::is_stale_write(opt(&a[0]), opt(&a[1]))),
        "append" => {
            let image = |i: &Json| queue::Image {
                name: text(&list(i)[0]),
                data_url: text(&list(i)[1]),
            };
            let images: Vec<_> = list(&a[4]).iter().map(image).collect();
            Json::Arr(queue::append_paused(
                list(&a[0]),
                text(&a[1]),
                text(&a[2]),
                num(&a[3]),
                &images,
            ))
        }
        "truncate" => Json::Str(trim::truncate_text(&text(&a[0]), num(&a[1]) as usize)),
        "current" => Json::Str(trim::trim_current_prompt(&text(&a[0]))),
        "detail" => maybe(trim::tool_input_detail(
            &String::from_utf16_lossy(&text(&a[0])),
            &a[1],
            &text(&a[2]),
        )),
        "drop" => {
            let lengths: Vec<usize> = list(&a[0]).iter().map(|n| num(n) as usize).collect();
            Json::Num(trim::prompts_to_drop(&lengths) as f64)
        }
        "ring" => {
            let mut ring = liteplus_server::pty_ring::Ring::new(num(&a[0]) as usize);
            let mut state = Vec::new();
            for (at, op) in list(&a[1]).iter().enumerate() {
                let (reset, len) = (list(op)[0] == Json::Bool(true), num(&list(op)[1]) as usize);
                let bytes: Vec<u8> = (0..len)
                    .map(|i| ((i * 31 + at * 7 + i / 251) % 256) as u8)
                    .collect();
                if reset {
                    ring.reset(&bytes)
                } else {
                    ring.write(&bytes)
                }
                let hash = |h: u32, b: &u8| (h ^ u32::from(*b)).wrapping_mul(16_777_619);
                state.push(Json::Num(ring.len() as f64));
                state.push(Json::Num(f64::from(
                    ring.snapshot().iter().fold(2_166_136_261, hash),
                )));
            }
            Json::Arr(state)
        }
        "capacity" => {
            let ops: Vec<bool> = list(&a[0]).iter().map(|o| *o == Json::Bool(true)).collect();
            let verdict = liteplus_server::terminal_capacity::check(
                &ops,
                num(&a[1]) as usize,
                num(&a[2]) as usize,
            );
            verdict.map_or_else(|e| Json::Str(units(&e)), |()| Json::Bool(true))
        }
        "alias" => {
            let plain = |v: &Json| String::from_utf16_lossy(&text(v));
            let live: Vec<String> = list(&a[1]).iter().map(plain).collect();
            let next = |id: &str| match &a[2] {
                Json::Obj(o) => o.get(&units(id)).map(plain),
                _ => None,
            };
            let found = liteplus_server::session_alias::follow(
                &plain(&a[0]),
                |id| live.iter().any(|l| l == id),
                next,
            );
            found.map_or(Json::Null, |id| Json::Str(units(&id)))
        }
        "interrupted" => {
            let lines: Vec<Units> = list(&a[0]).iter().map(text).collect();
            let id = if let Json::Str(p) = &a[1] {
                Some(p.as_slice())
            } else {
                None
            };
            Json::Bool(liteplus_server::transcript_interrupt::turn_was_interrupted(
                &lines, id,
            ))
        }
        "stopped" => {
            let lines: Vec<Units> = list(&a[0]).iter().map(text).collect();
            liteplus_server::transcript_interrupt::stopped_turn(&lines).map_or(Json::Null, |t| {
                let mut pairs = vec![
                    ("turnId", maybe(t.turn_id)),
                    ("at", t.at.map_or(Json::Null, Json::Num)),
                ];
                if !t.rejected_tool_use_ids.is_empty() {
                    pairs.push((
                        "rejectedToolUseIds",
                        Json::Arr(t.rejected_tool_use_ids.into_iter().map(Json::Str).collect()),
                    ));
                }
                obj(pairs)
            })
        }
        "date" => liteplus_server::iso_date::parse(&String::from_utf16_lossy(&text(&a[0])))
            .map_or(Json::Null, Json::Num),
        _ => Json::Null,
    }
}

fn main() -> std::io::Result<()> {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        let chunk = |i: usize| u16::from_str_radix(&line[i * 4..i * 4 + 4], 16).ok();
        let input: Units = (0..line.len() / 4).filter_map(chunk).collect();
        let args = parse(&input).unwrap_or(Json::Null);
        let args = list(&args);
        let result = call(&String::from_utf16_lossy(&text(&args[0])), &args[1..]);
        let hex: String = stringify(&result)
            .iter()
            .map(|u| format!("{u:04x}"))
            .collect();
        writeln!(out, "{hex}")?;
    }
    out.flush()
}
