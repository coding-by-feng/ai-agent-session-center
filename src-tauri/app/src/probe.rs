//! The live checks liteplus-core's decisions need: is a port free, does an AASC server answer on
//! it, is a pid alive. Nothing here touches the program it probes.
use liteplus_core::port::{looks_like_aasc_auth_status, PortChecks};
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

/// Long enough for a busy AASC server, whose event loop is never meant to block.
const HOLDER_ANSWER: Duration = Duration::from_secs(5);

pub struct RealChecks;

impl PortChecks for RealChecks {
    fn is_port_free(&self, port: u16) -> bool {
        is_port_free(port)
    }
    fn is_aasc_server(&self, port: u16) -> bool {
        is_aasc_server(port)
    }
}

/// Every address first, as the server binds, then each loopback address: macOS lets the first
/// succeed beside a listener on 127.0.0.1 or ::1 alone (portPreflight.ts). Only "address in use"
/// counts as busy: any other failure is the server's own to report.
pub fn is_port_free(port: u16) -> bool {
    ["0.0.0.0", "127.0.0.1", "[::1]"].iter().all(|host| {
        match TcpListener::bind(format!("{host}:{port}")) {
            Ok(_) => true,
            Err(err) => err.kind() != ErrorKind::AddrInUse,
        }
    })
}

/// Does an AASC server hold this port? Its login status answers without a sign-in, in every version.
pub fn is_aasc_server(port: u16) -> bool {
    fetch_auth_status(port).is_some_and(|body| looks_like_aasc_auth_status(&body))
}

fn fetch_auth_status(port: u16) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, HOLDER_ANSWER).ok()?;
    stream.set_read_timeout(Some(HOLDER_ANSWER)).ok()?;
    stream.set_write_timeout(Some(HOLDER_ANSWER)).ok()?;
    stream
        .write_all(
            b"GET /api/auth/status HTTP/1.0\r\nHost: localhost\r\nAccept: application/json\r\n\r\n",
        )
        .ok()?;
    let mut response = String::new();
    stream.take(64 * 1024).read_to_string(&mut response).ok()?;
    let (head, body) = response.split_once("\r\n\r\n")?;
    let status_ok = head
        .lines()
        .next()
        .is_some_and(|line| line.split_whitespace().nth(1) == Some("200"));
    status_ok.then(|| body.to_string())
}

/// Is this pid a running process? Windows can't ask cheaply here, so it says yes and leaves the
/// verdict to the HTTP check.
pub fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = libc::pid_t::try_from(pid) else {
            return false;
        };
        // SAFETY: kill with signal 0 sends nothing; it only reports whether the pid exists.
        let rc = unsafe { libc::kill(pid, 0) };
        rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}
