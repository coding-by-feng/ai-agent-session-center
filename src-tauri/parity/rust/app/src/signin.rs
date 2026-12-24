//! The dashboard password and its sessions (`authManager.ts`, the `/api/auth/*` routes in `index.ts`,
//! `authPassword.ts`), Rust's own when `LITEPLUS_AUTH=1` (plan lite-plus-p4p5.md, S1). Off, every one of these
//! routes is the original's, as before: the two servers never trust each other's tokens. Tokens live only in
//! this process's memory; none is written or logged.
use std::sync::{LazyLock, Mutex};

use axum::body::to_bytes;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use liteplus_jsjson::{Json, Object, parse, stringify, stringify_pretty, units};
use liteplus_server::auth::{
    self as rules, Limiter, TOKEN_TTL_SECONDS, Tokens, cookie_token, extract_token,
};

use crate::native::{json, now_ms};
use crate::original::{self, Original};

/// `MAX_PASSWORD_LENGTH` (authPassword.ts).
const MAX_PASSWORD_LENGTH: usize = 256;
/// `express.json({ limit: '50mb' })`.
const BODY_LIMIT: usize = 50 * 1024 * 1024;
/// `startTokenCleanup`: every 15 minutes.
const CLEANUP: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// The configured password: none, a `salt:hash`, or a value that is set but no text (Node then throws on use).
#[derive(Clone, PartialEq)]
enum Hash {
    None,
    Text(String),
    Odd,
}

struct SignIn {
    tokens: Tokens,
    limiter: Limiter,
    hash: Hash,
}

static STATE: LazyLock<Mutex<SignIn>> = LazyLock::new(|| {
    Mutex::new(SignIn {
        tokens: Tokens::default(),
        limiter: Limiter::default(),
        hash: read_hash(),
    })
});

/// The password sign-ins a change ended: their open sockets close with 4001 (wired with the socket check, S2).
pub static ENDED: LazyLock<tokio::sync::broadcast::Sender<Vec<String>>> =
    LazyLock::new(|| tokio::sync::broadcast::channel(16).0);

/// Rust answers sign-in (and, from S2 on, checks it).
pub fn on() -> bool {
    static ON: LazyLock<bool> =
        LazyLock::new(|| std::env::var("LITEPLUS_AUTH").is_ok_and(|v| v == "1"));
    *ON
}

fn config_path() -> Option<std::path::PathBuf> {
    std::env::var_os("LITEPLUS_DATA_DIR")
        .map(|d| std::path::PathBuf::from(d).join("server-config.json"))
}

/// `config.passwordHash` as Node reads it at its start: `{ ...DEFAULTS, ...file }`, truthy or not.
fn read_hash() -> Hash {
    let text = config_path().and_then(|p| std::fs::read_to_string(p).ok());
    let file = text.and_then(|t| parse(&units(&t)));
    let value = match &file {
        Some(Json::Obj(o)) => o.get(&units("passwordHash")).cloned(),
        _ => None,
    };
    match value {
        None | Some(Json::Null) | Some(Json::Bool(false)) => Hash::None,
        Some(Json::Str(s)) if s.is_empty() => Hash::None,
        Some(Json::Num(n)) if n == 0.0 || n.is_nan() => Hash::None,
        Some(Json::Str(s)) => Hash::Text(String::from_utf16_lossy(&s)),
        Some(_) => Hash::Odd,
    }
}

/// `config.remoteListenerPort` from server-config.json: its number, NaN for a value of another type (Node then
/// refuses it as invalid), none when absent or null.
pub fn config_remote_port() -> Option<f64> {
    let text = config_path().and_then(|p| std::fs::read_to_string(p).ok())?;
    let Some(Json::Obj(o)) = parse(&units(&text)) else {
        return None;
    };
    match o.get(&units("remoteListenerPort")) {
        None | Some(Json::Null) => None,
        Some(Json::Num(n)) => Some(*n),
        Some(_) => Some(f64::NAN),
    }
}

