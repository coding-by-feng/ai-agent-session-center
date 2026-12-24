//! `authManager.ts` without the server: the dashboard password (scrypt `salt:hash`), the wrong-password limiter
//! and the in-memory session tokens, with the clock and the random bytes passed in. Lite Plus leaves out the
//! hosted edition and paired computers (plan lite-plus-p4p5.md, Q3), so a token belongs to a password sign-in or
//! to a paired phone. Tokens live only in memory: nothing here writes or logs one.
use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::Regex;
use subtle::ConstantTimeEq;

/// `TOKEN_TTL_MS`: a session lasts an hour from its sign-in or its last refresh.
pub const TOKEN_TTL_MS: f64 = 60.0 * 60.0 * 1000.0;
pub const TOKEN_TTL_SECONDS: u64 = 3600;
/// `SCRYPT_KEYLEN`, with Node's `scryptSync` defaults (N = 16384, r = 8, p = 1).
const SCRYPT_KEYLEN: usize = 64;
const SCRYPT_LOG_N: u8 = 14;
/// `MAX_SESSIONS_PER_DEVICE`: live sessions one paired phone may hold.
pub const MAX_SESSIONS_PER_DEVICE: usize = 4;

/// `LOGIN_MAX_ATTEMPTS` and the 15-minute window and block.
pub const LOGIN_MAX_ATTEMPTS: u32 = 5;
const LOGIN_WINDOW_MS: f64 = 15.0 * 60.0 * 1000.0;
const LOGIN_LOCKOUT_MS: f64 = 15.0 * 60.0 * 1000.0;
/// `MAX_LOGIN_BUCKETS`.
pub const MAX_LOGIN_BUCKETS: usize = 10_000;
/// `PROXIED_MAX_FAILURES` and `PROXIED_KEY_PREFIX` (requestLocality.ts).
const PROXIED_MAX_FAILURES: usize = 30;
pub const PROXIED_KEY_PREFIX: &str = "proxied:";

/// `randomBytes(n).toString('hex')`.
pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    // INFALLIBLE: the OS random source fails only when the system itself is broken; a token from zeros
    // would be guessable, so stop rather than hand one out.
    getrandom::fill(&mut buf).expect("the OS random source");
    hex::encode(buf)
}

// ---------------------------------------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------------------------------------

fn scrypt_hex(password: &str, salt: &str) -> String {
    let mut out = [0u8; SCRYPT_KEYLEN];
    // INFALLIBLE: fixed, valid parameters and output length.
    let params =
        scrypt::Params::new(SCRYPT_LOG_N, 8, 1, SCRYPT_KEYLEN).expect("fixed scrypt parameters");
    scrypt::scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out)
        .expect("fixed output length");
    hex::encode(out)
}

/// `hashPassword` with the salt given: Node salts with the salt's hex TEXT, not its bytes.
pub fn hash_password_with(password: &str, salt_hex: &str) -> String {
    format!("{salt_hex}:{}", scrypt_hex(password, salt_hex))
}

/// `hashPassword`: a fresh 16-byte salt.
pub fn hash_password(password: &str) -> String {
    hash_password_with(password, &random_hex(16))
}

/// Where Node's `verifyPassword` throws (`timingSafeEqual` on two lengths): Express then answers its own 500.
#[derive(Debug, PartialEq)]
pub struct Throws;

/// Node's `Buffer.from(text, 'hex')`: pairs of hex digits up to the first pair that isn't one.
fn node_hex(text: &str) -> Vec<u8> {
    let digit = |c: u8| (c as char).to_digit(16);
    text.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map_while(|[hi, lo]| Some((digit(*hi)? * 16 + digit(*lo)?) as u8))
        .collect()
}

/// `verifyPassword(password, stored)`, compared in constant time.
pub fn verify_password(password: &str, stored: &str) -> Result<bool, Throws> {
    let Some((salt, rest)) = stored.split_once(':') else {
        return Ok(false);
    };
    // `stored.split(':')`'s second part: up to the next colon.
    let stored_hash = rest.split(':').next().unwrap_or("");
    let derived = scrypt_hex(password, salt);
    if derived.encode_utf16().count() != stored_hash.encode_utf16().count() {
        return Ok(false);
    }
    let want = node_hex(stored_hash);
    let got = node_hex(&derived);
    if want.len() != got.len() {
        return Err(Throws);
    }
    Ok(bool::from(got.ct_eq(&want)))
}

