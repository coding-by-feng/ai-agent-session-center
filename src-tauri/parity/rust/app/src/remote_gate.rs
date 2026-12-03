//! With `LITEPLUS_AUTH=1` (plan lite-plus-p4p5.md, S2), the front door's own gate before every route: Node's
//! `authMiddleware` and `phoneProfile` table on `/api` (`authManager.ts`, `mobile/phoneProfile.ts`), and the socket
//! gate (`index.ts`, `wss.on('connection')`). A request it lets through carries a [`Caller`], which Rust's routes
//! read instead of guessing from headers ([`crate::local::is_plain_local`]). Off, nothing here runs.
//!
//! What a paired phone may do beyond the table's `allow` (typing, launching, files, budgets) comes with its routes
//! (S5): until then a phone request whose rule is anything else is refused like a missing route.
use axum::extract::ws::{CloseFrame, Message, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Request};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use liteplus_server::access::{PhoneRule, phone_rule_for};

/// Who a request comes from, as the gate judged it.
#[derive(Clone, Debug)]
pub struct Caller {
    /// `isLocalRequest`: this machine, talking to the main listener directly.
    pub local: bool,
    /// The paired phone whose token it carries.
    pub device: Option<String>,
}

/// `REMOTE_REQUIRES_PASSWORD` (authManager.ts), with `setPasswordCommand()` of a desktop edition.
pub(crate) const REMOTE_REQUIRES_PASSWORD: &str = "This dashboard is not reachable from other devices until a password is set. \
     Run `npm run set-password` on the host machine to configure one.";

fn answer(status: StatusCode, body: &str) -> Response {
    let mut res = crate::native::json(body.to_string());
    *res.status_mut() = status;
    res
}

/// Express's `app.use(prefix)`: the prefix, case aside, then the end or a `/`.
fn under(path: &str, prefix: &str) -> bool {
    path.len() >= prefix.len()
        && path.is_char_boundary(prefix.len())
        && path[..prefix.len()].eq_ignore_ascii_case(prefix)
        && matches!(path.as_bytes().get(prefix.len()), None | Some(b'/'))
}

/// An exact Express route (not strict): the path, case aside, with one trailing slash at most.
fn exactly(path: &str, route: &str) -> bool {
    let path = path
        .strip_suffix('/')
        .filter(|p| !p.is_empty())
        .unwrap_or(path);
    path.eq_ignore_ascii_case(route)
}

/// Mounted in `index.ts` before `authMiddleware`: each gates itself.
fn before_auth(path: &str) -> bool {
    [
        "/api/auth/status",
        "/api/auth/login",
        "/api/auth/refresh",
        "/api/auth/logout",
    ]
    .iter()
    .any(|r| exactly(path, r))
        || ["/api/auth/password", "/api/hooks", "/api/mobile"]
            .iter()
            .any(|p| under(path, p))
}

/// Mounted with `authMiddleware` but not the phone profile.
fn without_phone_profile(path: &str) -> bool {
    under(path, "/api/resources") || under(path, "/api/project-transfer")
}

/// `authMiddleware` for a request it covers: who it is, or the answer that refuses it.
pub(crate) fn judge(req: &Request) -> Result<Caller, Box<Response>> {
    let local = crate::local::is_local(req);
    if !crate::signin::password_enabled() {
        if !local {
            let body = format!(
                "{{\"error\":{},\"code\":\"REMOTE_PASSWORD_REQUIRED\"}}",
                quoted(REMOTE_REQUIRES_PASSWORD)
            );
            return Err(Box::new(answer(StatusCode::FORBIDDEN, &body)));
        }
        return Ok(Caller {
            local,
            device: None,
        });
    }
    // The owner token (ownerToken.ts) is written only by a headless server or on request: Lite Plus writes none.
    let token = token_of(req.headers(), &req.uri().to_string());
    if !crate::signin::valid(token.as_deref()) {
        return Err(Box::new(answer(
            StatusCode::UNAUTHORIZED,
            "{\"error\":\"Unauthorized\"}",
        )));
    }
    Ok(Caller {
        local,
        device: crate::signin::device_of(token.as_deref()),
    })
}

