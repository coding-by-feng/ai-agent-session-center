//! The session setters behind the dashboard's per-session routes (`server/sessionStore.ts`):
//! title, remark, AI popups, Automation level, sharing, pins and their order, alert level, accent
//! colour and robot model. Each changes the stored card in place, so a new key goes last and a
//! deleted one leaves its place, as in JS. `src/lib/pinOrder.ts` for the pin order.
use liteplus_jsjson::{units, Json, Object, Units};

use crate::session_store::Store;

/// The alert levels (`ALERT_LEVELS`, `src/lib/attention.ts`).
pub const ALERT_LEVELS: [&str; 5] = ["silent", "quiet", "normal", "loud", "urgent"];

/// One change, already accepted by the route's validation.
#[derive(Clone, Debug)]
pub enum Edit {
    Title(Units),
    Remark(Units),
    AiPopup(bool),
    HookLevel(bool),
    RemoteVisible(bool),
    ShareAll,
    Pinned(bool),
    /// The requested order; `true` when a remote device sent it (it places only shared pins).
    PinnedOrder(Vec<Units>, bool),
    AlertLevel(Option<Units>),
    AccentColor(Units),
    CharacterModel(Units),
}

fn put(o: &mut Object, k: &str, v: Json) {
    o.set(units(k), v);
}
fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Num(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}
fn is(o: &Object, k: &str, v: &Json) -> bool {
    o.get(&units(k)) == Some(v)
}
fn pin_order(o: &Object) -> Option<f64> {
    match o.get(&units("pinOrder")) {
        Some(Json::Num(n)) => Some(*n),
        _ => None,
    }
}
/// `canSeeSession(false, s)`: shared with remote devices.
fn shared(o: &Object) -> bool {
    is(o, "remoteVisible", &Json::Bool(true))
}

/// `nextPinOrder`: after the highest pin, and never below the number of pins.
pub(crate) fn next_pin_order(store: &Store) -> f64 {
    let (mut max, mut pins) = (0.0f64, 0.0f64);
    for id in store.ids() {
        let Some(s) = store.get(&id) else { continue };
        if !truthy(s.get(&units("pinned"))) {
            continue;
        }
        pins += 1.0;
        if let Some(n) = pin_order(s).filter(|n| *n > max) {
            max = n;
        }
    }
    max.max(pins) + 1.0
}

