//! A conservative `isLocalRequest` (`server/requestLocality.ts`) for routes Node gates for remote
//! clients: Rust answers only a request that is plainly this machine talking to itself; anything
//! else goes to the original, whose gates decide. The front door listens on 127.0.0.1 only, so
//! the peer is always loopback.
use axum::extract::Request;
use axum::http::HeaderMap;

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

pub fn is_plain_local(req: &Request) -> bool {
    let h = req.headers();
    if FORWARDING_HEADERS.iter().any(|n| h.contains_key(*n)) {
        return false;
    }
    // A hosted session never gains host rights; without knowing the hosted config, any credential
    // sends the request to the original.
    let cookie = header(h, "cookie").unwrap_or("");
    if cookie.contains("auth_token=")
        || h.contains_key("authorization")
        || req.uri().query().unwrap_or("").contains("token=")
    {
        return false;
    }
    if !header(h, "host").is_some_and(loopback_host) {
        return false;
    }
    if header(h, "origin").is_some_and(|o| !loopback_origin(o)) {
        return false;
    }
    !header(h, "sec-fetch-site").is_some_and(|s| s.eq_ignore_ascii_case("cross-site"))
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
    fn only_plain_local() {
        assert!(is_plain_local(&req(&[("host", "127.0.0.1:3333")])));
        assert!(is_plain_local(&req(&[
            ("host", "LOCALHOST"),
            ("origin", "http://localhost:5173")
        ])));
        assert!(!is_plain_local(&req(&[("host", "evil.test:3333")])));
        assert!(!is_plain_local(&req(&[
            ("host", "127.0.0.1"),
            ("x-forwarded-for", "1.2.3.4")
        ])));
        assert!(!is_plain_local(&req(&[
            ("host", "127.0.0.1"),
            ("origin", "https://evil.test")
        ])));
        assert!(!is_plain_local(&req(&[
            ("host", "127.0.0.1"),
            ("sec-fetch-site", "cross-site")
        ])));
        assert!(!is_plain_local(&req(&[
            ("host", "127.0.0.1"),
            ("cookie", "a=1; auth_token=x")
        ])));
        assert!(!is_plain_local(&req(&[])));
        assert!(!is_plain_local(&req(&[("host", "127.0.0.1:")])));
    }
}
