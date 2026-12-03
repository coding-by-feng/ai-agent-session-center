//! The desktop's `/api/mobile` routes: pairing codes, the device list and what it does to a device.
use super::*;

/// `PairingBody`: `include`, each of lan, tailnet and public at most once, one to three.
fn include_of(b: Option<&Json>) -> Result<Option<Vec<&'static str>>, ()> {
    let empty = Json::Obj(Object::default());
    let o = strict(Some(b.unwrap_or(&empty)), &["include"]).ok_or(())?;
    let Some(list) = o.get(&units("include")) else {
        return Ok(None);
    };
    let Json::Arr(list) = list else {
        return Err(());
    };
    let mut out: Vec<&'static str> = Vec::new();
    for k in list {
        let kind = match k {
            Json::Str(t) => match String::from_utf16_lossy(t).as_str() {
                "lan" => "lan",
                "tailnet" => "tailnet",
                "public" => "public",
                _ => return Err(()),
            },
            _ => return Err(()),
        };
        out.push(kind);
    }
    let mut unique = out.clone();
    unique.sort_unstable();
    unique.dedup();
    match (1..=3).contains(&out.len()) && unique.len() == out.len() {
        true => Ok(Some(out)),
        false => Err(()),
    }
}

pub(super) async fn create_pairing(b: Option<Json>) -> Response {
    if !pairing_offered() {
        let why = "Pairing a phone is turned off on this Mac (phonePairing: false or AASC_PHONE_PAIRING=0).";
        return refuse(409, why, Some("PAIRING_NOT_OFFERED"));
    }
    if !crate::signin::password_enabled() {
        let why = "Set a dashboard password first: phones are remote devices, and remote access needs one.";
        return refuse(409, why, Some("PASSWORD_REQUIRED"));
    }
    let Ok(include) = include_of(b.as_ref()) else {
        return refuse(
            400,
            "Choose one or more of lan, tailnet and public, each once",
            None,
        );
    };
    let chosen = chosen_target(
        &target().await,
        include.as_deref().unwrap_or(&["lan", "tailnet"]),
    );
    if include.is_some()
        && chosen.lan.is_none()
        && chosen.tailnet.is_none()
        && chosen.public_address.is_none()
    {
        let why =
            "This computer has none of the addresses you chose. Choose another, then try again.";
        return refuse(409, why, Some("NO_PAIRING_ADDRESS"));
    }
    if include.is_none() && chosen.lan.is_none() && chosen.tailnet.is_none() {
        let why = "This computer has no home-network or Tailscale address a phone can reach. Connect it to the same Wi-Fi as your phone (a private 10.x, 172.16–31.x or 192.168.x address), or sign it in to Tailscale, then try again.";
        return refuse(409, why, Some("NO_PHONE_ADDRESS"));
    }
    let now = now_ms();
    let Some(code) = with_auth(|a| a.create_pairing_code(None, false, now)) else {
        let why = format!(
            "At most {} pairing codes can be open at once",
            liteplus_server::devices::MAX_OUTSTANDING_CODES
        );
        return refuse(429, &why, None);
    };
    ok(Some(obj(vec![
        ("code", s(&code.code)),
        ("codeRef", s(&code.code_ref)),
        ("expiresAt", Json::Num(code.expires_at)),
        ("link", s(&pairing_link(&chosen, &code.code))),
        ("target", target_json(&chosen)),
    ])))
}

pub(super) fn cancel_pairing(code_ref: &str) -> Response {
    let well_formed = code_ref.len() == 32
        && code_ref
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !well_formed {
        return refuse(400, "Not a pairing code reference", None);
    }
    let now = now_ms();
    if !with_auth(|a| a.cancel_pairing_code(code_ref, now)) {
        return refuse(
            404,
            "No such pairing code: it was used, expired or withdrawn",
            None,
        );
    }
    ok(None)
}

pub(super) async fn addresses() -> Response {
    let t = target().await;
    ok(Some(obj(vec![
        ("lan", or_null(t.lan)),
        ("tailnet", or_null(t.tailnet)),
        ("public", or_null(t.public_address)),
    ])))
}

pub(super) fn devices() -> Response {
    let now = now_ms();
    let list = with_auth(|a| a.list(now));
    let devices = list
        .iter()
        .map(|d| {
            let mut v = match view_json(d) {
                Json::Obj(o) => o,
                _ => Object::default(),
            };
            let online = crate::hub::phone_online(&d.id);
            v.set(units("online"), Json::Bool(online));
            Json::Obj(v)
        })
        .collect();
    ok(Some(obj(vec![
        ("devices", Json::Arr(devices)),
        ("pairingOffered", Json::Bool(pairing_offered())),
        ("accountEnroll", account_enroll_status()),
    ])))
}

/// `phoneAccountEnroll` as the desktop last saved it (server-config.json at the start, then each switch).
static ACCOUNT_ENROLL_SAVED: LazyLock<Mutex<Option<bool>>> = LazyLock::new(|| {
    Mutex::new(
        match crate::mobile_net::start_config("phoneAccountEnroll") {
            Some(Json::Bool(b)) => Some(b),
            _ => None,
        },
    )
});

