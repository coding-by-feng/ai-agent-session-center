// CallAudioPlugin.swift — background calls (Dec 15 2026). A voice call runs in the shell's WKWebView (WebRTC), and
// iOS stops an app's audio when it leaves the screen unless the app has the `audio` background mode (Info.plist) and
// an active play-and-record audio session. While a call is live this keeps that session, so the mic and AASC's voice
// go on in another app or with the phone locked; iOS shows its own microphone indicator meanwhile.
//   start()                 → { started }  the session is active (play-and-record; an existing play-and-record setup,
//                                          WebKit's own, is left as it is)
//   stop()                  let it go and let other apps' audio resume
//   event `interruption`    { began }      a phone call, an alarm or Siri took the audio (true), or gave it back (false)
// The shell pauses the call on `began` and leaves Resume to the person (callWiring.ts). Only the shell page may call
// this (ShellOnly.swift); the Mac's page over a floating call has no bridge.
import AVFoundation
import Capacitor
import Foundation

@objc(CallAudioPlugin)
public class CallAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallAudioPlugin"
    public let jsName = "CallAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private var active = false
    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            guard let self, self.active,
                  let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            self.notifyListeners("interruption", data: ["began": type == .began])
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    @objc func start(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            let session = AVAudioSession.sharedInstance()
            do {
                if session.category != .playAndRecord {
                    try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
                }
                try session.setActive(true)
                self.active = true
                call.resolve(["started": true])
            } catch {
                call.resolve(["started": false])
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            if self.active {
                self.active = false
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
            call.resolve()
        }
    }
}