/// One key of server-config.json as it is now (none: no file, not an object, or no such key).
pub fn config_value(key: &str) -> Option<Json> {
    let text = config_path().and_then(|p| std::fs::read_to_string(p).ok())?;
    match parse(&units(&text)) {
        Some(Json::Obj(o)) => o.get(&units(key)).cloned(),
        _ => None,
    }
}

/// Starts the quarter-hourly cleanup of expired tokens and login buckets.
pub fn start() {
    if !on() {
        return;
    }
    LazyLock::force(&STATE);
    tokio::spawn(async {
        let mut every = tokio::time::interval(CLEANUP);
        every.tick().await;
        loop {
            every.tick().await;
            if let Ok(mut s) = STATE.lock() {
                let now = now_ms();
                s.tokens.sweep(now);
                s.limiter.sweep(now);
            }
        }
    });
}

/// `getTokenDeviceId(token)`: the paired phone a valid token belongs to, if any.
pub fn device_of(token: Option<&str>) -> Option<String> {
    STATE
        .lock()
        .ok()
        .and_then(|mut s| s.tokens.device_id(token, now_ms()))
}

/// Which sign-in first used each remote device id (`clientBinding.ts`).
static BINDINGS: LazyLock<Mutex<std::collections::HashMap<String, String>>> =
    LazyLock::new(Default::default);

/// `bindRemoteClientId(clientId, getTokenLineage(token), isLineageAlive)`: the id is this sign-in's, now or from
/// before; false when another live sign-in holds it.
pub fn bind_client(client: &str, token: Option<&str>) -> bool {
    let Ok(mut s) = STATE.lock() else {
        return false;
    };
    let now = now_ms();
    let Some(lineage) = s.tokens.lineage(token, now).filter(|_| !client.is_empty()) else {
        return false;
    };
    let Ok(mut bindings) = BINDINGS.lock() else {
        return false;
    };
    let free = match bindings.get(client) {
        None => true,
        Some(owner) => *owner == lineage || !s.tokens.lineage_alive(owner, now),
    };
    if free {
        bindings.insert(client.to_string(), lineage);
    }
    free
}

/// `getTokenLineage(token)`.
pub fn lineage_of(token: Option<&str>) -> Option<String> {
    STATE
        .lock()
        .ok()
        .and_then(|mut s| s.tokens.lineage(token, now_ms()))
}

/// `isLineageAlive`.
pub fn lineage_alive(lineage: &str) -> bool {
    STATE
        .lock()
        .is_ok_and(|s| s.tokens.lineage_alive(lineage, now_ms()))
}

/// `isPasswordEnabled()`.
pub fn password_enabled() -> bool {
    STATE.lock().is_ok_and(|s| s.hash != Hash::None)
}

/// `validateToken(token)`.
pub fn valid(token: Option<&str>) -> bool {
    STATE
        .lock()
        .is_ok_and(|mut s| s.tokens.validate(token, now_ms()))
}

/// `extractToken(req)`: the cookie (all cookie headers, joined as Node joins them), Bearer, then `?token=`.
pub fn request_token(h: &HeaderMap, url: &str) -> Option<String> {
    let cookie = joined_cookie(h);
    extract_token(
        cookie.as_deref(),
        header_text(h, "authorization").as_deref(),
        url,
    )
}

fn header_text(h: &HeaderMap, name: &str) -> Option<String> {
    h.get(name)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
}

fn joined_cookie(h: &HeaderMap) -> Option<String> {
    let all: Vec<String> = h
        .get_all(header::COOKIE)
        .iter()
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
        .collect();
    (!all.is_empty()).then(|| all.join("; "))
}

fn client_ip(req: &Request) -> String {
    crate::local::client_ip(req)
}

/// `createToken(deviceId)`: a paired phone's one-hour session.
pub fn create_device_session(device_id: &str) -> Option<String> {
    STATE
        .lock()
        .ok()
        .map(|mut s| s.tokens.create(Some(device_id), now_ms()))
}

/// `revokeTokensForDevice`: every session the device holds ends.
pub fn revoke_device(device_id: &str) {
    if let Ok(mut s) = STATE.lock() {
        s.tokens.revoke_device(device_id);
    }
}

