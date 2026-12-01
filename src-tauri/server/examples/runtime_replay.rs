//! For the runtime comparison: each stdin line is `{lines, lines2, snaps, steps, label, model, effortLevel}`;
//! prints the readings, each merge step, the Stop hooks, the proceed ask and the label's forms.
use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};
use liteplus_server::{proceed_request, session_runtime as rt, stop_hooks};

fn texts(v: Option<&Json>) -> Vec<Units> {
    let Some(Json::Arr(a)) = v else {
        return Vec::new();
    };
    a.iter()
        .filter_map(|t| match t {
            Json::Str(t) => Some(t.clone()),
            _ => None,
        })
        .collect()
}

fn opt(v: Option<String>) -> Json {
    v.map_or(Json::Null, |t| Json::Str(units(&t)))
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Obj(o)) = parse(&units(&line)) else {
            continue;
        };
        let get = |k: &str| o.get(&units(k));
        let lines = texts(get("lines"));
        let t = rt::from_transcript(&lines);
        let t2 = rt::from_transcript(&texts(get("lines2")));
        let snap = |i: usize| match get("snaps") {
            Some(Json::Arr(a)) => a.get(i).and_then(rt::from_status_line),
            _ => None,
        };
        let mut runtime: Option<Object> = None;
        let mut log = Vec::new();
        for step in texts(get("steps")) {
            let reading = match String::from_utf16_lossy(&step).as_str() {
                "t" => Some(t.clone()),
                "t2" => Some(t2.clone()),
                "s" => snap(0),
                _ => snap(1),
            };
            let Some(reading) = reading else {
                log.push(Json::Str(units("none")));
                continue;
            };
            let next = rt::merge(runtime.as_ref(), &reading);
            let visible = next
                .as_ref()
                .map(|n| rt::visibly_changed(runtime.as_ref(), n));
            runtime = next.clone().or(runtime);
            let (model, effort) = rt::launch_flags(
                runtime.as_ref(),
                get("model").cloned(),
                get("effortLevel").cloned(),
            );
            log.push(Json::Arr(vec![
                next.map_or(Json::Null, Json::Obj),
                visible.map_or(Json::Null, Json::Bool),
                model.unwrap_or(Json::Null),
                effort.unwrap_or(Json::Null),
            ]));
        }
        let label = match get("label") {
            Some(Json::Str(l)) => String::from_utf16_lossy(l),
            _ => String::new(),
        };
        let out = Json::Arr(vec![
            Json::Obj(t),
            snap(0).map_or(Json::Null, Json::Obj),
            Json::Arr(log),
            Json::Bool(stop_hooks::settled(&lines)),
            Json::Bool(proceed_request::last_answer_asks(&lines)),
            Json::Str(units(&rt::format_model_label(&label))),
            opt(rt::model_flag(&label)),
        ]);
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
