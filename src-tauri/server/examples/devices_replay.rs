//! For the device pairing comparison (`parity/devices-compare.mts`): one step per line, answered at once (the next
//! step's proofs are made from this step's random values), as `{"r": result, "ev": events, "store": rows}`.
use std::io::Write as _;

use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::devices::*;

fn text(j: Option<&Json>) -> String {
    match j {
        Some(Json::Str(t)) => String::from_utf16_lossy(t),
        _ => String::new(),
    }
}
fn opt_text(j: Option<&Json>) -> Option<String> {
    match j {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}
fn num(j: Option<&Json>) -> f64 {
    match j {
        Some(Json::Num(n)) => *n,
        _ => f64::NAN,
    }
}
fn s(t: &str) -> Json {
    Json::Str(units(t))
}
fn os(t: &Option<String>) -> Json {
    t.as_deref().map_or(Json::Null, s)
}
fn on(n: Option<f64>) -> Json {
    n.map_or(Json::Null, Json::Num)
}
fn obj(pairs: Vec<(&str, Json)>) -> Json {
    let mut o = Object::default();
    for (k, v) in pairs {
        o.set(units(k), v);
    }
    Json::Obj(o)
}

fn record(r: &Record) -> Json {
    obj(vec![
        ("id", s(&r.id)),
        ("label", s(&r.label)),
        ("platform", s(&r.platform)),
        ("tokenHash", s(&r.token_hash)),
        ("status", s(r.status.as_str())),
        ("confirmCode", s(&r.confirm_code)),
        ("beCodeRef", os(&r.be_code_ref)),
        ("beCodeRefMacBound", Json::Bool(r.be_code_ref_mac_bound)),
        ("credentialEpoch", os(&r.credential_epoch)),
        ("origin", s(&r.origin)),
        ("accountEmail", os(&r.account_email)),
        ("accountPhoneId", os(&r.account_phone_id)),
        ("createdAt", Json::Num(r.created_at)),
        ("approvedAt", on(r.approved_at)),
        ("lastSeenAt", on(r.last_seen_at)),
        ("revokedAt", on(r.revoked_at)),
    ])
}

fn view(r: &Record) -> Json {
    obj(vec![
        ("id", s(&r.id)),
        ("label", s(&r.label)),
        ("platform", s(&r.platform)),
        ("status", s(r.status.as_str())),
        (
            "confirmCode",
            if r.status == Status::Pending {
                s(&r.confirm_code)
            } else {
                Json::Null
            },
        ),
        ("origin", s(&r.origin)),
        ("accountEmail", os(&r.account_email)),
        ("createdAt", Json::Num(r.created_at)),
        ("approvedAt", on(r.approved_at)),
        ("lastSeenAt", on(r.last_seen_at)),
        ("access", s(PHONE_ACCESS)),
    ])
}

fn from_json(j: &Json) -> Option<Record> {
    let Json::Obj(o) = j else { return None };
    let g = |k: &str| o.get(&units(k));
    let n = |k: &str| match g(k) {
        Some(Json::Num(v)) => Some(*v),
        _ => None,
    };
    Some(Record {
        id: text(g("id")),
        label: text(g("label")),
        platform: text(g("platform")),
        token_hash: text(g("tokenHash")),
        status: Status::parse(&text(g("status")))?,
        confirm_code: text(g("confirmCode")),
        be_code_ref: opt_text(g("beCodeRef")),
        be_code_ref_mac_bound: matches!(g("beCodeRefMacBound"), Some(Json::Bool(true))),
        credential_epoch: opt_text(g("credentialEpoch")),
        origin: text(g("origin")),
        account_email: opt_text(g("accountEmail")),
        account_phone_id: opt_text(g("accountPhoneId")),
        created_at: n("createdAt").unwrap_or(0.0),
        approved_at: n("approvedAt"),
        last_seen_at: n("lastSeenAt"),
        revoked_at: n("revokedAt"),
    })
}

fn target(j: Option<&Json>) -> Target {
    let Some(Json::Obj(o)) = j else {
        return Target::default();
    };
    let g = |k: &str| o.get(&units(k));
    Target {
        name: text(g("name")),
        port: num(g("port")) as u16,
        lan: opt_text(g("lan")),
        tailnet: opt_text(g("tailnet")),
        public_address: opt_text(g("publicAddress")),
        tls_fingerprint: opt_text(g("tlsFingerprint")),
    }
}

fn target_json(t: &Target) -> Json {
    let mut pairs = vec![
        ("name", s(&t.name)),
        ("port", Json::Num(t.port as f64)),
        ("lan", os(&t.lan)),
        ("tailnet", os(&t.tailnet)),
    ];
    if let Some(p) = &t.public_address {
        pairs.push(("publicAddress", s(p)));
    }
    if let Some(f) = &t.tls_fingerprint {
        pairs.push(("tlsFingerprint", s(f)));
    }
    obj(pairs)
}

fn refusal(r: Refusal) -> Json {
    obj(vec![("ok", Json::Bool(false)), ("reason", s(r.as_str()))])
}

fn strings(j: Option<&Json>) -> Vec<String> {
    match j {
        Some(Json::Arr(l)) => l.iter().map(|x| text(Some(x))).collect(),
        _ => vec![],
    }
}

fn main() {
    let mut auth = DeviceAuth::new(MemoryStore::default(), None);
    let stdout = std::io::stdout();
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let a = |i: usize| c.get(i);
        let r = match text(a(0)).as_str() {
            "epoch" => {
                auth.epoch = opt_text(a(1));
                Json::Null
            }
            "insert" => {
                if let Some(rec) = a(1).and_then(from_json) {
                    auth.store.insert(&rec);
                }
                Json::Null
            }
            "code" => {
                let platform = match text(a(1)).as_str() {
                    "phone" => Some("phone"),
                    "desktop" => Some("desktop"),
                    _ => None,
                };
                match auth.create_pairing_code(
                    platform,
                    matches!(a(2), Some(Json::Bool(true))),
                    num(a(3)),
                ) {
                    Some(n) => obj(vec![
                        ("code", s(&n.code)),
                        ("expiresAt", Json::Num(n.expires_at)),
                        ("codeRef", s(&n.code_ref)),
                    ]),
                    None => s("too-many"),
                }
            }
            "cancel" => Json::Bool(auth.cancel_pairing_code(&text(a(1)), num(a(2)))),
            "has" => Json::Bool(auth.has_pairing_code(&text(a(1)), num(a(2)))),
            "count" => Json::Num(auth.open_code_count(num(a(1))) as f64),
            "redeem" => match auth.redeem(&text(a(1)), &text(a(2)), &text(a(3)), num(a(4))) {
                Some(got) => obj(vec![
                    ("device", record(&got.device)),
                    ("deviceToken", s(&got.device_token)),
                ]),
                None => Json::Null,
            },
            "challenge" => {
                let (nonce, expires) = auth.create_challenge(&text(a(1)), num(a(2)));
                obj(vec![
                    ("nonce", s(&nonce)),
                    ("expiresAt", Json::Num(expires)),
                ])
            }
            "exchange" => match auth.exchange(&text(a(1)), &text(a(2)), &text(a(3)), num(a(4))) {
                Ok(rec) => obj(vec![("ok", Json::Bool(true)), ("device", record(&rec))]),
                Err(e) => refusal(e),
            },
            "approve" => auth
                .approve(&text(a(1)), num(a(2)))
                .map_or(Json::Null, |r| view(&r)),
            "twins" => {
                let (replaced, skipped) =
                    auth.replace_twins(&text(a(1)), &strings(a(2)), num(a(3)));
                obj(vec![
                    (
                        "replaced",
                        Json::Arr(replaced.iter().map(|x| s(x)).collect()),
                    ),
                    ("skipped", Json::Arr(skipped.iter().map(|x| s(x)).collect())),
                ])
            }
            "deny" => Json::Bool(auth.deny(&text(a(1)), num(a(2)))),
            "revoke" => Json::Bool(auth.revoke(&text(a(1)), num(a(2)))),
            "rename" => auth
                .rename(&text(a(1)), &text(a(2)))
                .map_or(Json::Null, |r| view(&r)),
            "signout" => auth.sign_out(&text(a(1))).map_or(Json::Null, |r| view(&r)),
            "unpair" => Json::Bool(auth.unpair(&text(a(1)), &text(a(2)), &text(a(3)), num(a(4)))),
            "list" => Json::Arr(auth.list(num(a(1))).iter().map(view).collect()),
            "identify" => {
                let p = auth.mac_prover(&text(a(1)), &text(a(2)));
                obj(vec![
                    ("vouched", Json::Bool(p.vouched)),
                    ("proof", s(&p.over(&text(a(3))))),
                ])
            }
            "paths" => os(&auth.paths_proof(
                &text(a(1)),
                &text(a(2)),
                opt_text(a(3)).as_deref(),
                num(a(4)),
            )),
            "tls" => os(&auth.tls_proof(&text(a(1)), &text(a(2)), &text(a(3)))),
            "holder" => match auth.backend_code_holder(&text(a(1)), num(a(2))) {
                Ok(rec) => obj(vec![("ok", Json::Bool(true)), ("device", record(&rec))]),
                Err(e) => refusal(e),
            },
            "bind" => Json::Bool(auth.bind_backend_code(&text(a(1)), &text(a(2)))),
            "linked" => Json::Arr(
                auth.linked_backend_code_refs()
                    .iter()
                    .map(|x| s(x))
                    .collect(),
            ),
            "stale" => Json::Num(auth.revoke_stale_credentials(num(a(1))) as f64),
            "label" => s(&clean_label(&text(a(1)))),
            "sanitize" => s(&sanitize_device_label(&text(a(1)))),
            "norm" => s(&normalize_pairing_code(&text(a(1)))),
            "instance" => s(&service_instance_name(&text(a(1)))),
            "link" => s(&pairing_link(&target(a(1)), &text(a(2)))),
            "chosen" => {
                let include = strings(a(2));
                let include: Vec<&str> = include.iter().map(String::as_str).collect();
                target_json(&chosen_target(&target(a(1)), &include))
            }
            "offered" => {
                let cfg = match a(1) {
                    Some(Json::Bool(b)) => Some(*b),
                    _ => None,
                };
                Json::Bool(pairing_offered(cfg, opt_text(a(2)).as_deref()))
            }
            "advertise" => Json::Bool(should_advertise(
                matches!(a(1), Some(Json::Bool(true))),
                matches!(a(2), Some(Json::Bool(true))),
                num(a(3)) as usize,
            )),
            _ => Json::Null,
        };
        let events: Vec<Json> = auth
            .take_events()
            .into_iter()
            .map(|e| match e {
                Event::Revoked(r) => Json::Arr(vec![s("revoked"), record(&r)]),
                Event::SignedOut(r) => Json::Arr(vec![s("signedOut"), record(&r)]),
                Event::RemovedByOwner(r, how) => {
                    Json::Arr(vec![s("removedByOwner"), record(&r), s(how)])
                }
            })
            .collect();
        let rows = Json::Arr(auth.store.rows.iter().map(record).collect());
        let out = obj(vec![("r", r), ("ev", Json::Arr(events)), ("store", rows)]);
        let mut lock = stdout.lock();
        let _ = writeln!(lock, "{}", String::from_utf16_lossy(&stringify(&out)));
        let _ = lock.flush();
    }
}
