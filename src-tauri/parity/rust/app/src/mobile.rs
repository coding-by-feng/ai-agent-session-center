//! `/api/mobile` with LITEPLUS_AUTH=1 (`mobile/mobileRouter.ts`, `publicRouteGates.ts`, `boundAddress.ts`): the
//! desktop's pairing and device list, and the routes a phone calls to pair, sign in and prove this is its Mac.
//! Device sessions are the front door's own tokens (signin.rs), so a phone signed in here is let in by its gate.
//!
//! Left out (plan Q2 and the paired-computer decision): pairing through the AASC Cloud account (`/enroll` answers
//! as Node does with no cloud connection; the account switch is kept and its status says there is no cloud), cloud phones and backend
//! codes (no cloud: `NO_CLOUD`), a computer pairing (`platform: desktop` is refused) and the Mac's published
//! addresses (none without a cloud, so `/identify` binds to the address the phone reached). `online`: the phone has a
//! socket open with the hub.
use std::sync::{LazyLock, Mutex};

use axum::body::to_bytes;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, parse, stringify, units};
use liteplus_server::devices::{
    DeviceAuth, Event, Refusal, Status, chosen_target, pairing_link, target_json, view_json,
};
use liteplus_server::network::{is_private_lan, is_public};

use crate::mobile_net::{SqlStore, pairing_offered, target};
use crate::native::now_ms;
use crate::original::{self, Original};

mod desktop;
mod phone;

static AUTH: LazyLock<Mutex<DeviceAuth<SqlStore>>> =
    LazyLock::new(|| Mutex::new(DeviceAuth::new(SqlStore::open(), crate::signin::epoch())));

/// The device store with the password in force now; what it reports is acted on after (sessions end).
fn with_auth<T>(f: impl FnOnce(&mut DeviceAuth<SqlStore>) -> T) -> T {
    let epoch = crate::signin::epoch();
    let (out, events) = {
        let mut a = AUTH.lock().unwrap_or_else(|e| e.into_inner());
        a.epoch = epoch;
        let out = f(&mut a);
        (out, a.take_events())
    };
    for e in events {
        match e {
            Event::Revoked(r) | Event::SignedOut(r) => {
                crate::signin::revoke_device(&r.id);
                crate::hub::disconnect_device(&r.id);
            }
            Event::RemovedByOwner(..) => {}
        }
    }
    out
}

/// At the start: devices paired under another password lose their pairing; Bonjour when a phone could use this Mac.
pub fn start() {
    if !crate::signin::on() {
        return;
    }
    let now = now_ms();
    let revoked = with_auth(|a| a.revoke_stale_credentials(now));
    if revoked > 0 {
        eprintln!(
            "[mobile] {revoked} phone(s) paired under another dashboard password were unpaired"
        );
    }
    advertise_if_wanted();
}

/// After the dashboard password was set (`changed`: it replaced one): what a restart would do.
pub fn password_set(changed: bool) {
    if changed {
        let revoked = with_auth(|a| a.revoke_stale_credentials(now_ms()));
        if revoked > 0 {
            eprintln!(
                "[mobile] {revoked} phone(s) paired under the old dashboard password were unpaired"
            );
        }
    }
    advertise_if_wanted();
}

fn advertise_if_wanted() {
    let now = now_ms();
    let active = with_auth(|a| {
        a.list(now)
            .iter()
            .filter(|d| d.status == Status::Active)
            .count()
    });
    crate::mobile_net::advertise_if_wanted(active);
}

fn s(t: &str) -> Json {
    Json::Str(units(t))
}

