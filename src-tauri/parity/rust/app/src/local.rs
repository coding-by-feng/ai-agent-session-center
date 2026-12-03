//! A conservative `isLocalRequest` (`server/requestLocality.ts`) for routes Node gates for remote
//! clients: Rust answers only a request that is plainly this machine talking to itself; anything
//! else goes to the original, whose gates decide. The front door listens on 127.0.0.1 only, so
//! the peer is always loopback.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue};

use crate::original::Original;

/// The original asks for no sign-in: no password set, and not hosted. Until it says so, and while it does
/// not, every request is its own to answer (Node's loopback requests need the password too).
static OPEN: AtomicBool = AtomicBool::new(false);
/// How many requests that may change the sign-in have begun, and how many of them are not over.
static CHANGES: Mutex<(u64, u64)> = Mutex::new((0, 0));
const ASK_AGAIN: Duration = Duration::from_millis(500);

pub fn is_open() -> bool {
    OPEN.load(Ordering::SeqCst)
}

/// A request that may change the sign-in begins: until it is over, every request is the original's.
pub fn change_begins() {
    if let Ok(mut changes) = CHANGES.lock() {
        *changes = (changes.0 + 1, changes.1 + 1);
        OPEN.store(false, Ordering::SeqCst);
    }
}

pub fn change_ends() {
    if let Ok(mut changes) = CHANGES.lock() {
        changes.1 = changes.1.saturating_sub(1);
    }
}

/// Asks the original whether it wants a sign-in: at the start, and after a password was set or changed. An answer
/// that another change overtook says nothing.
pub async fn ask_about_sign_in(node: &Original) {
    loop {
        let Some(asked_at) = CHANGES.lock().ok().map(|c| *c).filter(|c| c.1 == 0) else {
            return;
        };
        let said = node.get_text("/api/auth/status").await;
        if let Ok(now) = CHANGES.lock() {
            if *now != asked_at {
                return;
            }
            if let Some(said) = said {
                let open = said.contains("\"passwordRequired\":false");
                return OPEN.store(open, Ordering::SeqCst);
            }
        }
        tokio::time::sleep(ASK_AGAIN).await;
    }
}

const FORWARDING_HEADERS: [&str; 14] = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-real-ip",
    "x-client-ip",
    "true-client-ip",
    "cf-connecting-ip",
    "cf-ray",
    "cf-visitor",
    "tailscale-user-login",
    "tailscale-user-name",
    "via",
];
const LOOPBACK: [&str; 3] = ["localhost", "127.0.0.1", "[::1]"];

/// `hostHeaderName` for the loopback names only: `name` or `name:port`.
fn loopback_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    LOOPBACK.iter().any(|name| {
        host.strip_prefix(name).is_some_and(|rest| {
            rest.is_empty()
                || rest.strip_prefix(':').is_some_and(|p| {
                    (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit())
                })
        })
    })
}

/// An Origin of `http(s)://<loopback name>[:port]` exactly (any other shape: not plain).
fn loopback_origin(origin: &str) -> bool {
    let rest = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"));
    rest.is_some_and(loopback_host)
}

fn header<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).map(|v| v.to_str().unwrap_or("\u{FFFD}"))
}

/// Sent by a page of another site.
pub fn is_cross_site(h: &HeaderMap) -> bool {
    header(h, "sec-fetch-site").is_some_and(|s| s.eq_ignore_ascii_case("cross-site"))
}

/// Node's rule for a socket: it has no Origin, or the one of the host it asked.
pub fn is_own_origin(h: &HeaderMap) -> bool {
    let Some(origin) = header(h, "origin") else {
        return true;
    };
    let host = reqwest::Url::parse(origin).ok().and_then(|o| {
        let port = o.port().map_or_else(String::new, |p| format!(":{p}"));
        Some(format!("{}{port}", o.host_str()?))
    });
    host.is_some() && host.as_deref() == header(h, "host")
}

