//! `server/sessionQueueCodec.ts`: the shared prompt queue as stored in `session_queues`.
use liteplus_jsjson::{parse, stringify, units, Json, Object, Units};

/// A `session_queues` row.
pub struct QueueRow {
    pub session_id: Units,
    pub items: Units,
    pub automation: Option<Units>,
    pub updated_at: f64,
}

pub struct QueueRecord {
    pub session_id: Units,
    pub items: Vec<Json>,
    pub automation: Json,
    pub updated_at: f64,
}

pub struct Image {
    pub name: Units,
    pub data_url: Units,
}

/// The stored `items` and `automation` columns (`null` automation is SQL NULL).
pub fn encode(items: &[Json], automation: &Json) -> (Units, Option<Units>) {
    let automation = (*automation != Json::Null).then(|| stringify(automation));
    (stringify(&Json::Arr(items.to_vec())), automation)
}

/// `None` when the items are malformed; malformed automation alone only loses the automation.
pub fn decode(row: QueueRow) -> Option<QueueRecord> {
    let Json::Arr(items) = parse(&row.items)? else {
        return None;
    };
    let automation = row.automation.and_then(|a| parse(&a)).unwrap_or(Json::Null);
    Some(QueueRecord {
        session_id: row.session_id,
        items,
        automation,
        updated_at: row.updated_at,
    })
}

/// The version a write stores: the clock, but always past the version it replaces.
pub fn next_version(previous: Option<f64>, now: f64) -> f64 {
    previous.filter(|p| *p >= now).map_or(now, |p| p + 1.0)
}

/// A save that names the version it was built on is stale once the stored one has moved on.
pub fn is_stale_write(stored: Option<f64>, base: Option<f64>) -> bool {
    matches!((stored, base), (Some(s), Some(b)) if s != b)
}

/// The queue with one PAUSED (`disabled`) prompt added last. `now` is a clock reading, never NaN.
pub fn append_paused(
    items: &[Json],
    session: Units,
    text: Units,
    now: f64,
    images: &[Image],
) -> Vec<Json> {
    let top = |key: &str, least: f64| {
        let key = units(key);
        let number = |item: &Json| match item {
            Json::Obj(o) => match o.get(&key) {
                Some(Json::Num(n)) if n.is_finite() => Some(*n),
                _ => None,
            },
            _ => None,
        };
        items.iter().filter_map(number).fold(least, f64::max)
    };
    let mut added = Object::default();
    added.set(units("id"), Json::Num(now.max(top("id", 0.0) + 1.0)));
    added.set(units("sessionId"), Json::Str(session));
    added.set(units("text"), Json::Str(text));
    let position = (top("position", -1.0) + 1.0).max(items.len() as f64);
    added.set(units("position"), Json::Num(position));
    added.set(units("createdAt"), Json::Num(now));
    added.set(units("disabled"), Json::Bool(true));
    if !images.is_empty() {
        let image = |i: &Image| {
            let mut o = Object::default();
            o.set(units("name"), Json::Str(i.name.clone()));
            o.set(units("dataUrl"), Json::Str(i.data_url.clone()));
            Json::Obj(o)
        };
        added.set(
            units("images"),
            Json::Arr(images.iter().map(image).collect()),
        );
    }
    items.iter().cloned().chain([Json::Obj(added)]).collect()
}
