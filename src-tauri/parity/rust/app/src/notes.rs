//! Session notes routes from the Rust history (`LITEPLUS_DB`), for plainly local requests;
//! everything else goes to the original (its remote gates decide).
use axum::extract::{Request, State};
use axum::response::Response;
use liteplus_jsjson::Json;
use liteplus_server::db::Db;
use liteplus_server::notes::{self, Answer};

use crate::agenda::{Parsed, answer, body};
use crate::local::is_plain_local;
use crate::native::{DB, now_ms};
use crate::original::{self, Original};

/// `decodeURIComponent` of one path segment; `None` when Express would fail to decode it.
pub fn decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(bytes.len()), 0);
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None; // `from_str_radix` takes a sign
            }
            let hex = std::str::from_utf8(hex).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The `:id` segment at `index` of the path (`/api/db/sessions/<id>/notes` → 4).
pub fn param(req: &Request, index: usize) -> Option<String> {
    let part = req.uri().path().split('/').nth(index);
    part.filter(|part| !part.is_empty()).and_then(decode)
}

async fn run(
    node: Original,
    req: Request,
    index: usize,
    with_body: bool,
    f: impl FnOnce(&Db, &str, Option<&Json>) -> Answer,
) -> Response {
    let Some(id) = param(&req, index).filter(|_| DB.is_some() && is_plain_local(&req)) else {
        return original::proxy(State(node), req).await;
    };
    let (parsed, req) = if with_body {
        body(req).await
    } else {
        (Parsed::Body(None), req)
    };
    let answered = match parsed {
        Parsed::Body(b) => tokio::task::block_in_place(|| {
            let db = DB.as_ref()?.lock().ok()?;
            Some(answer(f(&db, &id, b.as_ref())))
        }),
        Parsed::Pass => None,
        Parsed::TooLarge => Some(crate::closing::error(413, "")),
    };
    match answered {
        Some(res) => res,
        None => original::proxy(State(node), req).await,
    }
}

pub async fn list(State(node): State<Original>, req: Request) -> Response {
    run(node, req, 4, false, |db, id, _| notes::list(db, id)).await
}

pub async fn add(State(node): State<Original>, req: Request) -> Response {
    run(node, req, 4, true, |db, id, b| {
        notes::add(db, id, b, now_ms())
    })
    .await
}

pub async fn update(State(node): State<Original>, req: Request) -> Response {
    run(node, req, 4, true, |db, id, b| {
        notes::update(db, id, b, now_ms())
    })
    .await
}

pub async fn delete(State(node): State<Original>, req: Request) -> Response {
    run(node, req, 4, false, |db, id, _| notes::delete(db, id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_like_express() {
        assert_eq!(decode("a%20b").as_deref(), Some("a b"));
        assert_eq!(decode("%E4%B8%AD").as_deref(), Some("中"));
        assert_eq!(decode("a+b").as_deref(), Some("a+b"));
        assert_eq!(decode("%zz"), None);
        assert_eq!(decode("%FF"), None);
        assert_eq!(decode("%4"), None);
    }
}
