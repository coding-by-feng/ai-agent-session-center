// ShellRules.swift — what the app's own iOS plugins accept (AASC-17). The Swift twin of
// android/.../ShellRules.kt: same rules, same cases (RulesTests/main.swift mirrors
// ShellRulesTest.kt). Foundation (and CryptoKit, for PinRules) only, so it compiles and is tested on a Mac without Xcode.
import CryptoKit
import Foundation

enum ShellRules {
    static let vaultValueMax = 16_384
    static let cookieMaxAgeMax = 86_400

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }

    static func isVaultKey(_ key: String?) -> Bool {
        guard let key else { return false }
        return matches(key, "^[A-Za-z0-9._-]{1,128}$")
    }

    /// Cookie-safe: no ';', ',', spaces or control characters can sneak in another attribute.
    static func isSessionToken(_ token: String?) -> Bool {
        guard let token else { return false }
        return matches(token, "^[A-Za-z0-9._~+/=-]{1,4096}$")
    }

    /// scheme://host:port, with the scheme's default port written out; nil for anything without a host.
    static func originOf(_ raw: String?) -> String? {
        guard let raw, let url = URLComponents(string: raw),
              let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        let port: Int
        if let explicit = url.port {
            port = explicit
        } else if scheme == "https" {
            port = 443
        } else if scheme == "http" {
            port = 80
        } else if scheme == "capacitor" {
            // The iOS shell's own scheme (capacitor://localhost) has no port at all.
            return "\(scheme)://\(host)"
        } else {
            return nil
        }
        return "\(scheme)://\(host):\(port)"
    }

    /// Is `current` (the WebView's page) the bundled shell at `shell`? Same scheme, host and port.
    static func isShellPage(_ current: String?, _ shell: String?) -> Bool {
        guard let page = originOf(current) else { return false }
        return page == originOf(shell)
    }

    /// Four octets in canonical form: each `0`, or one to three ASCII digits with no leading zero, at most 255
    /// (= shell/src/pairingLink.ts ipv4). WebKit reads a leading-zero octet as octal, so `010.1.1.1` would pass
    /// here as private 10.x yet be dialled as 8.1.1.1: an address that passes is dialled exactly as written.
    private static func ipv4(_ host: String) -> [Int]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var nums: [Int] = []
        for part in parts {
            guard (1...3).contains(part.count), part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
                  part.count == 1 || part.first != "0",
                  let n = Int(part), (0...255).contains(n) else { return nil }
            nums.append(n)
        }
        return nums
    }

    /// = shell/src/pairingLink.ts isPrivateLanAddress / isTailnetAddress.
    static func isPairableHost(_ host: String) -> Bool {
        guard let ip = ipv4(host) else { return false }
        let (a, b) = (ip[0], ip[1])
        let lan = a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 169 && b == 254)
        let tailnet = a == 100 && (64...127).contains(b)
        return lan || tailnet
    }

    /// A paired Mac's origin as the shell sends it: http(s)://<private or tailnet IPv4>:<port>, nothing else. https is
    /// a Mac's home network with its TLS pin (Nov 28 2026; PinRules), trusted only by that pin.
    static func macOrigin(_ raw: String?) -> String? {
        guard let raw, let url = URLComponents(string: raw), let scheme = url.scheme, scheme == "http" || scheme == "https",
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.percentEncodedPath.isEmpty || url.percentEncodedPath == "/",
              let host = url.host, let port = url.port, (1...65535).contains(port), isPairableHost(host) else { return nil }
        return "\(scheme)://\(host):\(port)"
    }

    /// A TLS pin: SHA-256 of a certificate's DER bytes, 64 lowercase hex (= ShellRules.kt isFingerprint, pairingLink.ts).
    static func isFingerprint(_ raw: String?) -> Bool {
        guard let raw else { return false }
        return matches(raw, "^[0-9a-f]{64}$")
    }
}

/// Encrypted home-network connections by certificate pinning (Nov 28 2026) = android PinRules.kt, case for case. A
/// paired Mac also answers TLS on its port with a self-signed certificate; the phone learns its SHA-256 (the pin) from
/// the pairing QR or a proven /paths answer and opens https://<lan>:<port>. Such an origin is trusted ONLY when the
/// leaf certificate hashes to the pin saved for that exact origin; anything else keeps the system's own checks.
enum PinRules {
    static let methods: Set<String> = ["GET", "POST", "PUT", "DELETE"]
    /// ShellBridge.request's timeouts, in milliseconds (= the shell's CapacitorHttp timeouts, 15_000).
    static let timeoutDefaultMs = 15_000
    static let timeoutMinMs = 1_000
    static let timeoutMaxMs = 30_000
    /// A request or response body bigger than this is refused rather than held in memory and sent across the bridge.
    static let bodyMaxBytes = 32 * 1024 * 1024
    private static let base64MaxChars = (bodyMaxBytes + 2) / 3 * 4

    static func sha256Hex(_ der: Data) -> String {
        SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
    }

    /// Does the certificate `der` hash to `pin`? Compared in constant time; a malformed pin never matches.
    static func certMatches(_ der: Data?, pin: String?) -> Bool {
        guard let der, !der.isEmpty, let pin, ShellRules.isFingerprint(pin) else { return false }
        let a = Array(sha256Hex(der).utf8), b = Array(pin.utf8)
        guard a.count == b.count else { return false }
        return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }

