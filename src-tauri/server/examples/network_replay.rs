//! For the network comparison (`parity/network-compare.mts`): one case per line.
//! `["picks", [[name, address, internal]…]]` → `[lan, public, tailnet]`; `["class", address]` → `[private, tailnet,
//! public]`; `["public", env, config, interface]`; `["tailscale", statusJson, interface]` → `[state, address]`;
//! `["bind", env, config]` → `{ok: address}` or `{error: message}`, plus whether it needs the loopback companion.
use liteplus_jsjson::{parse, stringify, units, Json, Object};
use liteplus_server::network::*;

fn text(j: Option<&Json>) -> Option<String> {
    match j {
        Some(Json::Str(t)) => Some(String::from_utf16_lossy(t)),
        _ => None,
    }
}
fn s(o: Option<String>) -> Json {
    o.map_or(Json::Null, |t| Json::Str(units(&t)))
}

fn main() {
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let Some(Json::Arr(c)) = parse(&units(&line)) else {
            println!("null");
            continue;
        };
        let out = match text(c.first()).as_deref() {
            Some("picks") => {
                let list: Vec<Iface> = match c.get(1) {
                    Some(Json::Arr(l)) => l
                        .iter()
                        .filter_map(|e| match e {
                            Json::Arr(e) => Some(Iface {
                                name: text(e.first()).unwrap_or_default(),
                                address: text(e.get(1)).unwrap_or_default(),
                                internal: matches!(e.get(2), Some(Json::Bool(true))),
                            }),
                            _ => None,
                        })
                        .collect(),
                    _ => vec![],
                };
                Json::Arr(vec![
                    s(pairing_lan_ip(&list)),
                    s(public_interface_ip(&list)),
                    s(tailnet_ip(&list)),
                ])
            }
            Some("class") => {
                let a = text(c.get(1)).unwrap_or_default();
                Json::Arr(vec![
                    Json::Bool(is_private_lan(&a)),
                    Json::Bool(is_tailnet(&a)),
                    Json::Bool(is_public(&a)),
                ])
            }
            Some("public") => s(public_address(
                text(c.get(1)).as_deref(),
                text(c.get(2)).as_deref(),
                text(c.get(3)).as_deref(),
            )),
            Some("tailscale") => {
                let report = text(c.get(1)).map(|t| parse(&units(&t)).map(|j| parse_tailscale(&j)));
                // None: no CLI; Some(None): it printed nothing readable.
                let report = report.flatten();
                let state = report
                    .as_ref()
                    .and_then(|r| tailscale_state(r.backend_state.as_deref()));
                let address = tailscale_address(report.as_ref(), text(c.get(2)).as_deref());
                Json::Arr(vec![s(state.map(str::to_string)), s(address)])
            }
            Some("bind") => {
                let mut o = Object::default();
                match bind_address(
                    text(c.get(1)).as_deref(),
                    c.get(2).filter(|j| !matches!(j, Json::Null)),
                ) {
                    Ok(ip) => {
                        o.set(
                            units("companion"),
                            Json::Bool(needs_loopback_companion(ip.as_deref())),
                        );
                        o.set(units("ok"), s(ip));
                    }
                    Err(e) => o.set(units("error"), Json::Str(units(&e))),
                }
                Json::Obj(o)
            }
            _ => Json::Null,
        };
        println!("{}", String::from_utf16_lossy(&stringify(&out)));
    }
}