/// `validatePasswordComplexity(password).errors`: empty when it is strong enough. Length counts UTF-16 units.
pub fn password_problems(password: &str) -> Vec<&'static str> {
    let mut errors = Vec::new();
    if password.encode_utf16().count() < 8 {
        errors.push("at least 8 characters");
    }
    if !password.bytes().any(|b| b.is_ascii_uppercase()) {
        errors.push("at least 1 uppercase letter");
    }
    if !password.bytes().any(|b| b.is_ascii_lowercase()) {
        errors.push("at least 1 lowercase letter");
    }
    if !password.bytes().any(|b| b.is_ascii_digit()) {
        errors.push("at least 1 digit");
    }
    if password.chars().all(|c| c.is_ascii_alphanumeric()) {
        errors.push("at least 1 special character");
    }
    errors
}

// ---------------------------------------------------------------------------------------------------------
// Wrong-password limiter
// ---------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct Bucket {
    count: u32,
    window_start: f64,
    locked_until: Option<f64>,
}

impl Bucket {
    fn expired(&self, now: f64) -> bool {
        match self.locked_until {
            Some(until) => now >= until,
            None => now - self.window_start > LOGIN_WINDOW_MS,
        }
    }
}

/// `recordLoginAttempt`'s answer.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Attempt {
    pub attempts_left: u32,
    pub locked_for: f64,
}

/// The login buckets: 5 wrong passwords per address, then a 15-minute block from the 5th.
#[derive(Default)]
pub struct Limiter {
    buckets: IndexMap<String, Bucket>,
    proxied_failures: Vec<f64>,
    proxied_locked_until: f64,
}

fn seconds_until(until: f64, now: f64) -> f64 {
    ((until - now) / 1000.0).ceil()
}

impl Limiter {
    fn proxied_lock(&self, now: f64) -> f64 {
        match self.proxied_locked_until > now {
            true => seconds_until(self.proxied_locked_until, now),
            false => 0.0,
        }
    }

    fn record_proxied(&mut self, now: f64) -> bool {
        self.proxied_failures.retain(|t| now - t <= LOGIN_WINDOW_MS);
        self.proxied_failures.push(now);
        if self.proxied_failures.len() < PROXIED_MAX_FAILURES {
            return false;
        }
        self.proxied_locked_until = now + LOGIN_LOCKOUT_MS;
        self.proxied_failures.clear();
        true
    }

    fn make_room(&mut self, now: f64) {
        if self.buckets.len() < MAX_LOGIN_BUCKETS {
            return;
        }
        let free = self
            .buckets
            .values()
            .position(|b| b.locked_until.is_none() || b.expired(now));
        // Every bucket locked: the oldest lock goes.
        self.buckets.shift_remove_index(free.unwrap_or(0));
    }

    /// `checkLoginRateLimit`: seconds the address is blocked for, 0 when it may try.
    pub fn check(&self, ip: &str, now: f64) -> f64 {
        let shared = match ip.starts_with(PROXIED_KEY_PREFIX) {
            true => self.proxied_lock(now),
            false => 0.0,
        };
        match self.buckets.get(ip) {
            Some(b) if !b.expired(now) => match b.locked_until {
                Some(until) => shared.max(seconds_until(until, now)),
                None => shared,
            },
            _ => shared,
        }
    }

    /// `recordLoginAttempt`: one wrong password; a try during a block never extends it.
    pub fn record(&mut self, ip: &str, now: f64) -> Attempt {
        let locked = |s| Attempt {
            attempts_left: 0,
            locked_for: s,
        };
        if ip.starts_with(PROXIED_KEY_PREFIX) {
            let shared = self.proxied_lock(now);
            if shared > 0.0 {
                return locked(shared);
            }
            if self.record_proxied(now) {
                return locked(LOGIN_LOCKOUT_MS / 1000.0);
            }
        }
        let prev = self.buckets.get(ip).cloned();
        if prev.is_none() {
            self.make_room(now);
        }
        if let Some(Bucket {
            locked_until: Some(until),
            ..
        }) = prev.as_ref().filter(|b| !b.expired(now))
        {
            return locked(seconds_until(*until, now));
        }
        let (count, window_start) = match prev.filter(|b| !b.expired(now)) {
            Some(b) => (b.count + 1, b.window_start),
            None => (1, now),
        };
        let blocked = count >= LOGIN_MAX_ATTEMPTS;
        let bucket = Bucket {
            count,
            window_start,
            locked_until: blocked.then_some(now + LOGIN_LOCKOUT_MS),
        };
        self.buckets.insert(ip.to_string(), bucket);
        match blocked {
            true => locked(LOGIN_LOCKOUT_MS / 1000.0),
            false => Attempt {
                attempts_left: LOGIN_MAX_ATTEMPTS - count,
                locked_for: 0.0,
            },
        }
    }

