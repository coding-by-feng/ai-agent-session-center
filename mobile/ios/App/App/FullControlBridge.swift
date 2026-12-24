// FullControlBridge.swift — Full control, app half (Dec 24 2026). The Mac's page posts the Mac's one-time number to
// `window.webkit.messageHandlers.aascFullControl` (src/lib/phoneFullControl.ts). For a paired Mac's main frame, and
// only just after a finger went down on the screen (TouchWatch, DictationRules.touched), this asks for Face ID,
// Touch ID or the passcode, then answers with a proof made with this phone's key for that Mac (FullControlRules).
// The page passes the proof on; the Mac checks it and opens Full control for ten minutes. The key stays in the
// Keychain, and the page never sees it. The answer goes back only while the WebView still shows the page that asked.
import LocalAuthentication
import UIKit
import WebKit

@MainActor
final class FullControlBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "aascFullControl"

    private weak var webView: WKWebView?
    private let touches = TouchWatch()
    /// The request on the screen; a second one is refused while it is there.
    private var asking: String?

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        webView.addGestureRecognizer(touches)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let id = FullControlRules.postedId(message.body) else { return }
        let origin = message.frameInfo.securityOrigin
        let page = "\(origin.protocol)://\(origin.host):\(origin.port)"
        let saved = UserDefaults.standard.string(forKey: LiveActivityRules.macsDefaultsKey)
        guard let request = FullControlRules.request(message.body), asking == nil,
              DictationRules.touched(lastDown: touches.lastDown, now: ProcessInfo.processInfo.systemUptime) else {
            report(id, page, "failed", ["message": "Tap Unlock again."])
            return
        }
        // The key is looked up before asking, so nobody shows a face for an unlock that can't work.
        let kept = FullControlRules.macs(origin: page, savedMacs: saved).lazy.compactMap { mac in
            FullControlRules.token(DeviceVaultPlugin.read("mac.\(mac.id)"), device: request.device).map { (mac.name, $0) }
        }.first
        guard let (name, token) = kept else {
            report(id, page, "failed", ["message": "This phone's key for the Mac is missing. Pair the phone again."])
            return
        }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            report(id, page, "failed", ["message": "Set a passcode on this phone first."])
            return
        }
        asking = id
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Full control of \(name)") { ok, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.asking = nil
                if ok {
                    self.report(id, page, "proof", ["proof": FullControlRules.proof(token: token, nonce: request.nonce)])
                } else {
                    self.report(id, page, "cancelled")
                }
            }
        }
    }

    private func report(_ id: String, _ page: String, _ state: String, _ fields: [String: Any] = [:]) {
        guard let webView, ShellRules.originOf(webView.url?.absoluteString) == ShellRules.originOf(page),
              let script = FullControlRules.outcomeScript(id: id, state: state, fields: fields) else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }
}
