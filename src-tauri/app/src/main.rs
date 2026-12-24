//! AI Agent Session Center Lite Plus: a Tauri window around the AASC server (docs/plans/lite-plus.md, P1).
//! The window opens on a local loading page, the Node server starts beside it, and the window then
//! loads the server's Lite Plus UI. Quitting stops the server.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod probe;
mod server;

use std::process::Child;
use std::sync::Mutex;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const TITLE: &str = "AI Agent Session Center Lite Plus";

#[derive(Default)]
struct ServerChild(Mutex<Option<Child>>);

fn show_error(window: &WebviewWindow, message: &str) {
    eprintln!("[liteplus] {message}");
    let text =
        serde_json::to_string(message).unwrap_or_else(|_| "\"Lite Plus couldn't start.\"".into());
    let _ = window.eval(format!("window.showError && window.showError({text})"));
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .manage(ServerChild::default())
        .setup(|app| {
            let window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(TITLE)
                    .inner_size(1400.0, 900.0)
                    .min_inner_size(800.0, 600.0)
                    .build()?;
            let handle = app.handle().clone();
            let version = app.package_info().version.to_string();
            std::thread::spawn(move || match server::start(&version) {
                Ok((child, port)) => {
                    *handle
                        .state::<ServerChild>()
                        .0
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) = Some(child);
                    match format!("http://localhost:{port}").parse() {
                        Ok(url) => {
                            if let Err(err) = window.navigate(url) {
                                show_error(&window, &format!("Can't open the app: {err}"));
                            }
                        }
                        Err(err) => show_error(&window, &format!("Bad server address: {err}")),
                    }
                }
                Err(message) => show_error(&window, &message),
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Lite Plus couldn't build its window")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let child = app
                    .state::<ServerChild>()
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take();
                if let Some(child) = child {
                    server::stop(child);
                }
            }
        });
}
