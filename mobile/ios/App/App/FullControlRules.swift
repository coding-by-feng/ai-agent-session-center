// FullControlRules.swift — what Full control's message handler accepts and answers (Dec 24 2026). The Mac's page
// posts `{ id, action: "unlock", nonce, device }` to `aascFullControl` (src/lib/phoneFullControl.ts);
// FullControlBridge asks for Face ID, Touch ID or the passcode and answers the Mac's nonce with this phone's key.
// The key never reaches the page. Foundation and CryptoKit only, so RulesTests checks it without Xcode.
import CryptoKit
import Foundation

struct FullControlRequest: Equatable {
    let id: String
    let nonce: String
    /// Which of the Mac's phones this is, as the Mac said it with the nonce: picks between two rows for one Mac.
    let device: String
}

enum FullControlRules {
    /// The message's own prefix (server/mobile/deviceProofs.ts), added here and never taken from the page: whatever a
    /// page asks for, the answer can only ever be an unlock, never a sign-in or a proof of an address.
    static let prefix = "aasc-full:"

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
    }

    static func postedId(_ body: Any?) -> String? {
        guard let id = (body as? [String: Any])?["id"] as? String, matches(id, "[A-Za-z0-9-]{1,64}") else { return nil }
        return id
    }

    static func request(_ body: Any?) -> FullControlRequest? {
        guard let object = body as? [String: Any], let id = postedId(object), object["action"] as? String == "unlock",
              let nonce = object["nonce"] as? String, matches(nonce, "[A-Za-z0-9_-]{32}"),
              let device = object["device"] as? String, matches(device, "[A-Za-z0-9-]{8,64}") else { return nil }
        return FullControlRequest(id: id, nonce: nonce, device: device)
    }

    struct Mac: Equatable {
        let id: String
        let name: String
    }

    /// The paired Macs saved at `origin` (LiveActivityRules.macName's rule), each with the entry its key is kept under.
    /// Never for a page over plain http on the home network: whoever sits between could pass the question on.
    static func macs(origin: String?, savedMacs json: String?) -> [Mac] {
        guard isEncrypted(origin), let json, let data = json.data(using: .utf8),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = row["id"] as? String, matches(id, "[A-Za-z0-9-]{8,64}"), row["status"] as? String == "active",
                  let one = try? JSONSerialization.data(withJSONObject: [row]),
                  let name = LiveActivityRules.macName(origin: origin, savedMacs: String(data: one, encoding: .utf8)) else { return nil }
            return Mac(id: id, name: name)
        }
    }

    /// HTTPS, or Tailscale, which encrypts by itself: 100.64.0.0/10 and *.ts.net (server/networkInfo.ts).
    static func isEncrypted(_ origin: String?) -> Bool {
        guard let origin, let url = URLComponents(string: origin), let host = url.host?.lowercased() else { return false }
        if url.scheme == "https" { return true }
        if host.hasSuffix(".ts.net") { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false).map { UInt8($0) }
        guard parts.count == 4, let first = parts[0], let second = parts[1], parts[2] != nil, parts[3] != nil else { return false }
        return first == 100 && (64...127).contains(second)
    }

    /// The device token out of a kept entry (savedMacs.ts writeMacCredentials), only when it is `device`'s.
    static func token(_ entry: String?, device: String) -> String? {
        guard let data = entry?.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["deviceId"] as? String == device,
              let token = object["deviceToken"] as? String, !token.isEmpty else { return nil }
        return token
    }

    /// HMAC-SHA256 keyed with the SHA-256 of the token, over the prefix and the nonce, hex: deviceProofs.ts challengeProof.
    static func proof(token: String, nonce: String) -> String {
        let key = SymmetricKey(data: Data(SHA256.hash(data: Data(token.utf8))))
        return HMAC<SHA256>.authenticationCode(for: Data((prefix + nonce).utf8), using: key)
            .map { String(format: "%02x", $0) }.joined()
    }

    /// The `aasc-full-control` window event's script for one answer. The detail is JSON-encoded, never spliced.
    static func outcomeScript(id: String, state: String, fields: [String: Any] = [:]) -> String? {
        var detail: [String: Any] = fields
        detail["id"] = id
        detail["state"] = state
        guard JSONSerialization.isValidJSONObject(detail),
              let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return nil }
        return "window.dispatchEvent(new CustomEvent('aasc-full-control', { detail: \(json) }))"
    }
}