/// `AASC_PHONE_ACCOUNT_ENROLL`: 1/true or 0/false decide; anything else leaves it to the file.
fn account_enroll_env() -> Option<bool> {
    let raw = std::env::var("AASC_PHONE_ACCOUNT_ENROLL").unwrap_or_default();
    match liteplus_server::launch_line::js_trim(&raw)
        .to_lowercase()
        .as_str()
    {
        "1" | "true" => Some(true),
        "0" | "false" => Some(false),
        _ => None,
    }
}

/// `accountEnroll.status()` with no cloud connection: the setting, never available.
fn account_enroll_status() -> Json {
    let saved = *ACCOUNT_ENROLL_SAVED
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let enabled = account_enroll_env().unwrap_or(saved != Some(false));
    obj(vec![
        ("enabled", Json::Bool(enabled)),
        ("available", Json::Bool(false)),
        ("email", Json::Null),
        ("blocked", s("no-cloud")),
    ])
}

/// `PUT /pairing/account-enroll`: the desktop's switch, saved to server-config.json unless the environment decides.
pub(super) fn account_switch(b: Option<Json>) -> Response {
    let on = strict(b.as_ref(), &["enabled"]).and_then(|o| match o.get(&units("enabled")) {
        Some(Json::Bool(v)) => Some(*v),
        _ => None,
    });
    let Some(on) = on else {
        return refuse(400, "Send { enabled: true } or { enabled: false }", None);
    };
    if account_enroll_env().is_some() {
        let why = "AASC_PHONE_ACCOUNT_ENROLL is set in this Mac’s environment, so it decides this setting.";
        return refuse(409, why, Some("SET_BY_ENVIRONMENT"));
    }
    if let Err(why) = crate::signin::save_config_keys(&[("phoneAccountEnroll", Json::Bool(on))]) {
        eprintln!("[mobile] Could not save phoneAccountEnroll: {why}");
        return refuse(
            500,
            "Couldn’t save the setting. Check server-config.json.",
            Some("SAVE_FAILED"),
        );
    }
    *ACCOUNT_ENROLL_SAVED
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(on);
    let how = if on { "may" } else { "may no longer" };
    eprintln!("[mobile] Phones signed into the AASC Cloud account {how} connect");
    ok(Some(obj(vec![("accountEnroll", account_enroll_status())])))
}

pub(super) fn approve(b: Option<Json>, id: String) -> Response {
    let empty = Json::Obj(Object::default());
    let replaces = strict(Some(b.as_ref().unwrap_or(&empty)), &["replaces"]).and_then(|o| match o
        .get(&units("replaces"))
    {
        None => Some(vec![]),
        Some(Json::Arr(l)) if l.len() <= 20 => l
            .iter()
            .map(|x| match x {
                Json::Str(t) => Some(String::from_utf16_lossy(t)).filter(|t| UUID.is_match(t)),
                _ => None,
            })
            .collect(),
        _ => None,
    });
    let Some(replaces) = replaces else {
        return refuse(400, "Invalid approve request", None);
    };
    let now = now_ms();
    let done = with_auth(|a| {
        let view = a.approve(&id, now)?;
        let (replaced, skipped) = a.replace_twins(&view.id, &replaces, now);
        Some((view, replaced, skipped))
    });
    let Some((view, replaced, skipped)) = done else {
        return refuse(404, "No pending phone with that id", None);
    };
    eprintln!(
        "[mobile] Phone approved: {} ({})",
        view.label, view.platform
    );
    if !replaced.is_empty() || !skipped.is_empty() {
        eprintln!(
            "[mobile] It replaces {} older pairing(s) of {}; {} skipped",
            replaced.len(),
            view.label,
            skipped.len()
        );
    }
    let list = |l: &[String]| Json::Arr(l.iter().map(|x| s(x)).collect());
    ok(Some(obj(vec![
        ("device", view_json(&view)),
        ("replaced", list(&replaced)),
        ("skipped", list(&skipped)),
    ])))
}

pub(super) fn remove(id: &str) -> Response {
    let now = now_ms();
    if !with_auth(|a| a.deny(id, now) || a.revoke(id, now)) {
        return refuse(404, "No paired phone with that id", None);
    }
    ok(None)
}

pub(super) fn rename(b: Option<Json>, id: String) -> Response {
    let label = strict(b.as_ref(), &["label"])
        .and_then(|o| field(o, "label").ok().flatten())
        .map(|l| liteplus_server::launch_line::js_trim(&l).to_string())
        .filter(|l| (1..=80).contains(&utf16_len(l)));
    let Some(label) = label else {
        return refuse(400, "A phone name is 1 to 80 characters", None);
    };
    match with_auth(|a| a.rename(&id, &label)) {
        Some(view) => ok(Some(obj(vec![("device", view_json(&view))]))),
        None => refuse(404, "No paired phone with that id", None),
    }
}

pub(super) fn sign_out(id: &str) -> Response {
    match with_auth(|a| a.sign_out(id)) {
        Some(view) => {
            eprintln!(
                "[mobile] Phone signed out: {} ({})",
                view.label, view.platform
            );
            ok(Some(obj(vec![("device", view_json(&view))])))
        }
        None => refuse(404, "No approved phone with that id", None),
    }
}
