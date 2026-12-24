//! Around every route: what plain Node refuses before its router, and the bodies of requests this front door
//! answers itself.
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use axum::body::{Body, Bytes, HttpBody};
use axum::extract::Request;
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::{Stream, StreamExt};

/// Node's `server.requestTimeout`.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);

/// A path the HTTP client would rewrite (`/a/../b`, `/a\b`) reaches Node as another one than the one judged here.
pub fn is_rewritten(path: &str) -> bool {
    let dots = |part: &str| {
        let part = part.to_ascii_lowercase().replace("%2e", ".");
        part == "." || part == ".."
    };
    !path.starts_with('/') || path.contains('\\') || path.split('/').any(dots)
}

/// A body that ends with an error when its request stopped being this front door's to answer while it came in (a
/// password was set), or when it takes too long.
struct Guarded {
    body: Pin<Box<dyn Stream<Item = Result<Bytes, axum::Error>> + Send>>,
    late: Pin<Box<tokio::time::Sleep>>,
    /// This front door may answer it once the gate is open.
    ours: bool,
    /// The gate was open since it came.
    open: bool,
}

impl Stream for Guarded {
    type Item = Result<Bytes, axum::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let open = crate::local::is_open();
        if self.ours && self.open && !open {
            return Poll::Ready(Some(Err(axum::Error::new("a sign-in is needed"))));
        }
        match self.body.poll_next_unpin(cx) {
            Poll::Pending => match self.late.as_mut().poll(cx) {
                Poll::Ready(()) => Poll::Ready(Some(Err(axum::Error::new("too slow")))),
                Poll::Pending => Poll::Pending,
            },
            ready => {
                // One that began before the gate opened is watched from then on.
                self.open |= open;
                ready
            }
        }
    }
}

pub async fn gate(req: Request, next: Next) -> Response {
    // Node refuses a request without its one Host; the HTTP client would give it ours.
    if req.headers().get_all(header::HOST).iter().count() != 1 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let path = req.uri().path();
    if is_rewritten(path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    if req.body().is_end_stream() {
        return next.run(req).await;
    }
    // The sign-in routes are Node's, and they are what closes the gate.
    let ours =
        crate::local::is_from_here(&req) && !path.to_ascii_lowercase().starts_with("/api/auth");
    let (parts, body) = req.into_parts();
    let body = Body::from_stream(Guarded {
        body: Box::pin(body.into_data_stream()),
        late: Box::pin(tokio::time::sleep(REQUEST_TIMEOUT)),
        ours,
        open: crate::local::is_open(),
    });
    next.run(Request::from_parts(parts, body)).await
}

/// How much of a body that is too large is still read: one cut off in the middle would not see the answer.
const DRAIN: u64 = 200 * 1024 * 1024;

/// Reads what a refused sender still sends.
pub fn drain(mut body: axum::body::BodyDataStream) {
    tokio::spawn(async move {
        let mut left = DRAIN;
        while let Some(Ok(chunk)) = body.next().await {
            match left.checked_sub(chunk.len() as u64) {
                Some(rest) => left = rest,
                None => break,
            }
        }
    });
}

/// The whole body, when it is not larger than that and came in whole.
pub async fn read(body: Body, max: usize) -> Result<Bytes, ()> {
    let mut body = body.into_data_stream();
    let mut all = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| ())?;
        if all.len() + chunk.len() > max {
            drain(body);
            return Err(());
        }
        all.extend_from_slice(&chunk);
    }
    Ok(all.into())
}

/// Node's handlers run to their end whoever hangs up: what a request changes is never left half done.
pub async fn kept(req: Request, next: axum::middleware::Next) -> Response {
    if matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD
    ) {
        return next.run(req).await;
    }
    match tokio::spawn(next.run(req)).await {
        Ok(answer) => answer,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