/// `bearerSession`: by the Bearer header only; none for no valid session, else the phone it belongs to (none for a
/// password sign-in).
pub fn bearer_session(h: &HeaderMap) -> Option<Option<String>> {
    let token = rules::bearer(header_text(h, "authorization").as_deref());
    let mut s = STATE.lock().ok()?;
    let now = now_ms();
    if !s.tokens.validate(token.as_deref(), now) {
        return None;
    }
    Some(s.tokens.device_id(token.as_deref(), now))
}

/// The login limiter's wait for this address, in seconds (0: none).
pub fn limiter_wait(ip: &str) -> f64 {
    STATE
        .lock()
        .map(|s| s.limiter.check(ip, now_ms()))
        .unwrap_or(0.0)
}

/// A failed attempt from this address.
pub fn limiter_strike(ip: &str) {
    if let Ok(mut s) = STATE.lock() {
        s.limiter.record(ip, now_ms());
    }
}

/// The fingerprint a device token is bound to: the first 16 hex of SHA-256 of the stored password hash, none while
/// no password is set (index.ts `credentialEpoch`).
pub fn epoch() -> Option<String> {
    match &STATE.lock().ok()?.hash {
        Hash::Text(h) => Some(liteplus_server::devices::hash_secret(h)[..16].to_string()),
        _ => None,
    }
}

fn answer(status: StatusCode, body: Object) -> Response {
    let mut res = json(String::from_utf16_lossy(&stringify(&Json::Obj(body))));
    *res.status_mut() = status;
    res
}

fn obj(pairs: Vec<(&str, Json)>) -> Object {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    o
}

fn text(t: &str) -> Json {
    Json::Str(units(t))
}

fn num(n: f64) -> Json {
    Json::Num(n)
}

/// Express's own 500 page, where Node throws.
fn thrown() -> Response {
    (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
}

fn locked(seconds: f64, extra: Vec<(&str, Json)>) -> Response {
    let mut pairs = extra;
    pairs.push(("error", text(&rules::locked_message(seconds))));
    pairs.push(("retryAfter", num(seconds)));
    let mut res = answer(StatusCode::TOO_MANY_REQUESTS, obj(pairs));
    if let Ok(v) = HeaderValue::from_str(&seconds.to_string()) {
        res.headers_mut().insert(header::RETRY_AFTER, v);
    }
    res
}

/// `x-forwarded-proto === 'https'` (`req.secure`, a TLS connection, is the caller's: `crate::local::is_tls`).
fn secure(h: &HeaderMap) -> bool {
    header_text(h, "x-forwarded-proto").as_deref() == Some("https")
}

pub(crate) fn with_cookie(mut res: Response, token: &str, h: &HeaderMap, tls: bool) -> Response {
    let suffix = match tls || secure(h) {
        true => "; Secure",
        false => "",
    };
    let cookie = format!(
        "auth_token={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={TOKEN_TTL_SECONDS}{suffix}"
    );
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(header::SET_COOKIE, v);
    }
    res
}

/// `express.json()`: a JSON body (object or array) or none; `Err` where Express answers its 400 page.
async fn body(req: Request) -> Result<Option<Object>, Box<Response>> {
    let (parts, body) = req.into_parts();
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| {
        Box::new((StatusCode::PAYLOAD_TOO_LARGE, "Payload Too Large").into_response())
    })?;
    let is_json = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|k| k.split(';').next())
        .is_some_and(|k| k.trim().eq_ignore_ascii_case("application/json"));
    if !is_json || bytes.is_empty() {
        return Ok(None);
    }
    // Express's finalhandler page for a body-parser SyntaxError, as the packaged (production) Node sends it.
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
        Some(Json::Obj(o)) => Ok(Some(o)),
        Some(Json::Arr(_)) => Ok(None),
        _ => Err(Box::new(bad())),
    }
}

