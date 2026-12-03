//! Where other devices find this Mac (`server/networkInfo.ts`, `mobile/publicAddress.ts`, `bindAddress.ts`, the
//! parsing in `tailscaleStatus.ts`): address classes, the pairing QR's home-network and public addresses picked from
//! the interfaces in Node's order, the Tailscale CLI's answer, and the bind address. Reading the interfaces and
//! running the CLI is the front door's.
use liteplus_jsjson::{units, Json};

use crate::launch_line::js_trim;

/// One IPv4 address of an interface, as `os.networkInterfaces()` lists it (`internal`: a loopback interface).
#[derive(Clone, Debug, PartialEq)]
pub struct Iface {
    pub name: String,
    pub address: String,
    pub internal: bool,
}

/// Canonical dotted-quad only: four octets, each `0` or digits with no leading zero, each at most 255.
pub fn octets_of(address: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = address.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u8; 4];
    for (slot, p) in out.iter_mut().zip(&parts) {
        let ok = !p.is_empty()
            && p.len() <= 3
            && p.bytes().all(|b| b.is_ascii_digit())
            && (p.len() == 1 || !p.starts_with('0'));
        if !ok {
            return None;
        }
        *slot = p.parse::<u16>().ok().filter(|n| *n <= 255)? as u8;
    }
    Some(out)
}

/// 10/8, 172.16/12, 192.168/16 and link-local 169.254/16.
pub fn is_private_lan(address: &str) -> bool {
    matches!(
        octets_of(address),
        Some([10, ..] | [172, 16..=31, ..] | [192, 168, ..] | [169, 254, ..])
    )
}

/// Tailscale's CGNAT range, 100.64.0.0/10.
pub fn is_tailnet(address: &str) -> bool {
    matches!(octets_of(address), Some([100, 64..=127, ..]))
}

/// A routable unicast IPv4: none of private, Tailscale/carrier NAT, loopback, "this network", multicast or reserved.
pub fn is_public(address: &str) -> bool {
    match octets_of(address) {
        Some([0 | 127, ..]) | None => false,
        Some([a, ..]) if a >= 224 => false,
        Some(_) => !is_private_lan(address) && !is_tailnet(address),
    }
}

/// Container and VM bridges and VPN tunnels: a phone on the same Wi-Fi can't reach their addresses.
fn is_virtual(name: &str) -> bool {
    const PREFIXES: [&str; 19] = [
        "docker",
        "br-",
        "veth",
        "virbr",
        "lxcbr",
        "lxdbr",
        "cni",
        "flannel",
        "cali",
        "tailscale",
        "utun",
        "wg",
        "zt",
        "tun",
        "tap",
        "bridge",
        "vmnet",
        "vboxnet",
        "podman",
    ];
    PREFIXES.iter().any(|p| name.starts_with(p))
}

/// The interface names in the order they first appear (`Object.keys(networkInterfaces())`).
fn names(ifaces: &[Iface]) -> Vec<&str> {
    let mut out: Vec<&str> = Vec::new();
    for i in ifaces {
        if !out.contains(&i.name.as_str()) {
            out.push(&i.name);
        }
    }
    out
}

fn first_on<'a>(ifaces: &'a [Iface], name: &str, test: impl Fn(&str) -> bool) -> Option<&'a str> {
    ifaces
        .iter()
        .find(|i| i.name == name && !i.internal && test(&i.address))
        .map(|i| i.address.as_str())
}

/// `getPairingLanIP`: a private address on a real interface, the preferred names first.
pub fn pairing_lan_ip(ifaces: &[Iface]) -> Option<String> {
    let usable = |name: &str| {
        (!is_virtual(name))
            .then(|| first_on(ifaces, name, is_private_lan))
            .flatten()
    };
    ["en0", "en1", "eth0", "wlan0"]
        .into_iter()
        .chain(names(ifaces))
        .find_map(usable)
        .map(str::to_string)
}

/// `getPublicInterfaceIP`: a public IPv4 on a real interface.
pub fn public_interface_ip(ifaces: &[Iface]) -> Option<String> {
    names(ifaces)
        .into_iter()
        .filter(|n| !is_virtual(n))
        .find_map(|n| first_on(ifaces, n, is_public))
        .map(str::to_string)
}

/// `getTailnetIP`: the first 100.64.0.0/10 address on any interface.
pub fn tailnet_ip(ifaces: &[Iface]) -> Option<String> {
    names(ifaces)
        .into_iter()
        .find_map(|n| first_on(ifaces, n, is_tailnet))
        .map(str::to_string)
}

/// `pairingPublicAddress`: `AASC_PUBLIC_ADDRESS`, else the file's `publicAddress`, else the interface's; only a
/// public address counts. `config`: the file's value when it is a string (Node trims what it is given).
pub fn public_address(
    env: Option<&str>,
    config: Option<&str>,
    interface: Option<&str>,
) -> Option<String> {
    let raw = js_trim(env.or(config).or(interface).unwrap_or(""));
    (!raw.is_empty() && is_public(raw)).then(|| raw.to_string())
}

/// What `tailscale status --json` said that this needs: its state and the first Tailscale address it listed.
#[derive(Debug, Default, PartialEq)]
pub struct TailscaleReport {
    pub backend_state: Option<String>,
    pub address: Option<String>,
}