/// Rust may answer it as this machine's own request. With `LITEPLUS_AUTH=1` that is the gate's verdict
/// (`remote_gate.rs`: signed in or no password needed, and local); off, only an open original and a request with
/// no credentials. Either way its body must be plain UTF-8 for Rust's readers.
pub fn is_plain_local(req: &Request) -> bool {
    if crate::signin::on() {
        return is_plain_text(req.headers())
            && req
                .extensions()
                .get::<crate::remote_gate::Caller>()
                .is_some_and(|c| c.local);
    }
    is_open() && is_from_here(req)
}

/// With `LITEPLUS_AUTH=1`: a remote client the gate let through (signed in, past the phone table and the
/// visibility gates), with a body Rust can read.
pub fn is_gated_remote(req: &Request) -> bool {
    crate::signin::on()
        && is_plain_text(req.headers())
        && req
            .extensions()
            .get::<crate::remote_gate::Caller>()
            .is_some_and(|c| !c.local)
}

/// Express's finalhandler page for a body-parser SyntaxError, as the packaged (production) Node sends it.
pub fn bad_json() -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::BAD_REQUEST,
        [
            (axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (axum::http::header::CONTENT_SECURITY_POLICY, "default-src 'none'"),
            (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Error</title>\n</head>\n<body>\n<pre>Bad Request</pre>\n</body>\n</html>\n",
    )
        .into_response()
}

/// `req.body` as `express.json()` leaves it: none without a JSON body, its 400 page for one that is not an object or
/// an array.
pub fn express_body(
    headers: &HeaderMap,
    bytes: &[u8],
) -> Result<Option<liteplus_jsjson::Json>, Box<axum::response::Response>> {
    use liteplus_jsjson::Json;
    if !is_json_kind(headers) || bytes.is_empty() {
        return Ok(None);
    }
    let text = std::str::from_utf8(bytes).ok();
    match text.and_then(|t| liteplus_jsjson::parse(&liteplus_jsjson::units(t))) {
        Some(j @ (Json::Obj(_) | Json::Arr(_))) => Ok(Some(j)),
        _ => Err(Box::new(bad_json())),
    }
}

/// A route ported for remote clients answers this request: plainly local, or a gated remote client.
pub fn is_served(req: &Request) -> bool {
    is_plain_local(req) || is_gated_remote(req)
}

/// The paired phone a gated remote request came from (the phone table and its filters apply), if any.
pub fn phone_of(req: &Request) -> Option<String> {
    req.extensions()
        .get::<crate::remote_gate::Caller>()
        .filter(|c| !c.local)
        .and_then(|c| c.device.clone())
}

/// Its body is as it was sent, in UTF-8: one that is packed or in another charset is Node's to read.
fn is_plain_text(h: &HeaderMap) -> bool {
    let plain = |v: &str| v.trim().eq_ignore_ascii_case("identity");
    let packed = |v: &HeaderValue| !v.to_str().is_ok_and(plain);
    if h.get_all("content-encoding").iter().any(packed) {
        return false;
    }
    let kind = header(h, "content-type").unwrap_or("").to_ascii_lowercase();
    let charset = kind.split_once("charset").map(|(_, c)| c.trim_start());
    charset.is_none_or(|c| {
        let c = c
            .trim_start_matches('=')
            .trim_start()
            .trim_start_matches('"');
        let c = c.split(['"', ';', ' ']).next();
        c == Some("utf-8")
    })
}

/// Marks a request the remote-only listener accepted (S2): never this machine, whatever it says.
#[derive(Clone, Copy)]
pub struct RemoteOnly;

/// `hostHeaderName`: `name`, `name:port` or `[v6]:port`, lowercased; none when malformed.
fn host_name(host: &str) -> Option<String> {
    static HOST: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)^(\[[0-9a-f:.]+\]|[^:\[\]\s]+)(?::[0-9]{1,5})?$")
            .expect("fixed pattern")
    });
    HOST.captures(host).map(|c| c[1].to_lowercase())
}

/// Node's header as Express sees it: Host keeps the first value, Origin and Sec-Fetch-Site join theirs with ", ".
fn node_header(h: &HeaderMap, name: &str) -> Option<String> {
    let all: Vec<String> = h
        .get_all(name)
        .iter()
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
        .collect();
    match (name, all.is_empty()) {
        (_, true) => None,
        ("host", false) => all.into_iter().next(),
        _ => Some(all.join(", ")),
    }
}

