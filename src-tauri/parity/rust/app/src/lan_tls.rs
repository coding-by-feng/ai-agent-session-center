//! Home-network HTTPS on the same port as plain HTTP (`server/lanTls.ts`), with `LITEPLUS_AUTH=1` (plan S3): the
//! first byte of each connection says which it is (0x16 opens a TLS handshake; no HTTP request starts with it). The
//! key and certificate live in the data folder beside the other settings, Node's own files as they are, so the
//! pin a phone learned stays the same. `AASC_LAN_TLS=0` turns it off.
use std::io;
use std::net::SocketAddr;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::server::TlsStream;

use liteplus_server::lan_tls::{VALID_DAYS, create_self_signed, fingerprint_of, usable};

pub const KEY_FILE: &str = "lan-tls-key.pem";
pub const CERT_FILE: &str = "lan-tls-cert.pem";
/// A connection that sends nothing for this long, before its first byte, is closed (`FIRST_BYTE_TIMEOUT_MS`).
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(30);
const TLS_HANDSHAKE: u8 = 0x16;

pub struct Identity {
    pub key_pem: String,
    pub cert_pem: String,
    /// The phone's pin: SHA-256 of the certificate's DER bytes, lowercase hex.
    pub fingerprint: String,
}

/// Writes through a temporary name, then sets the mode the file must have (a rename keeps the temporary's).
fn write_atomic(path: &Path, body: &str, mode: u32) -> io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
    let tmp = path.with_extension(format!("pem.{}.tmp", std::process::id()));
    {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(mode)
            .open(&tmp)?;
        f.write_all(body.as_bytes())?;
    }
    std::fs::rename(&tmp, path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

/// `loadOrCreateLanTlsIdentity`: the saved pair, or a new one written to `dir` when there is none, it is damaged,
/// or it ends within 30 days.
pub fn load_or_create(dir: &Path, name: &str, now_ms: f64) -> Result<Identity, String> {
    let (key_path, cert_path) = (dir.join(KEY_FILE), dir.join(CERT_FILE));
    if let (Ok(key_pem), Ok(cert_pem)) = (
        std::fs::read_to_string(&key_path),
        std::fs::read_to_string(&cert_path),
    ) {
        if usable(&key_pem, &cert_pem, now_ms)
            && let Some(fingerprint) = fingerprint_of(&cert_pem)
        {
            return Ok(Identity {
                key_pem,
                cert_pem,
                fingerprint,
            });
        }
        eprintln!(
            "[lan-tls] Saved home-network certificate is unusable or ending; making a new one (phones relearn the pin)"
        );
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let (key_pem, cert_pem) = create_self_signed(&format!("AASC {name}"), &[], now_ms, VALID_DAYS)
        .ok_or("could not make a certificate")?;
    write_atomic(&key_path, &key_pem, 0o600).map_err(|e| e.to_string())?;
    write_atomic(&cert_path, &cert_pem, 0o644).map_err(|e| e.to_string())?;
    let fingerprint = fingerprint_of(&cert_pem).ok_or("the new certificate does not read")?;
    Ok(Identity {
        key_pem,
        cert_pem,
        fingerprint,
    })
}

/// The TLS side of the port, `http/1.1` only (as Node's ALPNProtocols).
pub fn acceptor(identity: &Identity) -> Result<TlsAcceptor, String> {
    let certs = CertificateDer::pem_slice_iter(identity.cert_pem.as_bytes())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let key =
        PrivateKeyDer::from_pem_slice(identity.key_pem.as_bytes()).map_err(|e| e.to_string())?;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| e.to_string())?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(TlsAcceptor::from(Arc::new(config)))
}

/// `setUpLanTls`: the acceptor and the pin, or none when it is off or couldn't start (plain HTTP still works).
pub fn set_up(data_dir: Option<&Path>) -> Option<(TlsAcceptor, String)> {
    if std::env::var("AASC_LAN_TLS").is_ok_and(|v| v == "0") {
        return None;
    }
    let dir = data_dir?;
    let name = crate::cli_auth::host();
    let name = name.strip_suffix(".local").unwrap_or(&name);
    match load_or_create(dir, name, crate::native::now_ms())
        .and_then(|id| Ok((acceptor(&id)?, id.fingerprint)))
    {
        Ok(ready) => Some(ready),
        Err(e) => {
            eprintln!("[lan-tls] Home-network HTTPS is off: {e}");
            None
        }
    }
}

/// A connection after its first byte: plain, or TLS once the handshake is done.
pub enum Conn {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for Conn {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Conn::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Conn::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for Conn {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Conn::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Conn::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Conn::Plain(s) => Pin::new(s).poll_flush(cx),
            Conn::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Conn::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Conn::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

/// The listener `axum::serve` takes: connections are sorted in their own tasks (a slow first byte or handshake holds
/// up no one else) and handed over once they are plain or secured.
pub struct Sniffing {
    ready: mpsc::Receiver<(Conn, Peer)>,
    local: SocketAddr,
}

impl Sniffing {
    /// Every listener's connections, sorted and handed over through one queue (the bind address and its loopback
    /// companion serve one app). The first listener's address is the one `local_addr` names.
    pub fn new(listeners: Vec<TcpListener>, tls: Option<TlsAcceptor>) -> io::Result<Self> {
        let first = listeners
            .first()
            .ok_or_else(|| io::Error::other("no listener"))?;
        let local = first.local_addr()?;
        let (tx, ready) = mpsc::channel(64);
        for listener in listeners {
            let here = listener.local_addr()?;
            tokio::spawn(accept_loop(listener, here, tx.clone(), tls.clone()));
        }
        Ok(Self { ready, local })
    }
}

async fn accept_loop(
    listener: TcpListener,
    bound: SocketAddr,
    tx: mpsc::Sender<(Conn, Peer)>,
    tls: Option<TlsAcceptor>,
) {
    loop {
        let (tcp, peer) = match listener.accept().await {
            Ok(c) => c,
            // Too many open files and the like: wait, as axum's own listener does.
            Err(_) => {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        let _ = tcp.set_nodelay(true);
        let here = tcp.local_addr().unwrap_or(bound);
        let (tx, tls) = (tx.clone(), tls.clone());
        tokio::spawn(async move {
            let mut first = [0u8; 1];
            match tokio::time::timeout(FIRST_BYTE_TIMEOUT, tcp.peek(&mut first)).await {
                Ok(Ok(1)) => {}
                _ => return,
            }
            let conn = match tls {
                Some(tls) if first[0] == TLS_HANDSHAKE => {
                    // A hang-up or another pin mid-handshake ends only this connection.
                    match tokio::time::timeout(FIRST_BYTE_TIMEOUT, tls.accept(tcp)).await {
                        Ok(Ok(s)) => Conn::Tls(Box::new(s)),
                        _ => return,
                    }
                }
                _ => Conn::Plain(tcp),
            };
            let tls = matches!(conn, Conn::Tls(_));
            let _ = tx
                .send((
                    conn,
                    Peer {
                        addr: peer,
                        local: here,
                        tls,
                    },
                ))
                .await;
        });
    }
}

impl axum::serve::Listener for Sniffing {
    type Io = Conn;
    type Addr = Peer;

    async fn accept(&mut self) -> (Conn, Peer) {
        match self.ready.recv().await {
            Some(c) => c,
            // The accepting task never ends while the listener lives.
            None => std::future::pending().await,
        }
    }

    fn local_addr(&self) -> io::Result<Peer> {
        Ok(Peer {
            addr: self.local,
            local: self.local,
            tls: false,
        })
    }
}

/// A connection as each request on it sees it (`ConnectInfo<Peer>`): the address it came from, this machine's own
/// address and port it reached (`req.socket.localAddress` / `localPort`), and whether it is TLS (`req.secure`).
#[derive(Clone, Copy, Debug)]
pub struct Peer {
    pub addr: SocketAddr,
    pub local: SocketAddr,
    pub tls: bool,
}

impl axum::extract::connect_info::Connected<axum::serve::IncomingStream<'_, Sniffing>> for Peer {
    fn connect_info(stream: axum::serve::IncomingStream<'_, Sniffing>) -> Self {
        *stream.remote_addr()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_good_pair_and_replaces_a_bad_one() {
        let dir = std::env::temp_dir().join(format!("lan-tls-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let now = 1_800_000_000_000.0;
        let first = load_or_create(&dir, "t", now).expect("made");
        let mode = |f: &str| {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::metadata(dir.join(f))
                .map(|m| m.permissions().mode() & 0o777)
                .unwrap_or(0)
        };
        assert_eq!((mode(KEY_FILE), mode(CERT_FILE)), (0o600, 0o644));
        assert_eq!(
            load_or_create(&dir, "t", now).expect("kept").fingerprint,
            first.fingerprint
        );
        std::fs::write(dir.join(CERT_FILE), "garbage").expect("written");
        assert_ne!(
            load_or_create(&dir, "t", now).expect("new").fingerprint,
            first.fingerprint
        );
        assert!(acceptor(&first).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