    /// `clearLoginAttempts`: a right password.
    pub fn clear(&mut self, ip: &str) {
        self.buckets.shift_remove(ip);
    }

    /// The quarter-hourly cleanup's half for buckets.
    pub fn sweep(&mut self, now: f64) {
        self.buckets.retain(|_, b| !b.expired(now));
    }

    pub fn len(&self) -> usize {
        self.buckets.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buckets.is_empty()
    }
}

/// `loginLockedMessage(seconds)`: the 429 sentence, in whole minutes.
pub fn locked_message(seconds: f64) -> String {
    let minutes = (seconds / 60.0).ceil().max(1.0);
    let s = match minutes == 1.0 {
        true => "",
        false => "s",
    };
    format!("Too many wrong passwords. Try again in {minutes} minute{s}.")
}

// ---------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct Entry {
    created_at: f64,
    lineage: String,
    device_id: Option<String>,
}

/// The token store: insertion order kept, as Node's Map, so "oldest" means the same thing.
#[derive(Default)]
pub struct Tokens {
    map: IndexMap<String, Entry>,
}

impl Tokens {
    fn issue(
        &mut self,
        token: String,
        lineage: String,
        device_id: Option<String>,
        now: f64,
    ) -> String {
        let entry = Entry {
            created_at: now,
            lineage,
            device_id: device_id.clone(),
        };
        self.map.insert(token.clone(), entry);
        if let Some(owner) = device_id {
            let mine: Vec<String> = self
                .map
                .iter()
                .filter(|(_, e)| e.device_id.as_deref() == Some(owner.as_str()))
                .map(|(t, _)| t.clone())
                .collect();
            let extra = mine.len().saturating_sub(MAX_SESSIONS_PER_DEVICE);
            for old in &mine[..extra] {
                self.map.shift_remove(old);
            }
        }
        token
    }

    /// `createToken(deviceId?)` with the token and (for a password sign-in) the lineage given.
    pub fn create_with(
        &mut self,
        device_id: Option<&str>,
        token: String,
        lineage: String,
        now: f64,
    ) -> String {
        let lineage = match device_id {
            Some(id) => format!("device:{id}"),
            None => lineage,
        };
        self.issue(token, lineage, device_id.map(str::to_string), now)
    }

    /// `createToken(deviceId?)`.
    pub fn create(&mut self, device_id: Option<&str>, now: f64) -> String {
        self.create_with(device_id, random_hex(32), random_hex(16), now)
    }

    /// `validateToken`: an expired token is removed.
    pub fn validate(&mut self, token: Option<&str>, now: f64) -> bool {
        let Some(token) = token.filter(|t| !t.is_empty()) else {
            return false;
        };
        let Some(entry) = self.map.get(token) else {
            return false;
        };
        if now - entry.created_at > TOKEN_TTL_MS {
            self.map.shift_remove(token);
            return false;
        }
        true
    }

    /// `refreshToken(old)` with the new token given: the old one goes, the lineage and phone stay.
    pub fn refresh_with(&mut self, old: Option<&str>, token: String, now: f64) -> Option<String> {
        if !self.validate(old, now) {
            return None;
        }
        let entry = self.map.shift_remove(old?)?;
        Some(self.issue(token, entry.lineage, entry.device_id, now))
    }

    /// `refreshToken(old)`.
    pub fn refresh(&mut self, old: Option<&str>, now: f64) -> Option<String> {
        self.refresh_with(old, random_hex(32), now)
    }

    /// `getTokenTTL`: milliseconds left, 0 when none (an expired token is not removed here).
    pub fn ttl(&self, token: Option<&str>, now: f64) -> f64 {
        let Some(e) = token
            .filter(|t| !t.is_empty())
            .and_then(|t| self.map.get(t))
        else {
            return 0.0;
        };
        (TOKEN_TTL_MS - (now - e.created_at)).max(0.0)
    }

    /// `removeToken` (logout).
    pub fn remove(&mut self, token: &str) {
        self.map.shift_remove(token);
    }

    /// `getTokenLineage`.
    pub fn lineage(&mut self, token: Option<&str>, now: f64) -> Option<String> {
        if !self.validate(token, now) {
            return None;
        }
        self.map.get(token?).map(|e| e.lineage.clone())
    }

    /// `isLineageAlive`.
    pub fn lineage_alive(&self, lineage: &str, now: f64) -> bool {
        self.map
            .values()
            .any(|e| e.lineage == lineage && now - e.created_at <= TOKEN_TTL_MS)
    }

    /// `getTokenDeviceId`: the paired phone a session belongs to, none for a password sign-in.
    pub fn device_id(&mut self, token: Option<&str>, now: f64) -> Option<String> {
        if !self.validate(token, now) {
            return None;
        }
        self.map.get(token?).and_then(|e| e.device_id.clone())
    }