    /// The pin for `origin` from `table`, when it is a paired-Mac-shaped https origin: a name (aasc.work) is never pinned.
    static func pin(for origin: String?, in table: [String: String]) -> String? {
        guard let origin = ShellRules.originOf(origin), origin.hasPrefix("https://"), ShellRules.macOrigin(origin) != nil else { return nil }
        return table[origin]
    }

    struct AllowList: Equatable {
        let origins: Set<String>
        let pins: [String: String]
    }

    /// allowOrigins' arguments checked as a whole, or nil (BAD_ORIGIN): every origin a paired-Mac origin; every pin key
    /// one too, https and listed, every value a fingerprint; and every https origin has a pin.
    static func allowList(_ rawOrigins: [Any?], _ rawPins: [String: Any]?) -> AllowList? {
        var origins = Set<String>()
        for raw in rawOrigins {
            guard let origin = ShellRules.macOrigin(raw as? String) else { return nil }
            origins.insert(origin)
        }
        var pins: [String: String] = [:]
        for (key, value) in rawPins ?? [:] {
            guard let origin = ShellRules.macOrigin(key), origin.hasPrefix("https://"), origins.contains(origin),
                  let pin = value as? String, ShellRules.isFingerprint(pin) else { return nil }
            if let earlier = pins[origin], earlier != pin { return nil } // two spellings of one origin must agree
            pins[origin] = pin
        }
        if origins.contains(where: { $0.hasPrefix("https://") && pins[$0] == nil }) { return nil }
        return AllowList(origins: origins, pins: pins)
    }

    /// ShellBridge.request's URL, or nil: https, an explicit port, no user info, its origin a paired-Mac origin.
    static func requestUrl(_ raw: String?) -> URL? {
        guard let raw, let parts = URLComponents(string: raw), parts.scheme == "https", parts.user == nil, parts.password == nil,
              let host = parts.host, let port = parts.port, ShellRules.macOrigin("https://\(host):\(port)") != nil else { return nil }
        return parts.url
    }

    /// A timeout the caller gave (ms), clamped to 1–30 s; absent → 15 s.
    static func timeoutMs(_ raw: Int?) -> Int {
        guard let raw else { return timeoutDefaultMs }
        return min(max(raw, timeoutMinMs), timeoutMaxMs)
    }

    /// Headers as given, or nil when a name isn't an HTTP token or a value isn't a string / holds a line break or NUL.
    static func headers(_ raw: [String: Any]?) -> [String: String]? {
        var out: [String: String] = [:]
        for (name, value) in raw ?? [:] {
            guard let text = value as? String, name.range(of: "^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$", options: .regularExpression) != nil,
                  text.count <= 16_384, // by scalar: "\r\n" is ONE Character in Swift, so a per-Character check misses it
                  !text.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" || $0 == "\u{0}" }) else { return nil }
            out[name] = text
        }
        return out
    }

    /// What a request sends: `bytes` nil = no body.
    struct RequestBody: Equatable {
        let bytes: Data?
    }

    private static func absent(_ raw: Any?) -> Bool { raw == nil || raw is NSNull }

    /// ShellBridge.request's body, or nil (BAD_REQUEST): `data` (a string as-is, an object or array as JSON, UTF-8) or
    /// `bytes` (standard base64, sent exactly as given, at most bodyMaxBytes), never both. Neither → no body.
    static func requestBody(data rawData: Any?, bytes rawBytes: Any?) -> RequestBody? {
        if !absent(rawBytes) {
            guard absent(rawData), let text = rawBytes as? String, text.count <= base64MaxChars,
                  let bytes = Data(base64Encoded: text), bytes.count <= bodyMaxBytes else { return nil }
            return RequestBody(bytes: bytes)
        }
        guard let raw = rawData, !(raw is NSNull) else { return RequestBody(bytes: nil) }
        if let text = raw as? String { return RequestBody(bytes: Data(text.utf8)) }
        if raw is [Any] || raw is [String: Any] {
            guard JSONSerialization.isValidJSONObject(raw), let json = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
            return RequestBody(bytes: json)
        }
        if let number = raw as? NSNumber { return RequestBody(bytes: Data(number.stringValue.utf8)) }
        return nil
    }

    /// Is this a JSON Content-Type (application/json, or any `+json`)?
    static func isJson(_ contentType: String?) -> Bool {
        guard let type = contentType?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() else { return false }
        return type == "application/json" || type.hasSuffix("+json")
    }

    /// The response's `data`: the parsed JSON for a JSON Content-Type (the raw text when it won't parse), else the text.
    static func responseData(contentType: String?, body: String) -> Any {
        guard isJson(contentType), let data = body.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else { return body }
        return value
    }
}

/// The biometric prompt's title: one line from the shell, at most 60 characters (= PromptRules in ExtrasRules.kt).
enum PromptRules {
    static let defaultTitle = "Unlock AASC"

    static func title(_ raw: String?) -> String {
        let clean = String((raw ?? "").unicodeScalars.filter { $0.value >= 0x20 && $0.value != 0x7F }.map(Character.init))
            .trimmingCharacters(in: .whitespaces)
        let short = String(clean.prefix(60))
        return short.isEmpty ? defaultTitle : short
    }
}