/// `parseTailscaleStatus`, the parts the pairing target reads. Fields of the wrong type count as missing.
pub fn parse_tailscale(json: &Json) -> TailscaleReport {
    let Json::Obj(o) = json else {
        return TailscaleReport::default();
    };
    let get = |k: &str| o.get(&units(k));
    let list = |j: Option<&Json>| match j {
        Some(Json::Arr(a)) => a.clone(),
        _ => vec![],
    };
    let self_ips = match get("Self") {
        Some(Json::Obj(s)) => list(s.get(&units("TailscaleIPs"))),
        _ => vec![],
    };
    let address = list(get("TailscaleIPs"))
        .iter()
        .chain(self_ips.iter())
        .find_map(|c| match c {
            Json::Str(s) => Some(String::from_utf16_lossy(s)).filter(|a| is_tailnet(a)),
            _ => None,
        });
    let backend_state = match get("BackendState") {
        Some(Json::Str(s)) if !s.is_empty() => Some(String::from_utf16_lossy(s)),
        _ => None,
    };
    TailscaleReport {
        backend_state,
        address,
    }
}

/// `stateOf`: a state the CLI names, or none for any other answer.
pub fn tailscale_state(backend_state: Option<&str>) -> Option<&'static str> {
    match backend_state? {
        "Running" => Some("connected"),
        "NeedsLogin" | "NeedsMachineAuth" => Some("signed-out"),
        "Stopped" => Some("stopped"),
        "Starting" | "NoState" => Some("not-running"),
        _ => None,
    }
}

/// The Tailscale address the QR names: the CLI's when it names a known state; otherwise the interface's, then
/// whatever the CLI listed (R26).
pub fn tailscale_address(
    report: Option<&TailscaleReport>,
    interface: Option<&str>,
) -> Option<String> {
    let named = report.and_then(|r| tailscale_state(r.backend_state.as_deref()));
    let reported = report.and_then(|r| r.address.clone());
    match named {
        Some(_) => reported,
        None => interface.map(str::to_string).or(reported),
    }
}

/// `resolveBindAddress`: `AASC_BIND_ADDRESS` (when not blank) over the file's `bindAddress`, as text (zod's output:
/// the trimmed value); none for every interface; an error (Node exits 78) for anything that is not an IP address.
pub fn bind_address(env: Option<&str>, config: Option<&Json>) -> Result<Option<String>, String> {
    let from_env = env.is_some_and(|e| !js_trim(e).is_empty());
    let raw: Option<Json> = match env {
        Some(e) if from_env => Some(Json::Str(units(e))),
        _ => config.cloned(),
    };
    let text = match &raw {
        None | Some(Json::Null) => return Ok(None),
        Some(Json::Str(s)) if js_trim(&String::from_utf16_lossy(s)).is_empty() => return Ok(None),
        Some(Json::Str(s)) => Some(js_trim(&String::from_utf16_lossy(s)).to_string()),
        Some(_) => None,
    };
    let source = if from_env {
        "AASC_BIND_ADDRESS"
    } else {
        "bindAddress in server-config.json (AASC_BIND_ADDRESS)"
    };
    let shown = raw
        .as_ref()
        .map(|j| String::from_utf16_lossy(&liteplus_jsjson::stringify(j)))
        .unwrap_or_default();
    let refused = || {
        format!("{source} must be an IP address such as 127.0.0.1 or this machine's Tailscale address, not {shown}.")
    };
    let text = text.ok_or_else(refused)?;
    match text.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(_)) if octets_of(&text).is_some() => Ok(Some(text)),
        Ok(std::net::IpAddr::V6(_)) => Ok(Some(text)),
        _ => Err(refused()),
    }
}

/// `needsLoopbackCompanion`: a bind that doesn't answer on 127.0.0.1 by itself (Node compares the text).
pub fn needs_loopback_companion(bind: Option<&str>) -> bool {
    bind.is_some_and(|b| !matches!(b, "0.0.0.0" | "::" | "127.0.0.1"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn i(name: &str, address: &str) -> Iface {
        Iface {
            name: name.into(),
            address: address.into(),
            internal: name == "lo0",
        }
    }

    #[test]
    fn picks_like_node() {
        let list = [
            i("lo0", "127.0.0.1"),
            i("utun3", "100.70.1.2"),
            i("bridge100", "192.168.64.1"),
            i("en7", "10.0.0.5"),
            i("en1", "8.8.8.8"),
        ];
        assert_eq!(pairing_lan_ip(&list).as_deref(), Some("10.0.0.5"));
        assert_eq!(public_interface_ip(&list).as_deref(), Some("8.8.8.8"));
        assert_eq!(tailnet_ip(&list).as_deref(), Some("100.70.1.2"));
        assert!(!is_public("100.64.0.1") && !is_public("010.1.1.1") && is_public("1.1.1.1"));
        assert_eq!(
            public_address(None, Some(" 9.9.9.9 "), None).as_deref(),
            Some("9.9.9.9")
        );
        assert!(bind_address(Some(" "), Some(&Json::Num(1.0))).is_err());
        assert_eq!(
            bind_address(Some("127.0.0.1"), None),
            Ok(Some("127.0.0.1".into()))
        );
        assert!(
            needs_loopback_companion(Some("100.64.0.1")) && !needs_loopback_companion(Some("::"))
        );
    }
}