    /// `revokeTokensForDevice`: how many sessions ended.
    pub fn revoke_device(&mut self, device_id: &str) -> usize {
        let before = self.map.len();
        self.map
            .retain(|_, e| e.device_id.as_deref() != Some(device_id));
        before - self.map.len()
    }

    /// `revokePasswordSessions(keep)`: every password sign-in but `keep`'s ends; the lineages removed, in order.
    pub fn revoke_password_sessions(&mut self, keep: Option<&str>) -> Vec<String> {
        let mut gone: Vec<String> = Vec::new();
        self.map.retain(|_, e| {
            if e.device_id.is_some() || keep == Some(e.lineage.as_str()) {
                return true;
            }
            if !gone.contains(&e.lineage) {
                gone.push(e.lineage.clone());
            }
            false
        });
        gone
    }

    /// The quarter-hourly cleanup's half for tokens.
    pub fn sweep(&mut self, now: f64) {
        self.map.retain(|_, e| now - e.created_at <= TOKEN_TTL_MS);
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

// ---------------------------------------------------------------------------------------------------------
// Where a request's token is
// ---------------------------------------------------------------------------------------------------------

/// JS `\s` as a regex class.
const WS: &str = r"[\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

/// `parseCookieToken(cookie)`: the first `auth_token=` value (the cookie header joined with "; ").
pub fn cookie_token(cookie: Option<&str>) -> Option<String> {
    static COOKIE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!("(?:^|;{WS}*)auth_token=([^;]+)")).expect("fixed pattern")
    });
    let found = COOKIE.captures(cookie?)?;
    found.get(1).map(|m| m.as_str().to_string())
}

/// `Authorization: Bearer <token>`, exactly that prefix (the token may be empty).
pub fn bearer(authorization: Option<&str>) -> Option<String> {
    authorization?.strip_prefix("Bearer ").map(str::to_string)
}

/// `extractToken(req)`: the cookie, else the Bearer header, else `?token=` (a socket's).
pub fn extract_token(
    cookie: Option<&str>,
    authorization: Option<&str>,
    url: &str,
) -> Option<String> {
    if let Some(t) = cookie_token(cookie) {
        return Some(t);
    }
    if let Some(t) = bearer(authorization) {
        return Some(t);
    }
    if !url.contains("token=") {
        return None;
    }
    let query = url.split_once('?')?.1;
    let query = query.split('#').next().unwrap_or("");
    form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == "token")
        .map(|(_, v)| v.into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_matches_node_shape() {
        // From Node: hashPassword with salt "00112233445566778899aabbccddeeff" and password "Secret-1".
        let stored = hash_password_with("Secret-1", "00112233445566778899aabbccddeeff");
        assert_eq!(verify_password("Secret-1", &stored), Ok(true));
        assert_eq!(verify_password("secret-1", &stored), Ok(false));
        assert_eq!(verify_password("x", "nocolon"), Ok(false));
        let bad = format!("s:{}", "z".repeat(128));
        assert_eq!(verify_password("x", &bad), Err(Throws));
        assert_eq!(password_problems("Aa1!aaaa"), Vec::<&str>::new());
        assert_eq!(password_problems("é").len(), 4);
    }

    #[test]
    fn limiter_blocks_at_the_fifth() {
        let mut l = Limiter::default();
        for left in [4, 3, 2, 1] {
            assert_eq!(l.record("a", 0.0).attempts_left, left);
        }
        assert_eq!(l.record("a", 0.0).locked_for, 900.0);
        assert_eq!(l.check("a", 60_000.0), 840.0);
        assert_eq!(l.check("a", 900_000.0), 0.0);
        assert_eq!(
            locked_message(61.0),
            "Too many wrong passwords. Try again in 2 minutes."
        );
    }

    #[test]
    fn tokens_keep_four_per_phone_and_expire() {
        let mut t = Tokens::default();
        let first = t.create(Some("p"), 0.0);
        for _ in 0..4 {
            t.create(Some("p"), 0.0);
        }
        assert!(!t.validate(Some(&first), 0.0));
        let mine = t.create(None, 0.0);
        assert!(t.validate(Some(&mine), TOKEN_TTL_MS));
        assert!(!t.validate(Some(&mine), TOKEN_TTL_MS + 1.0));
        assert_eq!(
            cookie_token(Some("a=1;  auth_token=xyz; b")),
            Some("xyz".into())
        );
        assert_eq!(
            extract_token(None, None, "/ws?a=1&token=a%20b+c"),
            Some("a b c".into())
        );
    }
}
