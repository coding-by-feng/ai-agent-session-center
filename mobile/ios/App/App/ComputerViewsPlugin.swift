// ComputerViewsPlugin.swift — one kept-loaded page per paired computer (Dec 16 2026). Switching computers used to
// reload everything: back to the app's page, find the computer, sign in, load its whole page. Now each computer's page
// lives in its own WKWebView over the shell's, kept loaded when hidden, so a chip on the page's devices switcher brings
// another computer to the front at once.
//   open({ id, url })     load `url` in computer `id`'s view (made when needed) and bring it to the front
//   preload({ id, url })  load it hidden; a view already on that origin is left as it is
//   show({ id })          bring a loaded view to the front → { shown }
//   hideAll()             the shell's own page shows (a lock, a sign-in, a call, a share)
//   drop({ id })          forget a view (the computer was unpaired)
//   event `shell` { url } a view's page went to the app's own page (a reauth, Call AASC, a chip for a computer not
//                         loaded): every view is hidden and the shell takes the URL as if it had navigated there
// A chip (`?tap=1&open=<id>`) for a loaded view is answered here, without the shell. Each view stays on the origin it
// was opened on (other links open in Safari), shares the shell's cookies (each computer's session cookie is set by
// the shell first) and user agent, and so sees only its own computer. Download goes to every view; the Live Activity
// and the hold-to-talk mic only to the view in front, so a hidden computer can't drive them. At most MAX_VIEWS views:
// the one used longest ago is dropped. With the biometric lock on, a return past the relock time hides the views and
// starts the shell's page with LockRules' URL, as for a Mac's page in the main WebView. Shell page only (ShellOnly.swift).
import Capacitor
import UIKit
import WebKit

