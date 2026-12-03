//! Where the front door listens with LITEPLUS_AUTH=1 (index.ts, bindAddress.ts): `AASC_BIND_ADDRESS` or the file's
//! `bindAddress`, else every interface (`[::]`, which takes IPv4 too); a specific address other than 127.0.0.1 also
//! gets a 127.0.0.1 companion on the same port, so this machine's own clients still reach it. An address that is
//! not an IP ends the start with Node's code 78; a busy port ends it as Node's does. The original Node then listens
//! on loopback only (original.rs), so nothing reaches it except through the door.
use std::net::{IpAddr, SocketAddr};

use liteplus_server::network::{bind_address, needs_loopback_companion};
use tokio::net::TcpListener;

/// Node's `EXIT_CODES.CONFIG`.
const EXIT_CONFIG: i32 = 78;

/// The address and, when it needs one, the companion's.
pub fn addresses(port: u16) -> Result<Vec<SocketAddr>, String> {
    let env = std::env::var("AASC_BIND_ADDRESS").ok();
    let file = crate::signin::config_value("bindAddress");
    let bind = bind_address(env.as_deref(), file.as_ref())?;
    let ip: IpAddr = match &bind {
        Some(text) => text
            .parse()
            .map_err(|_| format!("{text} is not an IP address"))?,
        None => IpAddr::from([0u16; 8]),
    };
    let mut out = vec![SocketAddr::new(ip, port)];
    if needs_loopback_companion(bind.as_deref()) {
        out.push(SocketAddr::from(([127, 0, 0, 1], port)));
    }
    Ok(out)
}

/// The listeners, or the process ends with Node's message.
pub async fn listen(port: u16) -> Vec<TcpListener> {
    let wanted = match addresses(port) {
        Ok(w) => w,
        Err(why) => {
            eprintln!("[server] {why}");
            std::process::exit(EXIT_CONFIG);
        }
    };
    let mut out = Vec::new();
    for addr in wanted {
        match TcpListener::bind(addr).await {
            Ok(l) => out.push(l),
            Err(e) => {
                eprintln!("[server] could not listen on {addr}: {e}");
                std::process::exit(1);
            }
        }
    }
    eprintln!(
        "[server] Listening on {}",
        out.iter()
            .filter_map(|l| l.local_addr().ok())
            .map(|a| a.to_string())
            .collect::<Vec<_>>()
            .join(" and ")
    );
    out
}