fn obj(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn send(status: StatusCode, body: Json) -> Response {
    let mut res = crate::native::json(String::from_utf16_lossy(&stringify(&body)));
    *res.status_mut() = status;
    res
}

fn ok(data: Option<Json>) -> Response {
    let mut pairs = vec![("success", Json::Bool(true))];
    if let Some(d) = data {
        pairs.push(("data", d));
    }
    send(StatusCode::OK, obj(pairs))
}

fn refuse(status: u16, error: &str, code: Option<&str>) -> Response {
    let mut pairs = vec![("error", s(error))];
    if let Some(c) = code {
        pairs.push(("code", s(c)));
    }
    send(
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
        obj(pairs),
    )
}

/// `express.json()`'s `req.body`: none (undefined) without a JSON body; `{}` for an empty one; Express's 400 page
/// for one that doesn't parse or isn't an object or array.
async fn body(req: Request) -> Result<(Option<Json>, Request), Box<Response>> {
    let (parts, raw) = req.into_parts();
    let rebuilt = |parts| Request::from_parts(parts, axum::body::Body::empty());
    let bytes = to_bytes(raw, 50 * 1024 * 1024).await.map_err(|_| {
        Box::new((StatusCode::PAYLOAD_TOO_LARGE, "Payload Too Large").into_response())
    })?;
    let typed = crate::local::is_json_kind(&parts.headers);
    if !typed {
        return Ok((None, rebuilt(parts)));
    }
    if bytes.is_empty() {
        return Ok((Some(Json::Obj(Object::default())), rebuilt(parts)));
    }
    let bad = || {
        (
            StatusCode::BAD_REQUEST,
            [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CONTENT_SECURITY_POLICY, "default-src 'none'"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Error</title>\n</head>\n<body>\n<pre>Bad Request</pre>\n</body>\n</html>\n",
        )
            .into_response()
    };
    let text = std::str::from_utf8(&bytes).map_err(|_| Box::new(bad()))?;
    match parse(&units(text)) {
        Some(j @ (Json::Obj(_) | Json::Arr(_))) => Ok((Some(j), rebuilt(parts))),
        _ => Err(Box::new(bad())),
    }
}

/// zod's `z.object({...}).strict()`: an object with only these keys.
fn strict<'a>(body: Option<&'a Json>, keys: &[&str]) -> Option<&'a Object> {
    match body {
        Some(Json::Obj(o)) if o.iter().all(|(k, _)| keys.iter().any(|w| units(w) == k)) => Some(o),
        _ => None,
    }
}

/// A field that must be a string, or must be missing (`Ok(None)`).
fn field(o: &Object, key: &str) -> Result<Option<String>, ()> {
    match o.get(&units(key)) {
        None => Ok(None),
        Some(Json::Str(t)) => Ok(Some(String::from_utf16_lossy(t))),
        Some(_) => Err(()),
    }
}

fn utf16_len(t: &str) -> usize {
    t.encode_utf16().count()
}

static UUID: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new("^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$").expect("uuid")
});
static HEX64: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new("^[0-9a-f]{64}$").expect("hex"));
static NONCE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new("^[A-Za-z0-9_-]{16,64}$").expect("nonce"));

fn matching(o: &Object, key: &str, re: &regex::Regex) -> Option<String> {
    field(o, key).ok().flatten().filter(|t| re.is_match(t))
}

/// `DeviceProof`: `{ deviceId, nonce, proof }`.
fn device_proof(b: Option<&Json>) -> Option<(String, String, String)> {
    let o = strict(b, &["deviceId", "nonce", "proof"])?;
    Some((
        matching(o, "deviceId", &UUID)?,
        matching(o, "nonce", &NONCE)?,
        matching(o, "proof", &HEX64)?,
    ))
}

/// Express's `app.use(prefix)` and exact routes (case aside, one trailing slash).
fn under(path: &str, prefix: &str) -> bool {
    path.len() >= prefix.len()
        && path.is_char_boundary(prefix.len())
        && path[..prefix.len()].eq_ignore_ascii_case(prefix)
        && matches!(path.as_bytes().get(prefix.len()), None | Some(b'/'))
}