@objc(ComputerViewsPlugin)
public class ComputerViewsPlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate, WKUIDelegate {
    public let identifier = "ComputerViewsPlugin"
    public let jsName = "ComputerViews"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "preload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hideAll", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "drop", returnType: CAPPluginReturnPromise),
    ]

    /// Views kept at once (each costs the phone about 100–150 MB; iOS may drop hidden ones under pressure anyway).
    static let maxViews = 4
    private static let idPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9-]{8,64}$")

    private struct Entry {
        let view: WKWebView
        let origin: String
    }

    private var entries: [String: Entry] = [:]
    /// Least recently shown first.
    private var order: [String] = []
    private var front: String?
    private var pausedAt: Int64 = 0
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.pausedAt = Int64(Date().timeIntervalSince1970 * 1000)
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.checkLock()
        })
    }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    // MARK: - Plugin methods

    @objc func open(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            guard let (id, url, origin) = self.target(call) else { return }
            guard let view = self.view(for: id, origin: origin, url: url, reloadIfLoaded: true) else {
                call.reject("The phone couldn't do that.", "FAILED")
                return
            }
            self.bringToFront(id, view)
            call.resolve()
        }
    }

    @objc func preload(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            guard let (id, url, origin) = self.target(call) else { return }
            guard self.view(for: id, origin: origin, url: url, reloadIfLoaded: false) != nil else {
                call.reject("The phone couldn't do that.", "FAILED")
                return
            }
            call.resolve()
        }
    }

    @objc func show(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            guard let id = call.getString("id"), let entry = self.entries[id] else {
                call.resolve(["shown": false])
                return
            }
            self.bringToFront(id, entry.view)
            call.resolve(["shown": true])
        }
    }

    @objc func hideAll(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            self.hideEvery()
            call.resolve()
        }
    }

    @objc func drop(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            if let id = call.getString("id") { self.dropView(id) }
            call.resolve()
        }
    }

    // MARK: - Views

    /// The call's id, page URL and origin, or nil after rejecting it.
    private func target(_ call: CAPPluginCall) -> (String, URL, String)? {
        guard let id = call.getString("id"),
              Self.idPattern.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) != nil,
              let raw = call.getString("url"), let url = URL(string: raw), url.user == nil, url.password == nil,
              url.scheme == "http" || url.scheme == "https",
              let origin = ShellRules.originOf(raw), ShellRules.macOrigin(origin) != nil else {
            call.reject("Bad page", "BAD_URL")
            return nil
        }
        return (id, url, origin)
    }

    /// `id`'s view on `origin`, made and loaded when there is none (or it is on another origin). A loaded one loads
    /// `url` again only when asked (an opening with a path: a notification, a reauth's way back).
    private func view(for id: String, origin: String, url: URL, reloadIfLoaded: Bool) -> WKWebView? {
        guard let main = bridge?.webView else { return nil }
        if let entry = entries[id], entry.origin == origin {
            if reloadIfLoaded { entry.view.load(URLRequest(url: url)) }
            return entry.view
        }
        dropView(id)
        let view = makeView(over: main)
        entries[id] = Entry(view: view, origin: origin)
        order.append(id)
        view.load(URLRequest(url: url))
        evict(keeping: id)
        return view
    }

    private func makeView(over main: WKWebView) -> WKWebView {
        let config = WKWebViewConfiguration()
        // The shell's cookie store (each computer's session cookie) and user agent: the Mac's UI sees the phone app.
        config.websiteDataStore = main.configuration.websiteDataStore
        config.applicationNameForUserAgent = main.configuration.applicationNameForUserAgent
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let view = WKWebView(frame: main.bounds, configuration: config)
        view.customUserAgent = main.customUserAgent
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.scrollView.contentInsetAdjustmentBehavior = main.scrollView.contentInsetAdjustmentBehavior
        view.isOpaque = main.isOpaque
        view.backgroundColor = main.backgroundColor
        view.scrollView.backgroundColor = main.scrollView.backgroundColor
        view.allowsBackForwardNavigationGestures = true
        if #available(iOS 16.4, *) { view.isInspectable = main.isInspectable }
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isHidden = true
        if let host = bridge?.viewController {
            view.configuration.userContentController.add(FileSaveBridge(host: host, webView: view), name: FileSaveBridge.handlerName)
        }
        // On the shell WebView itself (CAPBridgeViewController's view), above its content.
        main.addSubview(view)
        return view
    }

    private func bringToFront(_ id: String, _ view: WKWebView) {
        for (other, entry) in entries where other != id {
            entry.view.isHidden = true
            detachFrontHandlers(entry.view)
        }
        view.isHidden = false
        bridge?.webView?.bringSubviewToFront(view)
        if front != id { attachFrontHandlers(view) }
        front = id
        order.removeAll { $0 == id }
        order.append(id)
    }

    /// The Live Activity and the hold-to-talk mic answer only the page in front.
    private func attachFrontHandlers(_ view: WKWebView) {
        let ucc = view.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: LiveActivityBridge.handlerName)
        ucc.removeScriptMessageHandler(forName: DictationBridge.handlerName)
        ucc.add(LiveActivityBridge(), name: LiveActivityBridge.handlerName)
        ucc.add(DictationBridge(webView: view), name: DictationBridge.handlerName)
    }

    private func detachFrontHandlers(_ view: WKWebView) {
        let ucc = view.configuration.userContentController
        ucc.removeScriptMessageHandler(forName: LiveActivityBridge.handlerName)
        ucc.removeScriptMessageHandler(forName: DictationBridge.handlerName)
    }

    private func hideEvery() {
        for entry in entries.values {
            entry.view.isHidden = true
            detachFrontHandlers(entry.view)
        }
        front = nil
    }

    private func dropView(_ id: String) {
        guard let entry = entries.removeValue(forKey: id) else { return }
        entry.view.stopLoading()
        entry.view.navigationDelegate = nil
        entry.view.uiDelegate = nil
        entry.view.configuration.userContentController.removeAllScriptMessageHandlers()
        entry.view.removeFromSuperview()
        order.removeAll { $0 == id }
        if front == id { front = nil }
    }

    /// Past MAX_VIEWS, the view shown longest ago goes (never the one in front or the one just made).
    private func evict(keeping id: String) {
        while entries.count > Self.maxViews, let oldest = order.first(where: { $0 != id && $0 != front }) {
            dropView(oldest)
        }
    }

    private func id(of view: WKWebView) -> String? {
        entries.first { $0.value.view === view }?.key
    }

    /// Back to the shell's page: every view hidden, and the shell takes `url` as if it had navigated there.
    private func toShell(_ url: URL) {
        hideEvery()
        notifyListeners("shell", data: ["url": url.absoluteString])
    }

    /// With the lock on and the relock time passed, the shell (and its lock) shows again before any computer's page.
    private func checkLock() {
        guard let id = front, let view = entries[id]?.view, !view.isHidden, let main = bridge?.webView,
              let shell = bridge?.config.localURL.absoluteString else { return }
        let settings = UserDefaults.standard.string(forKey: LockRules.settingsDefaultsKey)
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        if let target = LockRules.resumeUrl(settings, shell: shell, current: view.url?.absoluteString, pausedAt: pausedAt, now: now),
           let url = URL(string: target) {
            hideEvery()
            main.load(URLRequest(url: url))
        }
    }

    private func isShell(_ url: URL) -> Bool {
        ShellRules.isShellPage(url.absoluteString, bridge?.config.localURL.absoluteString)
    }

    /// Where a link that isn't on the view's own origin goes: a chip for a loaded computer → that view; the app's page
    /// → the shell; the web → Safari.
    private func leave(to url: URL) {
        if isShell(url) {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let tap = items.first { $0.name == "tap" }?.value
            if tap == "1", let open = items.first(where: { $0.name == "open" })?.value, let entry = entries[open] {
                bringToFront(open, entry.view)
                return
            }
            toShell(url)
        } else if url.scheme == "https" || url.scheme == "http" {
            UIApplication.shared.open(url)
        }
    }

    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        // Frames inside the page (previews, about:blank) don't move the page.
        if navigationAction.targetFrame?.isMainFrame == false {
            decisionHandler(.allow)
            return
        }
        if let id = id(of: webView), ShellRules.originOf(url.absoluteString) == entries[id]?.origin {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        leave(to: url)
    }

    /// target=_blank and window.open: the same origin opens in the view, anything else as a link.
    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if let id = id(of: webView), ShellRules.originOf(url.absoluteString) == entries[id]?.origin {
                webView.load(navigationAction.request)
            } else {
                leave(to: url)
            }
        }
        return nil
    }

    /// A pinned home network (https://<lan>) is trusted by its pin, as in the main WebView.
    public func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let answer = PinTrust.answer(challenge) ?? (.performDefaultHandling, nil)
        completionHandler(answer.0, answer.1)
    }

    /// iOS dropped the view's process (memory): load it again rather than show a blank page.
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}
