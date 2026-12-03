mod agenda;
mod answers;
mod bind;
mod broadcast;
mod cli_auth;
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
mod lan_tls;
mod launch;
mod lists;
mod local;
mod mobile;
mod mobile_net;
mod models;
mod native;
mod notes;
mod original;
mod plan_files;
mod popups;
mod prompt_send;
mod prompts;
mod queue;
mod queue_routes;
mod queues;
mod readers;
mod recaps;
mod remote_gate;
mod reopen;
mod restart;
mod rooms;
mod runtime_watch;
mod setters;
mod settings;
mod signin;
mod snapshot;
mod snippets;
mod terminals;
mod units;
mod uploads;
mod visibility;
mod ws;

use std::future::IntoFuture as _;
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
    signin::start();
    mobile::start();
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
        .layer(axum::middleware::from_fn(remote_gate::gate))
        .layer(axum::middleware::from_fn(gate::gate))
        .layer(axum::middleware::from_fn(native::finish));
    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    // With LITEPLUS_AUTH=1 the door listens where Node would (bind.rs); else on loopback, the original's own job.
    let listeners = if signin::on() {
        bind::listen(port).await
    } else {
        vec![
            tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port)))
                .await
                .expect("binding the port"),
        ]
    };
    // With LITEPLUS_AUTH=1, the remote-only listener (remoteListener.ts): 127.0.0.1 only, the same app, every
    // request marked remote. Tunnels point here.
    let remote_port = signin::on()
        .then(|| {
            remote_gate::remote_listener_port(
                std::env::var("AASC_REMOTE_LISTENER_PORT").ok().as_deref(),
                signin::config_remote_port(),
                port,
            )
        })
        .flatten();
    if let Some(remote_port) = remote_port {
        let remote_app = app
            .clone()
            .layer(axum::middleware::from_fn(remote_gate::mark_remote));
        match tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], remote_port))).await {
            Ok(remote) => {
                eprintln!(
                    "[remote-listener] Remote-only listener on 127.0.0.1:{remote_port} (every request is treated as remote)"
                );
                tokio::spawn(async move {
                    let Ok(remote) = lan_tls::Sniffing::new(vec![remote], None) else {
                        return;
                    };
                    let served = remote_app.into_make_service_with_connect_info::<lan_tls::Peer>();
                    let _ = axum::serve(remote, served).await;
                });
            }
            Err(e) => eprintln!("[remote-listener] Remote-only listener failed to start: {e}"),
        }
    }
    // At the signal, first what the next start shows: the cards, then each one's screen (only a clean quit saves
    // them). Then open connections get 2 s to finish, as Node gives them, so a stream from the original cannot hold
    // the quit until the launcher kills it.
    let quitting = std::sync::Arc::new(tokio::sync::Notify::new());
    let told = quitting.clone();
    let shutdown = async move {
        shutdown_signal().await;
        let _ = tokio::task::spawn_blocking(snapshot::save_for_quit).await;
        told.notify_one();
    };
    type Serving = std::pin::Pin<Box<dyn std::future::Future<Output = std::io::Result<()>> + Send>>;
    let serving: Serving = if signin::on() {
        // With LITEPLUS_AUTH=1: home-network HTTPS on the same port (lan_tls.rs), and each request knows its peer.
        let data = std::env::var_os("LITEPLUS_DATA_DIR").map(std::path::PathBuf::from);
        let tls = lan_tls::set_up(data.as_deref());
        if let Some((_, pin)) = &tls {
            eprintln!("[lan-tls] Home-network HTTPS on port {port}, pin {pin}");
            let _ = mobile_net::TLS_PIN.set(pin.clone());
        }
        let sniffing = lan_tls::Sniffing::new(listeners, tls.map(|(acceptor, _)| acceptor))
            .expect("the listener's address");
        let served = app.into_make_service_with_connect_info::<lan_tls::Peer>();
        Box::pin(
            axum::serve(sniffing, served)
                .with_graceful_shutdown(shutdown)
                .into_future(),
        )
    } else {
        let listener = listeners.into_iter().next().expect("the loopback listener");
        let listener = listener.tap_io(|tcp| {
            let _ = tcp.set_nodelay(true);
        });
        Box::pin(
            axum::serve(listener, app)
                .with_graceful_shutdown(shutdown)
                .into_future(),
        )
    };
    tokio::select! {
        served = serving => served.expect("serving"),
        _ = async {
            quitting.notified().await;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        } => eprintln!("[server] Connections still open after 2 s: closing them"),
    }
    terminals::close_all();
    original.stop();
}