/// `GET /api/auth/status`.
pub async fn status(State(node): State<Original>, req: Request) -> Response {
    if !on() {
        return original::proxy(State(node), req).await;
    }
    let token = cookie_token(joined_cookie(req.headers()).as_deref());
    let ip = client_ip(&req);
    let Ok(mut s) = STATE.lock() else {
        return thrown();
    };
    let now = now_ms();
    let required = s.hash != Hash::None;
    let signed_in = !required || s.tokens.validate(token.as_deref(), now);
    let locked_for = match required && !signed_in {
        true => s.limiter.check(&ip, now),
        false => 0.0,
    };
    let mut pairs = vec![
        ("passwordRequired", Json::Bool(required)),
        ("authenticated", Json::Bool(signed_in)),
    ];
    if locked_for > 0.0 {
        pairs.push(("lockedFor", num(locked_for)));
    }
    answer(StatusCode::OK, obj(pairs))
}

/// `POST /api/auth/login`.
pub async fn login(State(node): State<Original>, req: Request) -> Response {
    let tls = crate::local::is_tls(&req);
    if !on() {
        return original::proxy(State(node), req).await;
    }
    let ip = client_ip(&req);
    let headers = req.headers().clone();
    if !password_enabled() {
        return answer(StatusCode::OK, obj(vec![("success", Json::Bool(true))]));
    }
    let wait = STATE
        .lock()
        .map(|s| s.limiter.check(&ip, now_ms()))
        .unwrap_or(0.0);
    if wait > 0.0 {
        return locked(wait, vec![]);
    }
    let sent = match body(req).await {
        Ok(b) => b,
        Err(res) => return *res,
    };
    let password = match sent.as_ref().and_then(|o| o.get(&units("password"))) {
        Some(Json::Str(p)) if !p.is_empty() => String::from_utf16_lossy(p),
        _ => {
            return answer(
                StatusCode::BAD_REQUEST,
                obj(vec![("error", text("Password is required"))]),
            );
        }
    };
    let hash = STATE.lock().map(|s| s.hash.clone()).unwrap_or(Hash::Odd);
    let stored = match hash {
        Hash::Text(h) => h,
        _ => return thrown(),
    };
    // scrypt takes tens of milliseconds: not on the async workers.
    let checked =
        tokio::task::spawn_blocking(move || rules::verify_password(&password, &stored)).await;
    let right = match checked {
        Ok(Ok(right)) => right,
        _ => return thrown(),
    };
    let Ok(mut s) = STATE.lock() else {
        return thrown();
    };
    let now = now_ms();
    if !right {
        let tried = s.limiter.record(&ip, now);
        eprintln!("[auth] Failed login attempt from IP {ip}");
        if tried.locked_for > 0.0 {
            eprintln!("[auth] Login blocked for {}s for IP {ip}", tried.locked_for);
            return locked(tried.locked_for, vec![]);
        }
        let pairs = vec![
            ("error", text("Wrong password")),
            ("attemptsLeft", num(f64::from(tried.attempts_left))),
        ];
        return answer(StatusCode::UNAUTHORIZED, obj(pairs));
    }
    s.limiter.clear(&ip);
    eprintln!("[auth] Successful login from IP {ip}");
    let token = s.tokens.create(None, now);
    let body = obj(vec![
        ("success", Json::Bool(true)),
        ("expiresIn", num(TOKEN_TTL_SECONDS as f64)),
    ]);
    with_cookie(answer(StatusCode::OK, body), &token, &headers, tls)
}

/// `POST /api/auth/refresh`.
pub async fn refresh(State(node): State<Original>, req: Request) -> Response {
    let tls = crate::local::is_tls(&req);
    if !on() {
        return original::proxy(State(node), req).await;
    }
    if !password_enabled() {
        return answer(StatusCode::OK, obj(vec![("success", Json::Bool(true))]));
    }
    let h = req.headers().clone();
    let url = req.uri().to_string();
    let old = cookie_token(joined_cookie(&h).as_deref()).or_else(|| request_token(&h, &url));
    let fresh = STATE
        .lock()
        .ok()
        .and_then(|mut s| s.tokens.refresh(old.as_deref(), now_ms()));
    let Some(token) = fresh else {
        let why = "Token expired or invalid — please login again";
        return answer(StatusCode::UNAUTHORIZED, obj(vec![("error", text(why))]));
    };
    let body = obj(vec![
        ("success", Json::Bool(true)),
        ("expiresIn", num(TOKEN_TTL_SECONDS as f64)),
    ]);
    with_cookie(answer(StatusCode::OK, body), &token, &h, tls)
}

