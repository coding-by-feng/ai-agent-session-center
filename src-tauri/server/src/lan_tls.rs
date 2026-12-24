//! The home-network certificate (`server/lanTls.ts`, `server/lanTlsCert.ts`), its pure parts: the phone's pin, whether
//! a saved key and certificate may still be used, and a new self-signed pair. Reading and writing the files is the
//! front door's. A Node-made pair is used as it is, so the pin a phone learned stays the same.
use rcgen::{
    CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair,
    KeyUsagePurpose, SanType, SerialNumber,
};
use sha2::{Digest, Sha256};
use x509_parser::prelude::{FromDer, X509Certificate};

/// A certificate this close to its end is replaced at the next start (`RENEW_BEFORE_MS`).
pub const RENEW_BEFORE_MS: f64 = 30.0 * 86_400_000.0;
/// How long a new one stays valid: a new certificate is a new pin.
pub const VALID_DAYS: i64 = 3650;
const DAY_MS: f64 = 86_400_000.0;

/// The DER bytes of the first `CERTIFICATE` block of a PEM text, read as OpenSSL's PEM reader does: a block needs its
/// `END` line, header lines (`Name: value`) are skipped, and the base64 between must decode.
fn der_of(cert_pem: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    let mut lines = cert_pem.lines().map(|l| l.trim_end_matches('\r'));
    lines.find(|l| l.trim_end() == "-----BEGIN CERTIFICATE-----")?;
    let mut body = String::new();
    for line in lines {
        if line.starts_with("-----END CERTIFICATE-----") {
            return base64::engine::general_purpose::STANDARD
                .decode(body.as_bytes())
                .ok();
        }
        if line.contains(':') {
            continue;
        }
        body.extend(line.chars().filter(|c| !c.is_ascii_whitespace()));
    }
    None
}

/// `fingerprintOf`: SHA-256 of the certificate's DER bytes, 64 lowercase hex: the phone's pin.
pub fn fingerprint_of(cert_pem: &str) -> Option<String> {
    let der = der_of(cert_pem)?;
    X509Certificate::from_der(&der).ok()?;
    Some(hex::encode(Sha256::digest(&der)))
}

/// `usable`: the certificate reads, ends more than 30 days after `now_ms`, and the key is its own.
pub fn usable(key_pem: &str, cert_pem: &str, now_ms: f64) -> bool {
    let Some(der) = der_of(cert_pem) else {
        return false;
    };
    let Ok((_, cert)) = X509Certificate::from_der(&der) else {
        return false;
    };
    let ends_ms = cert.validity().not_after.timestamp() as f64 * 1000.0;
    if ends_ms - now_ms < RENEW_BEFORE_MS {
        return false;
    }
    let Ok(key) = KeyPair::from_pem(key_pem) else {
        return false;
    };
    key.public_key_der() == cert.public_key().raw
}

/// IPv4 addresses as Node's `ipv4Bytes` takes them: four parts, no leading zeros, each 0..=255.
fn ipv4(ip: &str) -> Option<std::net::Ipv4Addr> {
    let parts: Vec<&str> = ip.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u8; 4];
    for (slot, p) in out.iter_mut().zip(&parts) {
        let plain = !p.is_empty()
            && p.len() <= 3
            && p.bytes().all(|b| b.is_ascii_digit())
            && (p.len() == 1 || !p.starts_with('0'));
        *slot = if plain { p.parse().ok()? } else { return None };
    }
    Some(out.into())
}

fn at(ms: f64) -> Option<time::OffsetDateTime> {
    time::OffsetDateTime::from_unix_timestamp_nanos((ms as i128) * 1_000_000).ok()
}

/// `createSelfSignedCertificate`: a P-256 key and a certificate named `common_name` (cut to 64 characters, `AASC`
/// when empty) for `localhost` and the IPv4 addresses given, valid from a day before `now_ms` for `valid_days`;
/// serverAuth only, not a CA. Returns the key (PKCS#8 PEM) and the certificate (PEM).
pub fn create_self_signed(
    common_name: &str,
    ip_addresses: &[String],
    now_ms: f64,
    valid_days: i64,
) -> Option<(String, String)> {
    let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).ok()?;
    let mut params = CertificateParams::default();
    let name: String = common_name.chars().take(64).collect();
    let mut dn = DistinguishedName::new();
    dn.push(
        DnType::CommonName,
        if name.is_empty() {
            "AASC".to_string()
        } else {
            name
        },
    );
    params.distinguished_name = dn;
    let mut serial = [0u8; 16];
    getrandom::fill(&mut serial).ok()?;
    serial[0] &= 0x7f;
    params.serial_number = Some(SerialNumber::from_slice(&serial));
    params.not_before = at(now_ms - DAY_MS)?;
    params.not_after = at(now_ms + valid_days as f64 * DAY_MS)?;
    params.is_ca = IsCa::ExplicitNoCa;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let mut sans = vec![SanType::DnsName("localhost".try_into().ok()?)];
    sans.extend(
        ip_addresses
            .iter()
            .filter_map(|ip| ipv4(ip))
            .map(|a| SanType::IpAddress(a.into())),
    );
    params.subject_alt_names = sans;
    let cert = params.self_signed(&key).ok()?;
    Some((key.serialize_pem(), cert.pem()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_pair_is_usable_until_its_last_month() {
        let now = 1_800_000_000_000.0;
        let (key, cert) = create_self_signed(
            "AASC test",
            &["192.168.4.2".into(), "010.0.0.1".into()],
            now,
            3650,
        )
        .expect("a pair");
        assert!(usable(&key, &cert, now));
        assert!(!usable(&key, &cert, now + 3621.0 * DAY_MS));
        let (other, _) = create_self_signed("x", &[], now, 3650).expect("a pair");
        assert!(!usable(&other, &cert, now));
        let pin = fingerprint_of(&cert).expect("a pin");
        assert_eq!(pin.len(), 64);
        assert!(fingerprint_of("garbage").is_none());
        assert_eq!(ipv4("1.2.3.4"), Some([1, 2, 3, 4].into()));
        assert_eq!(ipv4("01.2.3.4"), None);
        assert_eq!(ipv4("1.2.3.256"), None);
    }
}