fn token_of(h: &HeaderMap, url: &str) -> Option<String> {
    crate::signin::request_token(h, url)
}

fn quoted(text: &str) -> String {
    String::from_utf16_lossy(&liteplus_jsjson::stringify(&liteplus_jsjson::Json::Str(
        liteplus_jsjson::units(text),
    )))
}

/// `phoneProfile`: a phone's request off the table, or on it with a rule not ported yet, answers like a
/// missing route.
async fn phone_refusal(method: &str, uri: &axum::http::Uri, phone: &str) -> Option<Response> {
    // `req.path` below the `/api` mount.
    let rest = &uri.path()["/api".len()..];
    let rest = if rest.is_empty() { "/" } else { rest };
    match phone_rule_for(method, rest) {
        Some(PhoneRule::Allow) => None,
        Some(PhoneRule::Folders) => folders_refusal(uri, phone),
        Some(PhoneRule::Prompt) => over_budget(&PROMPTS, phone, PHONE_PROMPTS_PER_MINUTE).then(|| {
            let wait = retry_after(&PROMPTS, phone);
            answer(
                StatusCode::TOO_MANY_REQUESTS,
                &format!(
                    "{{\"error\":\"This phone sent a lot of prompts in the last minute. Wait a moment and try again.\",\"code\":\"PHONE_PROMPT_LIMIT\",\"retryAfter\":{wait}}}"
                ),
            )
        }),
        // `answer`: only a shared session, whose own terminal runs an agent.
        Some(PhoneRule::Answer) => {
            let id = rest.split('/').nth(2).unwrap_or_default();
            let id = liteplus_server::remote_guard::decode(id);
            if !crate::visibility::can_see(&id) {
                return Some(answer(
                    StatusCode::NOT_FOUND,
                    "{\"error\":\"Not found\",\"code\":\"PHONE_NOT_ALLOWED\"}",
                ));
            }
            let terminal = crate::closing::resolve(&id)
                .and_then(|id| crate::closing::card(&id))
                .and_then(|c| match c.get(&liteplus_jsjson::units("terminalId")) {
                    Some(liteplus_jsjson::Json::Str(t)) if !t.is_empty() => Some(String::from_utf16_lossy(t)),
                    _ => None,
                });
            let running = match terminal {
                Some(t) => agent_in_front(t).await,
                None => false,
            };
            (!running).then(|| {
                answer(
                    StatusCode::CONFLICT,
                    "{\"error\":\"A phone can answer only while the agent is running\",\"code\":\"AGENT_NOT_RUNNING\"}",
                )
            })
        }
        // `terminal`: never an ops shell (`decodeURIComponent(req.path.split('/')[2])`); `type` also only while the
        // terminal's foreground program is an agent.
        Some(rule @ (PhoneRule::Terminal | PhoneRule::Type)) => {
            let id = rest.split('/').nth(2).unwrap_or_default();
            let id = liteplus_server::remote_guard::decode(id);
            if crate::terminals::is_ops(&id) {
                return Some(answer(
                    StatusCode::NOT_FOUND,
                    "{\"error\":\"Not found\",\"code\":\"PHONE_NOT_ALLOWED\"}",
                ));
            }
            if rule == PhoneRule::Type && !agent_in_front(id).await {
                return Some(answer(
                    StatusCode::CONFLICT,
                    "{\"error\":\"A phone can type only while the agent is running\",\"code\":\"AGENT_NOT_RUNNING\"}",
                ));
            }
            None
        }
        _ => Some(answer(
            StatusCode::NOT_FOUND,
            "{\"error\":\"Not found\",\"code\":\"PHONE_NOT_ALLOWED\"}",
        )),
    }
}