/// `POST /api/auth/logout`.
pub async fn logout(State(node): State<Original>, req: Request) -> Response {
    if !on() {
        return original::proxy(State(node), req).await;
    }
    let token = cookie_token(joined_cookie(req.headers()).as_deref());
    if let Ok(mut s) = STATE.lock() {
        s.tokens.remove(token.as_deref().unwrap_or(""));
    }
    let mut res = answer(StatusCode::OK, obj(vec![("success", Json::Bool(true))]));
    let clear = "auth_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0";
    res.headers_mut()
        .insert(header::SET_COOKIE, HeaderValue::from_static(clear));
    res
}

fn fail(status: StatusCode, why: &str, extra: Vec<(&str, Json)>) -> Response {
    let mut pairs = vec![("success", Json::Bool(false)), ("error", text(why))];
    pairs.extend(extra);
    no_store(answer(status, obj(pairs)))
}

fn no_store(mut res: Response) -> Response {
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// `saveServerConfigKeys(path, { passwordHash })`.
fn save_hash(hash: &str) -> Result<(), String> {
    save_config_keys(&[("passwordHash", text(hash))])
}

/// `saveServerConfigKeys(path, patch)`: the other keys kept, atomic, 0600, two-space JSON.
pub(crate) fn save_config_keys(patch: &[(&str, Json)]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let path = config_path().ok_or("no data folder")?;
    let mut next = match std::fs::read_to_string(&path) {
        Ok(t) => match parse(&units(&t)) {
            Some(Json::Obj(o)) => o,
            _ => return Err("server-config.json is not a JSON object; not changing it".into()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Object::default(),
        Err(e) => return Err(e.to_string()),
    };
    for (k, v) in patch {
        next.set(units(k), v.clone());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_file_name(format!("server-config.json.{}.tmp", std::process::id()));
    let body = format!(
        "{}\n",
        String::from_utf16_lossy(&stringify_pretty(&Json::Obj(next)))
    );
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    f.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// `POST /api/auth/password`: set the first password, or change it with the current one. This computer only.
pub async fn set_password(State(node): State<Original>, req: Request) -> Response {
    let tls = crate::local::is_tls(&req);
    if !on() {
        return original::proxy(State(node), req).await;
    }
    let h = req.headers().clone();
    let url = req.uri().to_string();
    let ip = client_ip(&req);
    if !crate::local::is_local(&req) {
        let why = "The dashboard password can only be set on the computer itself.";
        return fail(
            StatusCode::FORBIDDEN,
            why,
            vec![("code", text("LOCAL_ONLY"))],
        );
    }
    let site = header_text(&h, "sec-fetch-site")
        .unwrap_or_default()
        .to_lowercase();
    if !site.is_empty() && site != "same-origin" {
        return fail(
            StatusCode::FORBIDDEN,
            "Same-origin request required",
            vec![],
        );
    }
    if !crate::local::is_json_kind(&h) {
        return fail(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Content-Type must be application/json",
            vec![],
        );
    }
    let sent = match body(req).await {
        Ok(b) => b,
        Err(res) => return *res,
    };
    let Some((current, password)) = sent.as_ref().and_then(password_body) else {
        let why = "Send the new password (and the current one to change it).";
        return fail(StatusCode::BAD_REQUEST, why, vec![]);
    };
    let hash = STATE.lock().map(|s| s.hash.clone()).unwrap_or(Hash::Odd);
    let changing = hash != Hash::None;
    let caller = request_token(&h, &url);
    if changing {
        if !valid(caller.as_deref()) {
            return fail(StatusCode::UNAUTHORIZED, "Sign in first.", vec![]);
        }
        let wait = STATE
            .lock()
            .map(|s| s.limiter.check(&ip, now_ms()))
            .unwrap_or(0.0);
        if wait > 0.0 {
            return no_store(locked(wait, vec![("success", Json::Bool(false))]));
        }
        let right = match (&hash, current) {
            (Hash::Text(stored), Some(cur)) => {
                let stored = stored.clone();
                match tokio::task::spawn_blocking(move || rules::verify_password(&cur, &stored))
                    .await
                {
                    Ok(Ok(r)) => r,
                    _ => return thrown(),
                }
            }
            (Hash::Odd, Some(_)) => return thrown(),
            _ => false,
        };
        let Ok(mut s) = STATE.lock() else {
            return thrown();
        };
        if !right {
            let tried = s.limiter.record(&ip, now_ms());
            eprintln!(
                "[auth] Wrong current password when changing the dashboard password from IP {ip}"
            );
            if tried.locked_for > 0.0 {
                return no_store(locked(
                    tried.locked_for,
                    vec![("success", Json::Bool(false))],
                ));
            }
            let left = vec![("attemptsLeft", num(f64::from(tried.attempts_left)))];
            return fail(
                StatusCode::UNAUTHORIZED,
                "The current password is wrong.",
                left,
            );
        }
        s.limiter.clear(&ip);
    }
    let problems = rules::password_problems(&password);
    if !problems.is_empty() {
        let why = format!("The password needs {}.", problems.join(", "));
        let list = Json::Arr(problems.iter().map(|p| text(p)).collect());
        return fail(StatusCode::BAD_REQUEST, &why, vec![("requirements", list)]);
    }
    let Ok(new_hash) = tokio::task::spawn_blocking(move || rules::hash_password(&password)).await
    else {
        return thrown();
    };
    if let Err(why) = save_hash(&new_hash) {
        eprintln!("[auth] Could not save the dashboard password: {why}");
        let why = "Couldn’t save the password. Check that AASC can write its settings folder.";
        return fail(StatusCode::INTERNAL_SERVER_ERROR, why, vec![]);
    }
    let Ok(mut s) = STATE.lock() else {
        return thrown();
    };
    let now = now_ms();
    s.hash = Hash::Text(new_hash);
    // A change keeps the caller's sign-in (rotated, same lineage) and ends every other password sign-in.
    let lineage = match changing {
        true => s.tokens.lineage(caller.as_deref(), now),
        false => None,
    };
    if changing {
        let ended = s.tokens.revoke_password_sessions(lineage.as_deref());
        // Their sockets the hub serves close with 4001 (`passwordSockets`).
        crate::hub::close_sign_ins(&ended);
        let _ = ENDED.send(ended);
    }
    let token = match &lineage {
        Some(_) => s.tokens.refresh(caller.as_deref(), now),
        None => None,
    };
    let token = token.unwrap_or_else(|| s.tokens.create(None, now));
    drop(s);
    // `onPasswordSet`: phones paired under the old password are unpaired; Bonjour once a phone could use this Mac.
    crate::mobile::password_set(changing);
    let said = match changing {
        true => "Dashboard password changed from this computer",
        false => "Dashboard password set from this computer",
    };
    eprintln!("[auth] {said}");
    let body = obj(vec![
        ("success", Json::Bool(true)),
        ("passwordEnabled", Json::Bool(true)),
        ("changed", Json::Bool(changing)),
        ("expiresIn", num(TOKEN_TTL_SECONDS as f64)),
    ]);
    no_store(with_cookie(answer(StatusCode::OK, body), &token, &h, tls))
}

/// `z.object({ current?: string ≤ 256, password: string 1..256 }).strict()`.
fn password_body(o: &Object) -> Option<(Option<String>, String)> {
    let mut current = None;
    let mut password = None;
    for (k, v) in o.iter() {
        let key = String::from_utf16_lossy(&k);
        let Json::Str(t) = v else {
            return None;
        };
        if t.len() > MAX_PASSWORD_LENGTH {
            return None;
        }
        let value = String::from_utf16_lossy(t);
        match key.as_str() {
            "current" => current = Some(value),
            "password" if !t.is_empty() => password = Some(value),
            _ => return None,
        }
    }
    Some((current, password?))
}
