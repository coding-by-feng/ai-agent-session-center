//! Routes Rust answers itself, ahead of the fallback to the Node original. Hand-written (the
//! routes come from `liteplus-server`, not from rust-anything units), so `app wire` never rewrites
//! this file. Each response gets the headers `server/index.ts` sets on every answer.
use std::sync::LazyLock;
use std::time::Instant;

use axum::Router;
use axum::http::{HeaderName, HeaderValue, header};
use axum::middleware::map_response;
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use crate::original::Original;

static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

/// `server/index.ts`'s security headers (not hosted: `frame-ancestors 'none'`).
const SECURITY_HEADERS: [(&str, &str); 6] = [
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("x-xss-protection", "1; mode=block"),
    ("referrer-policy", "strict-origin-when-cross-origin"),
    (
        "permissions-policy",
        "camera=(), microphone=(), geolocation=()",
    ),
    (
        "content-security-policy",
        "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: blob:; font-src 'self' data: https://cdn.jsdelivr.net; worker-src 'self' blob:; frame-src 'self' blob:; frame-ancestors 'none'",
    ),
];

async fn security_headers(mut res: Response) -> Response {
    let headers = res.headers_mut();
    for (name, value) in SECURITY_HEADERS {
        headers.insert(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
    res
}

/// `res.json(...)`: Express's content type and its weak ETag (`W/"<length hex>-<sha1 base64 27>"`).
fn etag(body: &str) -> String {
    let digest = sha1_smol::Sha1::from(body.as_bytes()).digest().bytes();
    format!("W/\"{:x}-{}\"", body.len(), &base64(&digest)[..27])
}

fn json(body: String) -> Response {
    let tag = etag(&body);
    let mut res = body.into_response();
    let headers = res.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    if let Ok(tag) = HeaderValue::from_str(&tag) {
        headers.insert(header::ETAG, tag);
    }
    res
}

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(char::from(A[(n >> (18 - 6 * i) & 63) as usize]));
        }
    }
    out
}

/// `GET /api/health-check` (`server/apiRouter.ts`): `{ status: 'ok', uptime: process.uptime() }`.
async fn health_check() -> Response {
    let uptime = STARTED.elapsed().as_secs_f64();
    json(format!("{{\"status\":\"ok\",\"uptime\":{uptime}}}"))
}

pub fn router() -> Router<Original> {
    LazyLock::force(&STARTED);
    Router::new()
        .route("/api/health-check", get(health_check))
        .layer(map_response(security_headers))
}

#[cfg(test)]
mod tests {
    #[test]
    fn etag_matches_express() {
        // Express (etag 1.8): JSON.stringify({ status: 'ok' }) → W/"f-…"; base64 checked against Node.
        assert_eq!(super::base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(super::base64(b"fo"), "Zm8");
        assert_eq!(
            super::etag(r#"{"status":"ok"}"#),
            r#"W/"f-VaSQ4oDUiZblZNAEkkN+sX+q3Sg""#
        );
    }
}