/// `planPinnedOrder`: the requested known ids first, then the rest by their old order.
fn plan(pinned: &[(Units, Option<f64>)], requested: &[Units]) -> Vec<Units> {
    let mut first: Vec<Units> = Vec::new();
    for id in requested {
        if pinned.iter().any(|(p, _)| p == id) && !first.contains(id) {
            first.push(id.clone());
        }
    }
    let mut rest: Vec<(usize, &Units, f64)> = pinned
        .iter()
        .enumerate()
        .filter(|(_, (id, _))| !first.contains(id))
        .map(|(i, (id, o))| (i, id, o.unwrap_or(f64::INFINITY)))
        .collect();
    rest.sort_by(|a, b| {
        if a.2 == b.2 {
            a.0.cmp(&b.0)
        } else if a.2 < b.2 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    first
        .into_iter()
        .chain(rest.into_iter().map(|(_, id, _)| id.clone()))
        .collect()
}

/// `placeVisiblePins`: the shared pins take the listed order among their own slots.
fn place_visible(
    pinned: &[(Units, Option<f64>)],
    requested: &[Units],
    visible: &dyn Fn(&Units) -> bool,
) -> Vec<Units> {
    let full = plan(pinned, &[]);
    let mut listed: Vec<Units> = Vec::new();
    for id in requested {
        if visible(id) && full.contains(id) && !listed.contains(id) {
            listed.push(id.clone());
        }
    }
    let shown: Vec<Units> = listed
        .iter()
        .cloned()
        .chain(
            full.iter()
                .filter(|id| visible(id) && !listed.contains(id))
                .cloned(),
        )
        .collect();
    let mut next = shown.into_iter();
    full.into_iter()
        .map(|id| {
            if visible(&id) {
                next.next().unwrap_or(id)
            } else {
                id
            }
        })
        .collect()
}

/// `setPinnedOrder`: the cards whose place changed, in list order.
pub fn set_pinned_order(store: &mut Store, requested: &[Units], remote: bool) -> Vec<Units> {
    let pinned: Vec<(Units, Option<f64>)> = store
        .ids()
        .into_iter()
        .filter_map(|id| {
            let s = store.get(&id)?;
            let live =
                truthy(s.get(&units("pinned"))) && !is(s, "status", &Json::Str(units("ended")));
            live.then(|| (id.clone(), pin_order(s)))
        })
        .collect();
    let order = if remote {
        let visible = |id: &Units| store.get(id).is_some_and(shared);
        plan(&pinned, &place_visible(&pinned, requested, &visible))
    } else {
        plan(&pinned, requested)
    };
    let mut changed = Vec::new();
    for (id, old) in &pinned {
        let Some(place) = order.iter().position(|x| x == id) else {
            continue;
        };
        let n = (place + 1) as f64;
        if *old == Some(n) {
            continue;
        }
        if let Some(s) = store.get_mut(id) {
            put(s, "pinOrder", Json::Num(n));
            changed.push(id.clone());
        }
    }
    changed
}

/// `ownAlertLevel`: the card's own level, or the older switches read as one (Alert wins over Mute).
pub fn own_level(card: &Object) -> Option<&str> {
    if let Some(Json::Str(l)) = card.get(&units("alertLevel")) {
        if let Some(l) = ALERT_LEVELS.iter().find(|a| units(a) == *l) {
            return Some(l);
        }
    }
    if is(card, "alerted", &Json::Bool(true)) {
        return Some("loud");
    }
    is(card, "muted", &Json::Bool(true)).then_some("silent")
}

/// `levelAfterMute` / `levelAfterAlert`: `None` is no change, `Some(None)` clears the level.
pub fn level_after(
    alert: bool,
    own: Option<&str>,
    followed: &str,
    on: bool,
) -> Option<Option<&'static str>> {
    let is_on = |l: &str| {
        if alert {
            l == "loud" || l == "urgent"
        } else {
            l == "silent"
        }
    };
    match (alert, on) {
        (true, true) => (!own.is_some_and(is_on)).then_some(Some("loud")),
        (false, true) => Some(Some("silent")),
        _ if own.is_some_and(|l| !is_on(l)) => None,
        _ => Some(is_on(followed).then_some("normal")),
    }
}

/// How many open cards share-all would share (`changed.length`: Node republishes rooms when > 0).
pub fn unshared_open(store: &Store) -> usize {
    store
        .ids()
        .iter()
        .filter_map(|id| store.get(id))
        .filter(|s| !is(s, "status", &Json::Str(units("ended"))) && !shared(s))
        .count()
}

/// Applies one accepted change; returns the SQLite write it asks for (`title` or `remark`).
pub fn apply(store: &mut Store, id: &[u16], edit: &Edit) -> Option<(&'static str, Units)> {
    match edit {
        Edit::ShareAll => {
            for sid in store.ids() {
                let Some(s) = store.get_mut(&sid) else {
                    continue;
                };
                if !is(s, "status", &Json::Str(units("ended"))) && !shared(s) {
                    put(s, "remoteVisible", Json::Bool(true));
                }
            }
            return None;
        }
        Edit::PinnedOrder(ids, remote) => {
            set_pinned_order(store, ids, *remote);
            return None;
        }
        Edit::Pinned(pinned) => {
            let next = next_pin_order(store);
            let s = store.get_mut(id)?;
            if *pinned && !truthy(s.get(&units("pinned"))) {
                put(s, "pinOrder", Json::Num(next));
            }
            if !*pinned {
                s.remove(&units("pinOrder"));
            }
            put(s, "pinned", Json::Bool(*pinned));
            return None;
        }
        _ => {}
    }
    let s = store.get_mut(id)?;
    match edit {
        Edit::Title(t) => {
            put(s, "title", Json::Str(t.clone()));
            return Some(("title", t.clone()));
        }
        Edit::Remark(r) => {
            put(s, "remark", Json::Str(r.clone()));
            return Some(("remark", r.clone()));
        }
        Edit::AiPopup(on) => put(s, "aiPopupEnabled", Json::Bool(*on)),
        Edit::RemoteVisible(on) => put(s, "remoteVisible", Json::Bool(*on)),
        Edit::AccentColor(c) => put(s, "accentColor", Json::Str(c.clone())),
        Edit::CharacterModel(m) => put(s, "characterModel", Json::Str(m.clone())),
        Edit::HookLevel(lite) => {
            if *lite {
                put(s, "hookLevel", Json::Str(units("lite")));
            } else {
                s.remove(&units("hookLevel"));
            }
        }
        Edit::AlertLevel(level) => {
            let level = level.as_ref().filter(|l| !l.is_empty());
            let silent = level.is_some_and(|l| *l == units("silent"));
            let loud = level.is_some_and(|l| *l == units("loud") || *l == units("urgent"));
            match level {
                Some(l) => put(s, "alertLevel", Json::Str(l.clone())),
                None => {
                    s.remove(&units("alertLevel"));
                }
            }
            if silent {
                put(s, "muted", Json::Bool(true));
            } else {
                s.remove(&units("muted"));
            }
            if loud {
                put(s, "alerted", Json::Bool(true));
            } else {
                s.remove(&units("alerted"));
            }
        }
        Edit::ShareAll | Edit::PinnedOrder(..) | Edit::Pinned(_) => {}
    }
    None
}

/// The change a route's accepted request body asks for (the route's own reading of it), by the
/// path's last segment. `None` for a route that is not a plain setter.
pub fn from_route(action: &str, body: &Object, remote: bool) -> Option<Edit> {
    let field = |k: &str| body.get(&units(k));
    let text = |k: &str| match field(k) {
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    };
    let flag = |k: &str| match field(k) {
        Some(Json::Bool(b)) => Some(*b),
        _ => None,
    };
    Some(match action {
        "title" => Edit::Title(text("title")?),
        "remark" => Edit::Remark(text("remark")?),
        "ai-popup" => Edit::AiPopup(field("aiPopupEnabled") != Some(&Json::Bool(false))),
        "hook-level" => Edit::HookLevel(text("hookLevel").is_some_and(|l| l == units("lite"))),
        "remote-visible" => Edit::RemoteVisible(field("remoteVisible") == Some(&Json::Bool(true))),
        "share-all" => Edit::ShareAll,
        "pinned" => Edit::Pinned(flag("pinned")?),
        "pinned-order" => match field("sessionIds") {
            Some(Json::Arr(ids)) => Edit::PinnedOrder(
                ids.iter()
                    .filter_map(|v| {
                        if let Json::Str(s) = v {
                            Some(s.clone())
                        } else {
                            None
                        }
                    })
                    .collect(),
                remote,
            ),
            _ => return None,
        },
        "alert-level" => Edit::AlertLevel(text("level")),
        "accent-color" => Edit::AccentColor(text("color")?),
        "character-model" => Edit::CharacterModel(text("model")?),
        _ => return None,
    })
}

/// `validateBody`'s join: `<path>: <message>; …`.
fn joined(issues: Vec<String>) -> Option<String> {
    (!issues.is_empty()).then(|| issues.join("; "))
}

/// zod's `z.object({ <key>: <check> })` on a body that may be no object at all.
fn object_issues(
    body: Option<&Json>,
    check: impl FnOnce(&Object, &mut Vec<String>),
) -> Vec<String> {
    let mut out = Vec::new();
    match body {
        Some(Json::Obj(o)) => check(o, &mut out),
        other => out.push(crate::zod::expected("", "object", other)),
    }
    out
}

/// What Node answers a setter route whose body its schema refuses (`validateBody` 400 `{success:false}`, the alert
/// routes' 400 `{ok:false}`), for a body as Express read it (`None`: no JSON body). None: the body is taken.
pub fn body_refusal(action: &str, body: Option<&Json>) -> Option<(u16, Json)> {
    let field = |o: &Object, k: &str| o.get(&units(k)).cloned();
    let text = |key: &'static str, min: Option<usize>, max: usize| {
        object_issues(body, move |o, out| {
            crate::zod::string(key, field(o, key).as_ref(), min, max, out)
        })
    };
    let flag = |key: &'static str| {
        object_issues(body, move |o, out| {
            let v = field(o, key);
            if !matches!(v, Some(Json::Bool(_))) {
                out.push(crate::zod::expected(key, "boolean", v.as_ref()));
            }
        })
    };
    let issues = match action {
        "title" => text("title", None, 500),
        "remark" => text("remark", None, 200),
        "accent-color" => text("color", Some(1), 50),
        "character-model" => text("model", Some(1), 50),
        "pinned" => flag("pinned"),
        "pinned-order" => object_issues(body, |o, out| {
            let v = field(o, "sessionIds");
            match &v {
                Some(Json::Arr(ids)) => {
                    for (i, id) in ids.iter().enumerate() {
                        crate::zod::string(&format!("sessionIds.{i}"), Some(id), Some(1), 200, out);
                    }
                }
                other => out.push(crate::zod::expected("sessionIds", "array", other.as_ref())),
            }
            if let Some(v) = &v {
                crate::zod::length_issues("sessionIds", v, Some(1), 500, out);
            }
        }),
        // `killSessionSchema`.
        "kill" => object_issues(body, |o, out| {
            if field(o, "confirm") != Some(Json::Bool(true)) {
                out.push("confirm: Invalid input: expected true".into());
            }
            if let Some(v) = field(o, "expectTerminalId") {
                crate::zod::string("expectTerminalId", Some(&v), Some(1), 200, out);
            }
        }),
        "muted" | "alerted" | "alert-level" => {
            let o = match body {
                Some(Json::Obj(o)) => Some(o),
                _ => None,
            };
            let ok = match (action, o) {
                ("alert-level", Some(o)) => match o.get(&units("level")) {
                    Some(Json::Str(s)) => ALERT_LEVELS.iter().any(|l| units(l) == *s),
                    v => v == Some(&Json::Null),
                },
                (_, Some(o)) => matches!(o.get(&units(action)), Some(Json::Bool(_))),
                _ => false,
            };
            if ok {
                return None;
            }
            let msg = match action {
                "alert-level" => {
                    format!("level must be one of {}, or null", ALERT_LEVELS.join(", "))
                }
                a => format!("{a} must be true or false"),
            };
            let mut o = Object::default();
            o.set(units("ok"), Json::Bool(false));
            o.set(units("error"), Json::Str(units(&msg)));
            return Some((400, Json::Obj(o)));
        }
        _ => Vec::new(),
    };
    let msg = joined(issues)?;
    let mut o = Object::default();
    o.set(units("success"), Json::Bool(false));
    o.set(units("error"), Json::Str(units(&msg)));
    Some((400, Json::Obj(o)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_bodies_like_zod() {
        let text = |r: Option<(u16, Json)>| {
            r.map(|(s, b)| (s, String::from_utf16_lossy(&liteplus_jsjson::stringify(&b))))
        };
        let j = |t: &str| liteplus_jsjson::parse(&units(t)).expect("json");
        assert_eq!(
            text(body_refusal("title", None)),
            Some((400, r#"{"success":false,"error":": Invalid input: expected object, received undefined"}"#.into()))
        );
        assert_eq!(
            text(body_refusal("kill", Some(&j(r#"{"expectTerminalId":""}"#)))),
            Some((400, r#"{"success":false,"error":"confirm: Invalid input: expected true; expectTerminalId: Too small: expected string to have >=1 characters"}"#.into()))
        );
        assert_eq!(
            text(body_refusal("muted", Some(&j("[]")))),
            Some((
                400,
                r#"{"ok":false,"error":"muted must be true or false"}"#.into()
            ))
        );
        assert_eq!(
            text(body_refusal("pinned", Some(&j(r#"{"pinned":false}"#)))),
            None
        );
    }

    #[test]
    fn switches_pick_a_level() {
        let l = level_after;
        assert_eq!(
            l(false, Some("urgent"), "normal", true),
            Some(Some("silent"))
        );
        assert_eq!(l(false, Some("loud"), "normal", false), None);
        assert_eq!(
            l(false, Some("silent"), "silent", false),
            Some(Some("normal"))
        );
        assert_eq!(l(false, None, "quiet", false), Some(None));
        assert_eq!(l(true, Some("urgent"), "normal", true), None);
        assert_eq!(l(true, Some("quiet"), "normal", true), Some(Some("loud")));
        assert_eq!(l(true, Some("quiet"), "loud", false), None);
        assert_eq!(l(true, Some("loud"), "urgent", false), Some(Some("normal")));
    }

    #[test]
    fn pin_plan_keeps_old_order_for_the_rest() {
        let p = |id: &str, o: Option<f64>| (units(id), o);
        let pinned = [p("a", Some(3.0)), p("b", None), p("c", Some(1.0))];
        assert_eq!(
            plan(&pinned, &[units("b")]),
            vec![units("b"), units("c"), units("a")]
        );
        let visible = |id: &Units| *id != units("c");
        assert_eq!(
            place_visible(&pinned, &[units("b"), units("a")], &visible),
            vec![units("c"), units("b"), units("a")]
        );
    }
}