/// The path's segments below `/api/mobile`, or none when it has an empty one (other than a trailing slash).
fn segments(rest: &str) -> Option<Vec<String>> {
    let rest = rest.strip_prefix('/')?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let parts: Vec<String> = rest
        .split('/')
        .map(|p| {
            percent_encoding::percent_decode_str(p)
                .decode_utf8_lossy()
                .into_owned()
        })
        .collect();
    parts.iter().all(|p| !p.is_empty()).then_some(parts)
}

fn same_origin_write(h: &HeaderMap) -> bool {
    let site = h
        .get("sec-fetch-site")
        .map(|v| String::from_utf8_lossy(v.as_bytes()).to_lowercase())
        .unwrap_or_default();
    site.is_empty() || site == "same-origin"
}

/// The desktop's routes: this machine's own page only, then signed in like any `/api` route.
fn desktop_gate(req: &Request, rest: &str) -> Option<Response> {
    let not_found = || refuse(404, "Not found", None);
    if under(rest, "/cloud-phones") && !same_origin_write(req.headers()) {
        return Some(not_found());
    }
    let local = match req.method() == Method::GET {
        true => crate::local::is_local(req),
        false => crate::local::is_local(req) && same_origin_write(req.headers()),
    };
    if !local {
        return Some(not_found());
    }
    crate::remote_gate::judge(req).err().map(|r| *r)
}

/// `publicRequestAllowed`, then (`password`) `passwordGate`, then `rateLimited`.
fn public_gate(req: &Request, password: bool) -> Option<Response> {
    let site = req
        .headers()
        .get("sec-fetch-site")
        .map(|v| String::from_utf8_lossy(v.as_bytes()).to_lowercase());
    if site.as_deref() == Some("cross-site") {
        return Some(refuse(403, "Cross-site requests are not allowed", None));
    }
    if !crate::local::is_json_kind(req.headers()) {
        return Some(refuse(415, "Expected application/json", None));
    }
    if password && !crate::signin::password_enabled() {
        let why = crate::remote_gate::REMOTE_REQUIRES_PASSWORD;
        return Some(refuse(403, why, Some("REMOTE_PASSWORD_REQUIRED")));
    }
    let wait = crate::signin::limiter_wait(&crate::local::client_ip(req));
    if wait > 0.0 {
        let body = obj(vec![
            ("error", s("Too many attempts. Try again later.")),
            ("retryAfter", Json::Num(wait)),
        ]);
        return Some(send(StatusCode::TOO_MANY_REQUESTS, body));
    }
    None
}

/// The connection's own end (`localAddressOf`, `reachedAt`) and the address `/identify` binds to.
struct Ends {
    reached_at: String,
    bound: String,
}

fn ends(req: &Request) -> Ends {
    let peer = crate::local::peer_of(req);
    let plain = |a: Option<std::net::SocketAddr>| {
        a.map(|a| match a.ip() {
            std::net::IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
                Some(v4) => v4.to_string(),
                None => v6.to_string(),
            },
            ip => ip.to_string(),
        })
        .unwrap_or_default()
    };
    let local = plain(peer.map(|p| p.local));
    let remote = plain(peer.map(|p| p.addr));
    let port = peer.map(|p| p.local.port().to_string()).unwrap_or_default();
    let reached_at = format!("{local}:{port}");
    // No published addresses without a cloud: a forwarded port's answer names no address.
    let through_forward = is_private_lan(&local) && is_public(&remote);
    let bound = if through_forward {
        "unbound".to_string()
    } else {
        reached_at.clone()
    };
    Ends { reached_at, bound }
}