/// `isAgentProcessName(getForegroundProcess(id))`.
async fn agent_in_front(terminal: String) -> bool {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let asked = tokio::task::spawn_blocking(move || crate::terminals::foreground(&terminal));
    let name = asked.await.ok().flatten();
    name.is_some_and(|n| liteplus_server::codex_ready::is_agent_process(&n, &home))
}

/// `PHONE_FOLDER_LISTS_PER_MINUTE`, counted per phone over `BUDGET_WINDOW_MS`.
const PHONE_FOLDER_LISTS_PER_MINUTE: u32 = 60;
const BUDGET_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);
/// `PHONE_PROMPTS_PER_MINUTE`.
const PHONE_PROMPTS_PER_MINUTE: u32 = 20;
type Buckets = std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, u32)>>,
>;
static FOLDER_LISTS: Buckets = std::sync::LazyLock::new(Default::default);
static PROMPTS: Buckets = std::sync::LazyLock::new(Default::default);

/// `retryAfter`: whole seconds until this phone's budget starts over (at least one).
fn retry_after(buckets: &Buckets, phone: &str) -> u64 {
    let buckets = buckets.lock().unwrap_or_else(|p| p.into_inner());
    let Some((start, _)) = buckets.get(phone) else {
        return 0;
    };
    let left = BUDGET_WINDOW.saturating_sub(start.elapsed()).as_millis() as u64;
    left.div_ceil(1000).max(1)
}

/// `overBudget`: one more in this phone's current minute; true past the limit.
fn over_budget(buckets: &Buckets, phone: &str, limit: u32) -> bool {
    let mut buckets = buckets.lock().unwrap_or_else(|p| p.into_inner());
    let now = std::time::Instant::now();
    match buckets.get_mut(phone) {
        Some((start, count)) if now.duration_since(*start) < BUDGET_WINDOW => {
            *count += 1;
            *count > limit
        }
        _ => {
            buckets.insert(phone.to_string(), (now, 1));
            false
        }
    }
}

/// The `folders` rule: the path as written must be a folder under the home that is not hidden or private (the
/// route checks where it really leads), and a phone lists at most 60 a minute.
fn folders_refusal(uri: &axum::http::Uri, phone: &str) -> Option<Response> {
    let requested = uri
        .query()
        .and_then(|q| form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "path"))
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();
    let home = std::env::var("HOME").unwrap_or_default();
    if liteplus_server::folders::written_folder(&requested, &home).is_none() {
        return Some(answer(
            StatusCode::NOT_FOUND,
            "{\"error\":\"Not found\",\"code\":\"PHONE_NOT_ALLOWED\"}",
        ));
    }
    over_budget(&FOLDER_LISTS, phone, PHONE_FOLDER_LISTS_PER_MINUTE).then(|| {
        answer(
            StatusCode::TOO_MANY_REQUESTS,
            "{\"error\":\"Too many folder lists from this phone; try again in a minute\",\"code\":\"PHONE_RATE_LIMITED\"}",
        )
    })
}

/// The socket gate: an Origin naming another host, then the password (4001) or, without one, a remote device
/// (4003).
fn socket_refusal(req: &Request) -> Option<(u16, &'static str)> {
    let h = req.headers();
    let text = |name: &str| {
        h.get(name)
            .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
    };
    if let (Some(origin), Some(host)) = (text("origin"), text("host")) {
        match reqwest::Url::parse(&origin) {
            Ok(u) => {
                let named = match (u.host_str(), u.port()) {
                    (Some(n), Some(p)) => format!("{n}:{p}"),
                    (Some(n), None) => n.to_string(),
                    _ => String::new(),
                };
                if named != host {
                    return Some((4003, "Forbidden: origin mismatch"));
                }
            }
            Err(_) => return Some((4003, "Forbidden: invalid origin")),
        }
    }
    if crate::signin::password_enabled() {
        let cookie = h
            .get_all("cookie")
            .iter()
            .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
            .collect::<Vec<_>>()
            .join("; ");
        let token = liteplus_server::auth::cookie_token(
            Some(&cookie).filter(|c| !c.is_empty()).map(|c| c.as_str()),
        )
        .or_else(|| token_of(h, &req.uri().to_string()));
        return (!crate::signin::valid(token.as_deref())).then_some((4001, "Unauthorized"));
    }
    (!crate::local::is_local(req))
        .then_some((4003, "Forbidden: set a password to allow remote devices"))
}