/// `isLocalRequest(req)`: the remote-only listener, a forwarding header, a peer off loopback (the front door
/// listens on loopback), a Host, Origin or Sec-Fetch-Site naming anything but this machine: all remote.
pub fn is_local(req: &Request) -> bool {
    let h = req.headers();
    if req.extensions().get::<RemoteOnly>().is_some() {
        return false;
    }
    // `isLoopbackAddress(peer)`: known once the listener records it (LITEPLUS_AUTH=1); else the loopback listener's.
    let peer = peer_of(req).map(|p| p.addr.ip());
    if peer.is_some_and(|ip| !is_loopback(ip)) {
        return false;
    }
    if FORWARDING_HEADERS.iter().any(|n| h.contains_key(*n)) {
        return false;
    }
    let host = node_header(h, "host").and_then(|v| host_name(&v));
    if !host.is_some_and(|n| LOOPBACK.contains(&n.as_str())) {
        return false;
    }
    if let Some(origin) = node_header(h, "origin") {
        let named = reqwest::Url::parse(&origin)
            .ok()
            .and_then(|u| u.host_str().map(str::to_lowercase));
        if !named.is_some_and(|n| LOOPBACK.contains(&n.as_str())) {
            return false;
        }
    }
    node_header(h, "sec-fetch-site").is_none_or(|s| s.to_lowercase() != "cross-site")
}

/// `isLoopbackAddress`: exactly 127.0.0.1 or ::1 (also as ::ffff:127.0.0.1), as Node compares the text.
fn is_loopback(ip: std::net::IpAddr) -> bool {
    let home = std::net::Ipv4Addr::LOCALHOST;
    match ip {
        std::net::IpAddr::V4(v4) => v4 == home,
        std::net::IpAddr::V6(v6) => v6.is_loopback() || v6.to_ipv4_mapped() == Some(home),
    }
}

/// The connection a request came on, when the listener records it (LITEPLUS_AUTH=1).
pub fn peer_of(req: &Request) -> Option<crate::lan_tls::Peer> {
    req.extensions()
        .get::<axum::extract::ConnectInfo<crate::lan_tls::Peer>>()
        .map(|c| c.0)
}

/// `req.secure`: the connection is TLS (home-network HTTPS, lan_tls.rs).
pub fn is_tls(req: &Request) -> bool {
    peer_of(req).is_some_and(|p| p.tls)
}

/// `AASC_TRUST_PROXY=1` / `0` over `"trustForwardedFor": true` in server-config.json, read once at the start.
fn trust_forwarded_for() -> bool {
    use liteplus_jsjson::{Json, parse, units};
    static TRUST: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| {
        match std::env::var("AASC_TRUST_PROXY").as_deref() {
            Ok("1") => return true,
            Ok("0") => return false,
            _ => {}
        }
        let file = std::env::var_os("LITEPLUS_DATA_DIR").and_then(|d| {
            std::fs::read_to_string(std::path::Path::new(&d).join("server-config.json")).ok()
        });
        match file.and_then(|t| parse(&units(&t))) {
            Some(Json::Obj(o)) => {
                matches!(o.get(&units("trustForwardedFor")), Some(Json::Bool(true)))
            }
            _ => false,
        }
    });
    *TRUST
}

/// `rateLimitAddress`: the peer; on the remote-only listener behind a trusted proxy, the last `X-Forwarded-For`
/// entry (the one the proxy appended), marked as such.
pub fn client_ip(req: &Request) -> String {
    let peer = peer_of(req).map_or_else(|| "127.0.0.1".to_string(), |p| p.addr.ip().to_string());
    if !trust_forwarded_for() || req.extensions().get::<RemoteOnly>().is_none() {
        return peer;
    }
    let joined: Vec<&str> = req
        .headers()
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .collect();
    let joined = joined.join(", ");
    let last = joined.rsplit(',').next().unwrap_or("").trim();
    match last.parse::<std::net::IpAddr>() {
        Ok(_) => format!("{}{last}", liteplus_server::auth::PROXIED_KEY_PREFIX),
        Err(_) => peer,
    }
}

