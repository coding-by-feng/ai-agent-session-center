mod agenda;
mod broadcast;
mod closing;
mod codex;
mod conversation;
mod copies;
mod daily;
mod desk;
mod dialogs;
mod discovery;
mod edits;
mod file_cache;
mod files;
mod gate;
mod history;
mod hook_counts;
mod hub;
mod idle;
mod keep_awake;
mod launch;
mod lists;
mod local;
mod native;
mod notes;
mod original;
mod plan_files;
mod popups;
mod queue;
mod queue_routes;
mod queues;
mod readers;
mod recaps;
mod reopen;
mod restart;
mod rooms;
mod runtime_watch;
mod setters;
mod settings;
mod snapshot;
mod snippets;
mod terminals;
mod units;
mod uploads;
mod ws;

use std::net::SocketAddr;

use axum::serve::ListenerExt;
use original::shutdown_signal;

#[tokio::main]
async fn main() {
    original::report_fallbacks();
    let original = original::Original::start().await;
    local::ask_about_sign_in(&original).await;
    let resume = snapshot::restore();
    queue::start(original.clone(), resume);
    snapshot::start();
    queues::start(original.clone());
    native::start_auto_idle();
    native::start_matching();
    restart::start_resume_cleanup();
    native::start_approval_timers();
    native::start_process_monitor();
    discovery::start();
    runtime_watch::start();
    plan_files::start();
    uploads::start();
    conversation::start();
    idle::start();
    keep_awake::start();
    let app = native::router()
        .merge(units::router())
        .layer(axum::middleware::from_fn_with_state(
            original.clone(),
            ws::relay_layer,
        ))
        .with_state(original.clone());
    // Around the whole app: a route's own answer gets axum's `Allow` after the route's layers.
    let app = axum::Router::new()
        .fallback_service(app)
        .layer(axum::middleware::from_fn(gate::kept))
        .layer(axum::middleware::from_fn(gate::gate))
        .layer(axum::middleware::from_fn(native::finish));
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
    // What the next start shows: the cards, then each one's screen (only a clean quit saves them).
    snapshot::save();
    snapshot::save_screens();
    terminals::close_all();
    original.stop();
}
