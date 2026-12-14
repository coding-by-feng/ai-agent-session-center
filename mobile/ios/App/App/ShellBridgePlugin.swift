// ShellBridgePlugin.swift — the shell's other native needs on iOS (AASC-17):
//   setSessionCookie / clearSessionCookie  the Mac's session cookie, HttpOnly, in the WebView's store
//   allowOrigins                           which paired-Mac origins the WebView may load, and each https one's pin
//   request                                native HTTP to a pinned https Mac origin (CapacitorHttp can't pin; Nov 28 2026)
//   scanQr                                 the pairing QR with VisionKit's live scanner (QrScanSession.swift)
//   pushConfigured                         false until APNs is set up (Apple Developer Program, AASC-19)
//   biometricStatus / authenticate / bootId  the biometric lock's native half (AASC-21, biometricLock.ts decides)
//   discoverMacs                           Bonjour `_aasc._tcp` on this Wi-Fi, for the LAN rescan (LanDiscovery.swift)
// The share extension and widget come with their iOS halves later. Serves the bundled
// shell page only (ShellOnly.swift).
import Capacitor
import Foundation
import LocalAuthentication
import WebKit

@objc(ShellBridgePlugin)
public class ShellBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShellBridgePlugin"
    public let jsName = "ShellBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSessionCookie", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearSessionCookie", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "allowOrigins", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pushConfigured", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "biometricStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "authenticate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bootId", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverMacs", returnType: CAPPluginReturnPromise),
    ]

    /// The origins of the paired Macs, as the shell last listed them. Main thread only. Their pins live in PinTrust.
    private var allowed: Set<String> = []

    private func cookie(origin: String, value: String, maxAge: Int) -> HTTPCookie? {
        guard let url = URL(string: origin), let host = url.host else { return nil }
        // Same attributes as the Mac's own Set-Cookie (mobileRouter.ts), no Secure: plain http.
        return HTTPCookie(properties: [
            .domain: host,
            .path: "/",
            .name: "auth_token",
            .value: value,
            .maximumAge: String(maxAge),
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict.rawValue,
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
        ])
    }

    private func store(_ call: CAPPluginCall, _ cookie: HTTPCookie?) {
        guard let cookie, let cookies = bridge?.webView?.configuration.websiteDataStore.httpCookieStore else {
            call.reject("The cookie wasn't stored", "FAILED")
            return
        }
        cookies.setCookie(cookie) { call.resolve() }
    }

    @objc func setSessionCookie(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let origin = ShellRules.macOrigin(call.getString("origin"))
            let token = call.getString("token")
            let maxAge = call.getInt("maxAgeSeconds") ?? 0
            guard let origin, ShellRules.isSessionToken(token), let token, (1...ShellRules.cookieMaxAgeMax).contains(maxAge) else {
                call.reject("Bad session cookie", "BAD_COOKIE")
                return
            }
            self.store(call, self.cookie(origin: origin, value: token, maxAge: maxAge))
        }
    }

    @objc func clearSessionCookie(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            guard let origin = ShellRules.macOrigin(call.getString("origin")), let host = URL(string: origin)?.host,
                  let cookies = self.bridge?.webView?.configuration.websiteDataStore.httpCookieStore else {
                call.reject("Bad origin", "BAD_COOKIE")
                return
            }
            cookies.getAllCookies { all in
                let mine = all.filter { $0.name == "auth_token" && $0.domain == host }
                let group = DispatchGroup()
                for c in mine {
                    group.enter()
                    cookies.delete(c) { group.leave() }
                }
                group.notify(queue: .main) { call.resolve() }
            }
        }
    }

    @objc func allowOrigins(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let raw: [Any?] = call.getArray("origins")?.map { $0 as Any? } ?? []
            let pins: [String: Any]? = call.getObject("pins").map { $0.mapValues { $0 as Any } }
            guard let list = PinRules.allowList(raw, pins) else {
                call.reject("Bad origin", "BAD_ORIGIN")
                return
            }
            self.allowed = list.origins
            PinTrust.set(list.pins)
            call.resolve()
        }
    }

    /// Every TLS challenge in the main WebView (page, fetch, wss) comes here through Capacitor's delegation handler.
    /// A pinned Mac origin is answered by its pin alone; anything else (false) keeps Capacitor's and the system's handling.
    override public func handleWKWebViewURLAuthenticationChallenge(
        _ challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) -> Bool {
        guard let answer = PinTrust.answer(challenge) else { return false }
        completionHandler(answer.0, answer.1)
        return true
    }

    /// One request to a pinned https Mac origin: no redirects, no cookies, timeouts in ms, `data` or base64 `bytes`.
    /// Resolves { status, data } like CapacitorHttp (JSON parsed for a JSON Content-Type). No message carries a header,
    /// a body, a token or the URL.
    @objc func request(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let method = call.getString("method") ?? ""
            let headers = PinRules.headers(call.getObject("headers").map { $0.mapValues { $0 as Any } })
            guard PinRules.methods.contains(method), let url = PinRules.requestUrl(call.getString("url")),
                  let pin = call.getString("pin"), ShellRules.isFingerprint(pin), let headers,
                  let body = PinRules.requestBody(data: call.getValue("data"), bytes: call.getValue("bytes")) else {
                call.reject("Bad request", "BAD_REQUEST")
                return
            }
            let connectMs = PinRules.timeoutMs(call.getInt("connectTimeout"))
            let readMs = PinRules.timeoutMs(call.getInt("readTimeout"))
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Double(readMs) / 1000)
            req.httpMethod = method
            for (name, value) in headers { req.setValue(value, forHTTPHeaderField: name) }
            if method != "GET", let bytes = body.bytes { req.httpBody = bytes } // a GET never sends a body
            PinnedRequest(pin: pin, totalSeconds: Double(connectMs + readMs) / 1000).send(req) { outcome in
                switch outcome {
                case let .answer(status, contentType, text):
                    call.resolve(["status": status, "data": PinRules.responseData(contentType: contentType, body: text)])
                case .tooLarge: call.reject("The Mac's answer was too large.", "TOO_LARGE")
                case .unreachable: call.reject("The Mac didn't answer.", "UNREACHABLE")
                }
            }
        }
    }

    /// The pairing QR (iOS 16+, a phone with the scanner). The shell parses the text like a pasted link.
    @objc func scanQr(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            guard #available(iOS 16.0, *) else {
                call.reject("The scanner isn't available on this phone.", "SCANNER_UNAVAILABLE")
                return
            }
            // fromShellOnly runs this on the main queue.
            MainActor.assumeIsolated { QrScanSession.start(from: self.bridge?.viewController, call: call) }
        }
    }

    /// Push stays off until the app is built with the APNs entitlement (Apple Developer Program).
    /// Then this returns true and the shell registers as on Android (README "Turning push on").
    @objc func pushConfigured(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            call.resolve(["configured": Bundle.main.object(forInfoDictionaryKey: "AASCPushConfigured") as? Bool == true])
        }
    }

    /// Face ID / Touch ID, or the passcode: what the lock may ask for.
    @objc func biometricStatus(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            var error: NSError?
            call.resolve(["available": LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)])
        }
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let reason = PromptRules.title(call.getString("reason"))
            LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
                // Cancelled, locked out or no biometrics: the app stays locked. The reason is a code, never user data.
                call.resolve(ok ? ["ok": true] : ["ok": false, "code": (error as NSError?)?.code ?? -1])
            }
        }
    }

    /// Changes on every restart (biometricLock.ts locks after one): the kernel's boot time.
    @objc func bootId(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            var boot = timeval()
            var size = MemoryLayout<timeval>.stride
            var mib: [Int32] = [CTL_KERN, KERN_BOOTTIME]
            let ok = sysctl(&mib, 2, &boot, &size, nil, 0) == 0 && boot.tv_sec > 0
            call.resolve(ok ? ["bootId": String(boot.tv_sec)] : ["bootId": NSNull()])
        }
    }

    /// The Macs advertising on this Wi-Fi, and the phone's own addresses; the shell checks every address before it uses one.
    @objc func discoverMacs(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            LanDiscovery().browse(seconds: DiscoveryRules.browseSeconds(call.getInt("timeoutMs"))) { services in
                call.resolve(["services": services, "local": localIPv4()])
            }
        }
    }

    /// Capacitor asks every plugin before it decides where a navigation goes. A paired Mac's origin (http, or https
    /// for a pinned home network) stays in the WebView (false); anything else gets Capacitor's default: the app's own
    /// origin and *.aasc.work stay, everything else opens in Safari.
    override public func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url, url.scheme == "http" || url.scheme == "https",
              let origin = ShellRules.originOf(url.absoluteString), allowed.contains(origin) else { return nil }
        return false
    }
}

