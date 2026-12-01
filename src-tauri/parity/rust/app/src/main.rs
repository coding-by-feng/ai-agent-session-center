mod agenda;
mod broadcast;
mod closing;
mod copies;
mod daily;
mod dialogs;
mod discovery;
mod edits;
mod history;
mod local;
mod native;
mod notes;
mod original;
mod plan_files;
mod popups;
mod queue;
mod queues;
mod recaps;
mod restart;
mod rooms;
mod runtime_watch;
mod setters;
mod snippets;
mod terminals;
mod units;
mod ws;

use std::net::SocketAddr;

use axum::serve::ListenerExt;
use original::shutdown_signal;

#[tokio::main]
async fn main() {
    original::report_fallbacks();
    let original = original::Original::start().await;
    queue::start(original.clone());
    queues::start(original.clone());
    native::start_auto_idle();
    native::start_matching();
    restart::start_resume_cleanup();
    native::start_approval_timers();
    native::start_process_monitor();
    discovery::start();
    runtime_watch::start();
    plan_files::start();
    let app = native::router()
        .merge(units::router())
        .layer(axum::middleware::from_fn_with_state(
            original.clone(),
            ws::relay_layer,
        ))
        .with_state(original.clone());
    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port)))
        .await
        .expect("binding the port");
    let listener = listener.tap_io(|tcp| {
        let _ = tcp.set_nodelay(true);
    });
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("serving");
    terminals::close_all();
    original.stop();
}