/// Every `/api/mobile` request with LITEPLUS_AUTH=1; else the original's.
pub async fn route(State(node): State<Original>, req: Request) -> Response {
    if !crate::signin::on() {
        return original::proxy(State(node), req).await;
    }
    // `express.json()` runs before the router: a body that doesn't parse is refused before any gate.
    let (b, req) = match body(req).await {
        Ok(read) => read,
        Err(r) => return *r,
    };
    let rest = req
        .uri()
        .path()
        .get("/api/mobile".len()..)
        .unwrap_or("")
        .to_string();
    let desktop = ["/pairing", "/devices", "/cloud-phones"]
        .iter()
        .any(|p| under(&rest, p));
    if desktop && let Some(refused) = desktop_gate(&req, &rest) {
        return refused;
    }
    let Some(parts) = segments(&rest) else {
        return original::proxy(State(node), req).await;
    };
    let m = req.method().clone();
    let p: Vec<String> = parts.iter().map(|x| x.to_lowercase()).collect();
    let p: Vec<&str> = p.iter().map(String::as_str).collect();
    let tls = crate::local::is_tls(&req);
    match (&m, p.as_slice()) {
        (&Method::POST, ["pairing"]) => desktop::create_pairing(b).await,
        (&Method::DELETE, ["pairing", _]) => desktop::cancel_pairing(&parts[1]),
        (&Method::GET, ["pairing", "addresses"]) => desktop::addresses().await,
        (&Method::GET, ["devices"]) => desktop::devices(),
        (&Method::PUT, ["pairing", "account-enroll"]) => desktop::account_switch(b),
        (&Method::POST, ["devices", _, "approve"]) => desktop::approve(b, parts[1].clone()),
        (&Method::DELETE, ["devices", _]) => desktop::remove(&parts[1]),
        (&Method::PATCH, ["devices", _]) => desktop::rename(b, parts[1].clone()),
        (&Method::POST, ["devices", _, "sign-out"]) => desktop::sign_out(&parts[1]),
        (&Method::GET, ["cloud-phones"]) => ok(Some(obj(vec![("cloud", Json::Bool(false))]))),
        (&Method::POST, ["cloud-phones", "remove-unlinked"]) => no_cloud(),
        (&Method::POST, ["pair"]) => phone::pair(req, b).await,
        (&Method::POST, ["enroll"]) => phone::enroll(req, b).await,
        (&Method::POST, ["challenge"]) => phone::challenge(req, b).await,
        (&Method::POST, ["identify"]) => phone::identify(req, b).await,
        (&Method::POST, ["session"]) => phone::session(req, b, tls).await,
        (&Method::POST, ["backend-code"]) => phone::backend_code(req, b).await,
        (&Method::POST, ["paths"]) => phone::paths(req, b).await,
        (&Method::POST, ["unpair"]) => phone::unpair(req, b).await,
        _ => original::proxy(State(node), req).await,
    }
}

fn or_null(v: Option<String>) -> Json {
    v.as_deref().map_or(Json::Null, s)
}

fn no_cloud() -> Response {
    refuse(
        409,
        "This Mac isn’t connected to the AASC cloud, so it has no notifications to set up.",
        Some("NO_CLOUD"),
    )
}

/// `GET /api/folders?path=` (`folderRouter.ts`), the phone's folder picker; behind the `/api` gate and the phone
/// table like Node's. With sign-in off, the original's.
pub async fn folders(State(node): State<Original>, req: Request) -> Response {
    if !crate::signin::on() {
        return original::proxy(State(node), req).await;
    }
    // Express's query parser: the first `path` when it is repeated, '' when missing.
    let requested = req
        .uri()
        .query()
        .and_then(|q| form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "path"))
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let home = std::env::var("HOME").unwrap_or_default();
    let listing =
        tokio::task::spawn_blocking(move || liteplus_server::folders::answer(&requested, &home))
            .await
            .ok()
            .flatten();
    let mut res = match listing {
        Some(data) => ok(Some(data)),
        None => send(
            StatusCode::NOT_FOUND,
            obj(vec![
                ("success", Json::Bool(false)),
                ("error", s("This folder can’t be browsed from here")),
            ]),
        ),
    };
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    res
}