/// The pins the shell last listed (allowOrigins), read by every TLS challenge handler: the main WebView (above), the
/// call page (CallLayerPlugin), downloads (FileSaveBridge) and the pinned request.
enum PinTrust {
    private static let lock = NSLock()
    private static var table: [String: String] = [:]

    static func set(_ pins: [String: String]) {
        lock.lock()
        table = pins
        lock.unlock()
    }

    private static func current() -> [String: String] {
        lock.lock()
        defer { lock.unlock() }
        return table
    }

    /// The answer for a server-trust challenge to a pinned Mac origin (`explicit` overrides the table: the request's
    /// own pin): accept when the leaf certificate hashes to the pin, cancel otherwise. Nil: not pinned, not ours.
    static func answer(_ challenge: URLAuthenticationChallenge, pin explicit: String? = nil) -> (URLSession.AuthChallengeDisposition, URLCredential?)? {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, space.protocol == "https",
              let trust = space.serverTrust else { return nil }
        let origin = "https://\(space.host):\(space.port)"
        guard let pin = explicit ?? PinRules.pin(for: origin, in: current()) else { return nil }
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              PinRules.certMatches(SecCertificateCopyData(leaf) as Data, pin: pin) else { return (.cancelAuthenticationChallenge, nil) }
        return (.useCredential, URLCredential(trust: trust))
    }
}

