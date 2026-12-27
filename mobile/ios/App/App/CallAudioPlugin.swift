// CallAudioPlugin.swift — the call page's side of CallAudioEngine.swift (Dec 27 2026; before, Dec 15 2026, it only
// kept an audio session for the WebView's own microphone, which iOS mutes in the background).
//   start()                 → { started, denied? }  the phone's microphone and speaker are on for calls
//   retry()                 → { started }           start a microphone that went silent again
//   stop()                  the last call is over: let them go, and close any call socket left
//   event `interruption`    { began }      a phone call, an alarm or Siri took the audio (true), or gave it back (false)
//   event `microphone`      { heard }      the microphone gives nothing though a call should hear it (false)
// The shell pauses the call on `began` and leaves Resume to the person (callWiring.ts). Only the shell page may call
// this (ShellOnly.swift); the Mac's page over a floating call has no bridge.
import Capacitor
import Foundation

@objc(CallAudioPlugin)
public class CallAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallAudioPlugin"
    public let jsName = "CallAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "retry", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private var page: NSKeyValueObservation?

    override public func load() {
        // The call page went away (a notification opened the Mac's page, iOS threw the page's process away): nothing is
        // left to end the call with, so its sound ends here.
        page = bridge?.webView?.observe(\.url) { [weak self] webView, _ in
            guard let shell = self?.bridge?.config.localURL.absoluteString,
                  !ShellRules.isShellPage(webView.url?.absoluteString, shell) else { return }
            CallAudioEngine.shared.close()
        }
        CallAudioEngine.shared.onInterruption = { [weak self] began in
            self?.notifyListeners("interruption", data: ["began": began])
        }
        CallAudioEngine.shared.onMicrophone = { [weak self] heard in
            self?.notifyListeners("microphone", data: ["heard": heard])
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            CallAudioEngine.shared.open { result in
                call.resolve(["started": result == .on, "denied": result == .denied])
            }
        }
    }

    @objc func retry(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            CallAudioEngine.shared.retry { call.resolve(["started": $0]) }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        fromShellOnly(call) {
            CallAudioEngine.shared.close()
            call.resolve()
        }
    }
}
