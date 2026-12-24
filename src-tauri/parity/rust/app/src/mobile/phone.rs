//! The routes a phone calls: pair, sign in, prove this Mac, its paths, unpair.
use super::*;

/// `PairBody`.
fn pair_body(b: Option<&Json>) -> Option<(String, String, String)> {
    let o = strict(b, &["code", "label", "platform", "beCodeRef"])?;
    let code = field(o, "code").ok()??;
    let label = field(o, "label").ok()??;
    let platform = field(o, "platform").ok()??;
    let be = field(o, "beCodeRef").ok()?;
    let be_ok = be.is_none_or(|r| {
        (1..=64).contains(&r.len())
            && r.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    });
    let ok = (4..=32).contains(&utf16_len(&code))
        && (1..=200).contains(&utf16_len(&label))
        // `desktop`, another computer's AASC, is left out here.
        && matches!(platform.as_str(), "ios" | "android")
        && be_ok;
    ok.then_some((code, label, platform))
}

pub(super) async fn pair(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let ip = crate::local::client_ip(&req);
    let Some((code, label, platform)) = pair_body(b.as_ref()) else {
        return refuse(400, "Invalid pairing request", None);
    };
    let now = now_ms();
    let Some(got) = with_auth(|a| a.redeem(&code, &label, &platform, now)) else {
        crate::signin::limiter_strike(&ip);
        return refuse(
            401,
            "Pairing code is wrong or expired",
            Some("INVALID_PAIRING_CODE"),
        );
    };
    eprintln!(
        "[mobile] Phone paired ({}): {} ({})",
        got.device.status.as_str(),
        got.device.label,
        got.device.platform
    );
    send(
        StatusCode::CREATED,
        obj(vec![
            ("success", Json::Bool(true)),
            (
                "data",
                obj(vec![
                    ("deviceId", s(&got.device.id)),
                    ("deviceToken", s(&got.device_token)),
                    ("confirmCode", s(&got.device.confirm_code)),
                    ("status", s(got.device.status.as_str())),
                ]),
            ),
        ]),
    )
}

/// `EnrollBody`, then the account way in, which needs a cloud connection.
pub(super) async fn enroll(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let keyed = |n: usize| {
        move |t: &String| {
            t.len() == n
                && t.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        }
    };
    let valid = strict(
        b.as_ref(),
        &[
            "macDeviceId",
            "ticket",
            "phoneKey",
            "nonce",
            "label",
            "platform",
        ],
    )
    .is_some_and(|o| {
        matching(o, "macDeviceId", &UUID).is_some()
            && field(o, "ticket")
                .ok()
                .flatten()
                .is_some_and(|t| keyed(43)(&t))
            && field(o, "phoneKey")
                .ok()
                .flatten()
                .is_some_and(|t| keyed(87)(&t))
            && matching(o, "nonce", &HEX64).is_some()
            && field(o, "label").is_ok_and(|l| l.is_none_or(|l| (1..=200).contains(&utf16_len(&l))))
            && field(o, "platform")
                .ok()
                .flatten()
                .is_some_and(|p| p == "ios" || p == "android")
    });
    if !valid {
        return refuse(400, "Invalid enroll request", None);
    }
    // `accountEnroll.enroll`: with no cloud connection, no ticket names this Mac.
    refuse(
        409,
        "This isn’t the Mac the ticket names",
        Some("NOT_THIS_MAC"),
    )
}

pub(super) async fn challenge(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let Some(id) = strict(b.as_ref(), &["deviceId"]).and_then(|o| matching(o, "deviceId", &UUID))
    else {
        return refuse(400, "Invalid request", None);
    };
    let now = now_ms();
    let (nonce, expires) = with_auth(|a| a.create_challenge(&id, now));
    ok(Some(obj(vec![
        ("nonce", s(&nonce)),
        ("expiresAt", Json::Num(expires)),
    ])))
}

pub(super) async fn identify(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let at = ends(&req);
    let asked = strict(b.as_ref(), &["tag", "nonce"])
        .and_then(|o| Some((matching(o, "tag", &HEX64)?, matching(o, "nonce", &HEX64)?)));
    let Some((tag, nonce)) = asked else {
        return refuse(400, "Invalid request", None);
    };
    let proof = with_auth(|a| {
        let prover = a.mac_prover(&tag, &nonce);
        let address = if prover.vouched {
            &at.bound
        } else {
            &at.reached_at
        };
        prover.over(address)
    });
    ok(Some(obj(vec![("proof", s(&proof))])))
}