/// One pinned request (ShellBridge.request): its own ephemeral session, trusting only `pin`, never following a
/// redirect, holding at most PinRules.bodyMaxBytes of answer.
final class PinnedRequest: NSObject, URLSessionDataDelegate {
    enum Outcome {
        case answer(Int, String?, String)
        case tooLarge
        case unreachable
    }

    private let pin: String
    private let totalSeconds: Double
    private var received = Data()
    private var response: HTTPURLResponse?
    private var tooLarge = false
    private var done: ((Outcome) -> Void)?

    init(pin: String, totalSeconds: Double) {
        self.pin = pin
        self.totalSeconds = totalSeconds
    }

    func send(_ request: URLRequest, done: @escaping (Outcome) -> Void) {
        self.done = done
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.timeoutIntervalForRequest = request.timeoutInterval
        config.timeoutIntervalForResource = totalSeconds
        // The session holds its delegate (this object) until it is invalidated below, when the task ends.
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        session.dataTask(with: request).resume()
        session.finishTasksAndInvalidate()
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let answer = PinTrust.answer(challenge, pin: pin) ?? (.cancelAuthenticationChallenge, nil)
        completionHandler(answer.0, answer.1)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil) // the 3xx itself is the answer, as with CapacitorHttp's disableRedirects
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        self.response = response as? HTTPURLResponse
        if response.expectedContentLength > Int64(PinRules.bodyMaxBytes) {
            tooLarge = true
            completionHandler(.cancel)
        } else {
            completionHandler(.allow)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        received.append(data)
        if received.count > PinRules.bodyMaxBytes {
            tooLarge = true
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let outcome: Outcome
        if tooLarge {
            outcome = .tooLarge
        } else if error != nil || response == nil {
            outcome = .unreachable
        } else {
            let contentType = response?.value(forHTTPHeaderField: "Content-Type")
            outcome = .answer(response!.statusCode, contentType, String(decoding: received, as: UTF8.self))
        }
        received = Data()
        done?(outcome)
        done = nil
    }
}
