// CallSocketPlugin.swift — the voice call's text WebSocket to the Mac (Dec 20 2026, Gemini Live relayed by the Mac).
// The shell's page is a secure origin (capacitor://localhost), so WKWebView refuses a plain ws:// socket to a Mac on
// the home network as mixed content; a native socket has no such rule. Twin of android/.../CallSocketPlugin.kt.
//   open({ url, pin? })    → { id }   ws:// or wss:// only; with `pin`, wss:// to a paired-Mac origin trusting ONLY
//                                     the certificate that hashes to it (the same check as ShellBridge.request's
//                                     PinTrust.answer: PinRules.certMatches on the leaf); without, the system's trust
//   open({ …, audio: true })         the same, its sound handled by CallAudioEngine.swift (Dec 27 2026): audio frames
//                                     never reach the page, and the microphone goes out on it once setAudio says so
//   setAudio({ id, mic, voice })     which way sound may go on such a socket
//   send({ id, text })               one text frame; an unknown id is ignored
//   close({ id })                    close it (code 1000); an unknown id is ignored
//   events  open { id } · message { id, text } · close { id, code }   exactly one `close` per socket (1006: failed)
// Text frames only (the call's audio is base64 in JSON); a binary frame is dropped. Only the shell page may call this
// (ShellOnly.swift). Never logs a URL, a frame or a token.
import Capacitor
import Foundation

@objc(CallSocketPlugin)
public class CallSocketPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallSocketPlugin"
    public let jsName = "CallSocket"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAudio", returnType: CAPPluginReturnPromise),
    ]

    /// The open sockets by id. Main thread only.
    private var sockets: [String: CallSocketConnection] = [:]

    deinit {
        for socket in sockets.values { socket.close() }
    }

    @objc func open(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let pin = call.getString("pin")
            guard let url = CallSocketRules.url(call.getString("url"), pin: pin) else {
                call.reject("Bad request", "BAD_REQUEST")
                return
            }
            let id = UUID().uuidString
            let audio = call.getBool("audio") ?? false
            let socket = CallSocketConnection(url: url, pin: pin) { [weak self] event in
                if audio {
                    if case .message(let text) = event, CallAudioEngine.shared.take(id, text) { return }
                    if case .close = event { CallAudioEngine.shared.remove(id) }
                }
                DispatchQueue.main.async { self?.deliver(id, event) }
            }
            self.sockets[id] = socket
            if audio {
                CallAudioEngine.shared.add(id, send: { [weak socket] in socket?.send($0) }, close: { [weak socket] in socket?.close() })
            }
            call.resolve(["id": id])
            socket.start()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            if let id = call.getString("id"), let text = call.getString("text") { self.sockets[id]?.send(text) }
            call.resolve()
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            if let id = call.getString("id") {
                CallAudioEngine.shared.remove(id)
                self.sockets[id]?.close()
            }
            call.resolve()
        }
    }

    @objc func setAudio(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            if let id = call.getString("id") {
                CallAudioEngine.shared.set(id, mic: call.getBool("mic") ?? false, voice: call.getBool("voice") ?? false)
            }
            call.resolve()
        }
    }

    /// Main thread.
    private func deliver(_ id: String, _ event: CallSocketConnection.Event) {
        switch event {
        case .open:
            notifyListeners("open", data: ["id": id])
        case .message(let text):
            notifyListeners("message", data: ["id": id, "text": text])
        case .close(let code):
            guard sockets.removeValue(forKey: id) != nil else { return }
            notifyListeners("close", data: ["id": id, "code": code])
        }
    }
}

enum CallSocketRules {
    /// The socket's URL, or nil: ws:// or wss://, a host, no user info. With a pin: wss://, a well-formed pin, an
    /// explicit port and a paired-Mac origin, the same shape as PinRules.requestUrl (ShellRules.swift).
    static func url(_ raw: String?, pin: String?) -> URL? {
        guard let raw, let parts = URLComponents(string: raw), let scheme = parts.scheme?.lowercased(),
              scheme == "ws" || scheme == "wss", parts.user == nil, parts.password == nil,
              let host = parts.host, !host.isEmpty else { return nil }
        if let pin {
            guard scheme == "wss", ShellRules.isFingerprint(pin), let port = parts.port,
                  ShellRules.macOrigin("https://\(host):\(port)") != nil else { return nil }
        }
        return parts.url
    }
}

/// One socket: its own ephemeral session (no cookies, no cache), every callback on one serial queue.
final class CallSocketConnection: NSObject, URLSessionWebSocketDelegate {
    enum Event {
        case open
        case message(String)
        case close(Int)
    }

    private static let connectSeconds: TimeInterval = 15
    private static let maxMessageBytes = 4 * 1024 * 1024
    private static let abnormal = 1006

    private let url: URL
    private let pin: String?
    private let emit: (Event) -> Void
    private let queue: OperationQueue
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var opened = false
    private var finished = false

    init(url: URL, pin: String?, emit: @escaping (Event) -> Void) {
        self.url = url
        self.pin = pin
        self.emit = emit
        queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        super.init()
    }

    func start() {
        queue.addOperation { [self] in
            guard !finished else { return }
            let config = URLSessionConfiguration.ephemeral
            config.httpShouldSetCookies = false
            config.httpCookieAcceptPolicy = .never
            config.urlCache = nil
            // The session holds this object as its delegate until finish() invalidates it.
            let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
            let task = session.webSocketTask(with: url)
            task.maximumMessageSize = Self.maxMessageBytes
            self.session = session
            self.task = task
            task.resume()
            // No answer to the handshake in time: a failed open.
            DispatchQueue.global().asyncAfter(deadline: .now() + Self.connectSeconds) { [weak self] in
                self?.queue.addOperation { if let self, !self.opened { self.finish(Self.abnormal) } }
            }
        }
    }

    func send(_ text: String) {
        queue.addOperation { [self] in
            guard opened, !finished, let task else { return }
            // A failed send also fails the receive loop, which closes the socket.
            task.send(.string(text)) { _ in }
        }
    }

    func close() {
        queue.addOperation { [self] in
            guard !finished else { return }
            task?.cancel(with: .normalClosure, reason: nil)
            finish(1000)
        }
    }

    /// On the queue.
    private func receive() {
        task?.receive { [weak self] result in
            guard let self else { return }
            self.queue.addOperation {
                guard !self.finished else { return }
                switch result {
                case .success(.string(let text)):
                    self.emit(.message(text))
                    self.receive()
                case .success:
                    self.receive() // binary: not part of the call's protocol
                case .failure:
                    self.finish(self.closeCode() ?? Self.abnormal)
                }
            }
        }
    }

    private func closeCode() -> Int? {
        guard let task, task.closeCode != .invalid else { return nil }
        return task.closeCode.rawValue
    }

    /// On the queue. Exactly once.
    private func finish(_ code: Int) {
        guard !finished else { return }
        finished = true
        session?.invalidateAndCancel()
        session = nil
        emit(.close(code))
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard !finished, !opened else { return }
        opened = true
        emit(.open)
        receive()
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        finish(closeCode == .invalid ? Self.abnormal : closeCode.rawValue)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        finish(self.closeCode() ?? Self.abnormal)
    }

    /// A pinned socket trusts only the certificate that hashes to its pin (PinTrust.answer's check, ShellBridgePlugin
    /// .swift); every other challenge on it is cancelled, as PinnedRequest does. Unpinned: the system's own handling.
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let pin else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              PinRules.certMatches(SecCertificateCopyData(leaf) as Data, pin: pin) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}