/// The token a socket signs in with: the cookie's, else the request's (`parseCookieToken(…) ?? extractToken(req)`).
pub fn socket_token(req: &Request) -> Option<String> {
    let h = req.headers();
    let cookie = h
        .get_all("cookie")
        .iter()
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
        .collect::<Vec<_>>()
        .join("; ");
    liteplus_server::auth::cookie_token(Some(&cookie).filter(|c| !c.is_empty()).map(|c| c.as_str()))
        .or_else(|| token_of(h, &req.uri().to_string()))
}

/// Accepts the socket, then closes it with Node's code, as Node does.
async fn close_socket(req: Request, code: u16, reason: &'static str) -> Response {
    let (mut parts, _) = req.into_parts();
    match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(upgrade) => upgrade.on_upgrade(move |mut socket| async move {
            let frame = CloseFrame {
                code,
                reason: reason.into(),
            };
            let _ = socket.send(Message::Close(Some(frame))).await;
        }),
        Err(rejection) => rejection.into_response(),
    }
}

fn is_upgrade(h: &HeaderMap) -> bool {
    h.get("upgrade")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// The layer before every route.
pub async fn gate(mut req: Request, next: Next) -> Response {
    if !crate::signin::on() {
        return next.run(req).await;
    }
    if is_upgrade(req.headers()) {
        if let Some((code, reason)) = socket_refusal(&req) {
            return close_socket(req, code, reason).await;
        }
        let local = crate::local::is_local(&req);
        req.extensions_mut().insert(Caller {
            local,
            device: None,
        });
        return next.run(req).await;
    }
    let path = req.uri().path().to_string();
    if !under(&path, "/api") || before_auth(&path) {
        let local = crate::local::is_local(&req);
        req.extensions_mut().insert(Caller {
            local,
            device: None,
        });
        return next.run(req).await;
    }
    let caller = match judge(&req) {
        Ok(c) => c,
        Err(refused) => return json_first(req, *refused).await,
    };
    if caller.device.is_some()
        && !without_phone_profile(&path)
        && let Some(refused) = phone_refusal(
            req.method().as_ref(),
            &req.uri().clone(),
            caller.device.as_deref().unwrap_or(""),
        )
        .await
    {
        return json_first(req, refused).await;
    }
    // Node's visibility gates (apiRouter.ts and the routers before it), for a phone and a remote browser alike.
    if !caller.local {
        // A JSON body is read first, to be looked at again when the gate refuses.
        let json = crate::local::is_json_kind(req.headers());
        let (parts, body) = req.into_parts();
        let (asked, kept) = match json {
            true => match crate::gate::read(body, 50 * 1024 * 1024).await {
                Ok(bytes) => {
                    let again = (parts.clone(), bytes.clone());
                    let body = axum::body::Body::from(bytes);
                    (Request::from_parts(parts, body), Some(again))
                }
                Err(()) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
            },
            false => (Request::from_parts(parts, body), None),
        };
        req = match crate::visibility::check(asked).await {
            Ok(req) => req,
            Err(refused) => match kept {
                Some((parts, bytes)) => {
                    let again = Request::from_parts(parts, axum::body::Body::from(bytes));
                    return json_first(again, *refused).await;
                }
                None => return *refused,
            },
        };
    }
    req.extensions_mut().insert(caller);
    next.run(req).await
}

/// A refusal, unless the body is JSON that Express can't read: `express.json()` runs before every gate, and answers
/// that with its 400 page first.
async fn json_first(req: Request, refused: Response) -> Response {
    let headers = req.headers().clone();
    match crate::gate::read(req.into_body(), 50 * 1024 * 1024).await {
        Ok(bytes) => match crate::local::express_body(&headers, &bytes) {
            Ok(_) => refused,
            Err(page) => *page,
        },
        Err(()) => refused,
    }
}

/// With `LITEPLUS_AUTH=1`: a remote client the gate let through (signed in). Only routes that answer remote
/// clients the way Node does (visibility applied) may serve it; the rest still go to the original.
pub fn is_remote_caller(req: &Request) -> bool {
    crate::signin::on() && req.extensions().get::<Caller>().is_some_and(|c| !c.local)
}

/// The remote-only listener's mark on every request it accepted (`markRemoteOnlyServer`).
pub async fn mark_remote(mut req: Request, next: Next) -> Response {
    req.extensions_mut().insert(crate::local::RemoteOnly);
    next.run(req).await
}

/// `resolveRemoteListenerPort`: `AASC_REMOTE_LISTENER_PORT` (when not blank) over the config's
/// `remoteListenerPort`; none when off, invalid or the main port.
pub fn remote_listener_port(env: Option<&str>, config: Option<f64>, main: u16) -> Option<u16> {
    let raw = match env.filter(|v| !v.trim().is_empty()) {
        Some(v) => Some(js_number(v)),
        None => config,
    }?;
    if raw.fract() != 0.0 || !(1.0..=65535.0).contains(&raw) {
        eprintln!("[remote-listener] Ignoring invalid remote listener port: {raw}");
        return None;
    }
    let port = raw as u16;
    if port == main {
        eprintln!(
            "[remote-listener] Remote listener port {port} equals the main port; not starting it"
        );
        return None;
    }
    Some(port)
}

/// JS `Number(text)` for the shapes a port is written in (decimal, exponent, 0x/0o/0b); anything else is NaN.
fn js_number(text: &str) -> f64 {
    let t = text.trim();
    let radix = |p: &str, r: u32| {
        t.strip_prefix(p)
            .or_else(|| t.strip_prefix(&p.to_uppercase()))
            .map(|d| u64::from_str_radix(d, r).map_or(f64::NAN, |n| n as f64))
    };
    radix("0x", 16)
        .or_else(|| radix("0o", 8))
        .or_else(|| radix("0b", 2))
        .unwrap_or_else(|| {
            let decimal = t
                .bytes()
                .all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b));
            if decimal {
                t.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mounts_like_express() {
        assert!(under("/api", "/api"));
        assert!(under("/API/sessions", "/api"));
        assert!(!under("/apix", "/api"));
        assert!(before_auth("/api/auth/status/"));
        assert!(before_auth("/API/Hooks/x"));
        assert!(!before_auth("/api/auth/statusx"));
        assert!(!before_auth("/api/sessions"));
        assert!(without_phone_profile("/api/resources/library"));
    }

    #[test]
    fn remote_port_like_node() {
        assert_eq!(
            remote_listener_port(Some("4000"), Some(5000.0), 3333),
            Some(4000)
        );
        assert_eq!(
            remote_listener_port(Some(" "), Some(5000.0), 3333),
            Some(5000)
        );
        assert_eq!(remote_listener_port(None, None, 3333), None);
        assert_eq!(remote_listener_port(Some("3333"), None, 3333), None);
        assert_eq!(remote_listener_port(Some("70000"), None, 3333), None);
        assert_eq!(remote_listener_port(Some("4.5"), None, 3333), None);
        assert_eq!(remote_listener_port(Some("abc"), None, 3333), None);
    }
}