/// Express's `req.is('application/json')`: a body is there (type-is `hasbody`: a Transfer-Encoding, or a
/// Content-Length `Number()` reads, 0 included) and its type is exactly that.
pub fn is_json_kind(h: &HeaderMap) -> bool {
    let has_body = h.contains_key("transfer-encoding")
        || header(h, "content-length")
            .is_some_and(|n| n.trim().is_empty() || n.trim().parse::<f64>().is_ok());
    let kind = header(h, "content-type").unwrap_or("");
    has_body
        && kind
            .split(';')
            .next()
            .is_some_and(|k| k.trim().eq_ignore_ascii_case("application/json"))
}

/// The same for a route that never asks for a sign-in (the hooks').
pub fn is_from_here(req: &Request) -> bool {
    let h = req.headers();
    if !is_plain_text(h) {
        return false;
    }
    if FORWARDING_HEADERS.iter().any(|n| h.contains_key(*n)) {
        return false;
    }
    // A hosted session never gains host rights; without knowing the hosted config, any credential
    // sends the request to the original.
    let token = |v: &[u8]| v.windows(11).any(|w| w == b"auth_token=");
    let query = req.uri().query().unwrap_or("");
    if h.get_all("cookie").iter().any(|v| token(v.as_bytes()))
        || h.contains_key("authorization")
        || query.contains("token=")
    {
        return false;
    }
    // Node joins the values of a header sent twice; nobody plain sends one.
    let once = |name| h.get_all(name).iter().count() <= 1;
    if !once("origin") || !once("sec-fetch-site") {
        return false;
    }
    if !header(h, "host").is_some_and(loopback_host) {
        return false;
    }
    if header(h, "origin").is_some_and(|o| !loopback_origin(o)) {
        return false;
    }
    !is_cross_site(h)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(headers: &[(&str, &str)]) -> Request {
        let mut b = Request::get("/x");
        for (k, v) in headers {
            b = b.header(*k, *v);
        }
        b.body(axum::body::Body::empty()).unwrap_or_default()
    }

    #[test]
    fn is_local_reads_host_like_node() {
        assert_eq!(host_name("LocalHost:3333").as_deref(), Some("localhost"));
        assert_eq!(host_name("[::1]:80").as_deref(), Some("[::1]"));
        assert_eq!(host_name("a b"), None);
        assert_eq!(host_name("x:123456"), None);
        assert!(is_local(&req(&[("host", "127.0.0.1:3333")])));
        assert!(!is_local(&req(&[("host", "evil.test")])));
        assert!(!is_local(&req(&[
            ("host", "localhost"),
            ("sec-fetch-site", "cross-site")
        ])));
        assert!(!is_local(&req(&[
            ("host", "localhost"),
            ("origin", "http://evil.test")
        ])));
    }

    #[test]
    fn only_plain_local() {
        assert!(is_from_here(&req(&[("host", "127.0.0.1:3333")])));
        assert!(is_from_here(&req(&[
            ("host", "LOCALHOST"),
            ("origin", "http://localhost:5173")
        ])));
        assert!(!is_from_here(&req(&[("host", "evil.test:3333")])));
        assert!(!is_from_here(&req(&[
            ("host", "127.0.0.1"),
            ("x-forwarded-for", "1.2.3.4")
        ])));
        assert!(!is_from_here(&req(&[
            ("host", "127.0.0.1"),
            ("origin", "https://evil.test")
        ])));
        assert!(!is_from_here(&req(&[
            ("host", "127.0.0.1"),
            ("sec-fetch-site", "cross-site")
        ])));
        assert!(!is_from_here(&req(&[
            ("host", "127.0.0.1"),
            ("cookie", "a=1; auth_token=x")
        ])));
        let second = [
            ("host", "127.0.0.1"),
            ("cookie", "a=1"),
            ("cookie", "auth_token=x"),
        ];
        assert!(!is_from_here(&req(&second)));
        let origins = [
            ("host", "127.0.0.1"),
            ("origin", "http://localhost"),
            ("origin", "https://evil.test"),
        ];
        assert!(!is_from_here(&req(&origins)));
        assert!(!is_plain_local(&req(&[("host", "127.0.0.1")])));
        assert!(!is_from_here(&req(&[])));
        assert!(!is_from_here(&req(&[("host", "127.0.0.1:")])));
    }
}