pub(super) async fn session(req: Request, b: Option<Json>, tls: bool) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let ip = crate::local::client_ip(&req);
    let Some((id, nonce, proof)) = device_proof(b.as_ref()) else {
        return refuse(400, "Invalid request", None);
    };
    let now = now_ms();
    let device = match with_auth(|a| a.exchange(&id, &nonce, &proof, now)) {
        Ok(d) => d,
        Err(Refusal::Pending) => {
            return refuse(
                403,
                "Approve this phone on your Mac first",
                Some("DEVICE_PENDING"),
            );
        }
        Err(why) => {
            if why == Refusal::Invalid {
                crate::signin::limiter_strike(&ip);
            }
            let code = if why == Refusal::Revoked {
                "DEVICE_REVOKED"
            } else {
                "DEVICE_UNKNOWN"
            };
            return refuse(401, "This phone is no longer paired", Some(code));
        }
    };
    let Some(token) = crate::signin::create_device_session(&device.id) else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response();
    };
    // Warm the Tailscale answer for the /paths that follows.
    tokio::spawn(async {
        let _ = crate::mobile_net::tailnet_address().await;
    });
    let ttl = liteplus_server::auth::TOKEN_TTL_SECONDS as f64;
    let res = ok(Some(obj(vec![
        ("token", s(&token)),
        ("expiresIn", Json::Num(ttl)),
        ("device", view_json(&device)),
    ])));
    crate::signin::with_cookie(res, &token, &req.headers().clone(), tls)
}

/// `sessionOf` (the Bearer header only), striking a miss.
fn signed_in(h: &HeaderMap, ip: &str) -> Result<Option<String>, Box<Response>> {
    match crate::signin::bearer_session(h) {
        Some(device) => Ok(device),
        None => {
            crate::signin::limiter_strike(ip);
            Err(Box::new(refuse(
                401,
                "Sign in first",
                Some("NOT_SIGNED_IN"),
            )))
        }
    }
}

pub(super) async fn backend_code(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let ip = crate::local::client_ip(&req);
    if strict(b.as_ref(), &[]).is_none() {
        return refuse(400, "Invalid request", None);
    }
    let device = match signed_in(&req.headers().clone(), &ip) {
        Ok(d) => d,
        Err(r) => return *r,
    };
    let Some(id) = device else {
        return refuse(
            403,
            "Only a paired phone gets a backend code",
            Some("NOT_A_PHONE"),
        );
    };
    let now = now_ms();
    match with_auth(|a| a.backend_code_holder(&id, now)) {
        Ok(_) => no_cloud(),
        Err(Refusal::Pending) => refuse(
            403,
            "Approve this phone on your Mac first",
            Some("DEVICE_PENDING"),
        ),
        Err(why) => {
            let code = if why == Refusal::Revoked {
                "DEVICE_REVOKED"
            } else {
                "DEVICE_UNKNOWN"
            };
            refuse(401, "This phone is no longer paired", Some(code))
        }
    }
}

pub(super) async fn paths(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, true) {
        return refused;
    }
    let ip = crate::local::client_ip(&req);
    let Some(nonce) = strict(b.as_ref(), &["nonce"]).and_then(|o| matching(o, "nonce", &HEX64))
    else {
        return refuse(400, "Invalid request", None);
    };
    let device = match signed_in(&req.headers().clone(), &ip) {
        Ok(d) => d,
        Err(r) => return *r,
    };
    let Some(id) = device else {
        let why = "Only a paired phone or computer gets this Mac’s Tailscale address";
        return refuse(403, why, Some("NOT_A_PHONE"));
    };
    let t = target().await;
    let port = f64::from(t.port);
    let answered = with_auth(|a| {
        let proof = a.paths_proof(&id, &nonce, t.tailnet.as_deref(), port)?;
        let tls = t
            .tls_fingerprint
            .as_ref()
            .and_then(|f| a.tls_proof(&id, &nonce, f).map(|p| (f.clone(), p)));
        Some((proof, tls))
    });
    let Some((proof, tls)) = answered else {
        return refuse(
            401,
            "This phone is no longer paired",
            Some("DEVICE_UNKNOWN"),
        );
    };
    let mut pairs = vec![
        ("tailnet", or_null(t.tailnet)),
        ("port", Json::Num(port)),
        ("proof", s(&proof)),
    ];
    if let Some((fingerprint, tls_proof)) = tls {
        pairs.push(("tlsFingerprint", s(&fingerprint)));
        pairs.push(("tlsProof", s(&tls_proof)));
    }
    ok(Some(obj(pairs)))
}

pub(super) async fn unpair(req: Request, b: Option<Json>) -> Response {
    if let Some(refused) = public_gate(&req, false) {
        return refused;
    }
    let ip = crate::local::client_ip(&req);
    let Some((id, nonce, proof)) = device_proof(b.as_ref()) else {
        return refuse(400, "Invalid request", None);
    };
    let now = now_ms();
    if !with_auth(|a| a.unpair(&id, &nonce, &proof, now)) {
        crate::signin::limiter_strike(&ip);
        return refuse(401, "This phone is not paired", Some("DEVICE_UNKNOWN"));
    }
    ok(None)
}
