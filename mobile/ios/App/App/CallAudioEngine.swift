// CallAudioEngine.swift — a voice call's microphone and speaker in the app itself (Dec 27 2026). The call page used to
// record and play through the WebView, and iOS mutes a WebView's microphone once the app leaves the screen, whatever
// UIBackgroundModes says (WebKit bug 233419). This engine has no such rule, so the call goes on in another app and
// with the phone locked. One microphone and one speaker for all calls; each call is a route:
//
//   microphone ─▶ echo cancellation ─▶ 16 kHz PCM ─▶ the routes with `mic` on ─▶ CallSocketConnection ─▶ the Mac
//   the Mac ─▶ CallSocketConnection ─▶ take() ─▶ the speaker, for a route with `voice` on
//
// The page only steers (CallAudioPlugin, CallSocketPlugin.setAudio) and may be asleep while the call goes on, so what
// must not depend on it is here: an interruption silences every route, and with no call left in the background the
// microphone goes. `mixWithOthers`: a video in another app must not end the call.
// Never logs audio, a frame or an address.
import AVFoundation
import UIKit

final class CallAudioEngine {
    static let shared = CallAudioEngine()

    enum Start {
        case on, denied, failed
    }

    private struct Route {
        let send: (String) -> Void
        let close: () -> Void
        var mic = false
        var voice = false
    }

    /// With no call left while the app is in the background: long enough for the page to answer, or a call to connect.
    private static let endedGrace: TimeInterval = 3
    private static let startingGrace: TimeInterval = 30
    private static let maxRevivals = 5

    /// `false`: the microphone gives nothing though a call should hear it; `true`: it does again. Main thread.
    var onMicrophone: ((Bool) -> Void)?
    /// The system took the audio (true) or gave it back (false). Main thread.
    var onInterruption: ((Bool) -> Void)?

    /// Everything below is only touched on this queue.
    private let queue = DispatchQueue(label: "work.aasc.mobile.call-audio", qos: .userInitiated)
    private var routes: [String: Route] = [:]
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var resampler = CallResampler(from: 48_000)
    private var microphoneRate = 0.0
    private var wanted = false
    private var interrupted = false
    private var background = false
    private var watch = MicrophoneWatch(now: 0)
    private var watchTimer: DispatchSourceTimer?
    private var restarted = false
    /// Tries to bring back an engine that stopped, since it last ran.
    private var revivals = 0
    private var silentTold = false
    /// Bumped by each start: a chunk of an engine that was replaced is dropped.
    private var generation = 0
    private let voiceFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: CallAudioRules.outputRate, channels: 1, interleaved: false)

    private init() {
        let center = NotificationCenter.default
        let on = { [weak self] (name: Notification.Name, handle: @escaping (CallAudioEngine, Notification) -> Void) in
            center.addObserver(forName: name, object: nil, queue: nil) { note in
                guard let self else { return }
                self.queue.async { handle(self, note) }
            }
        }
        _ = on(AVAudioSession.interruptionNotification) { $0.interruption($1) }
        _ = on(.AVAudioEngineConfigurationChange) { me, note in
            // Headphones in or out, another sample rate: the engine stopped itself.
            guard me.wanted, !me.interrupted, let engine = me.engine, note.object as? AVAudioEngine === engine, !engine.isRunning else { return }
            me.startEngine()
        }
        _ = on(AVAudioSession.mediaServicesWereResetNotification) { me, _ in
            if me.wanted, !me.interrupted { me.startEngine() }
        }
        _ = on(UIApplication.didEnterBackgroundNotification) { me, _ in
            me.background = true
            me.stopIfUnused(after: Self.startingGrace)
        }
        _ = on(UIApplication.willEnterForegroundNotification) { me, _ in me.background = false }
    }

    // MARK: - The page's side

    /// Asks for the microphone when needed and turns the sound on. `done` runs on the main thread.
    func open(_ done: @escaping (Start) -> Void) {
        AVAudioSession.sharedInstance().requestRecordPermission { [self] granted in
            queue.async { [self] in
                var result = Start.denied
                if granted {
                    wanted = true
                    interrupted = false
                    result = running || startEngine() ? .on : .failed
                    // Another call may still be up, waiting for its sound to come back.
                    if result == .failed, routes.isEmpty { stop() }
                }
                DispatchQueue.main.async { done(result) }
            }
        }
    }

    /// The person's "Try microphone again".
    func retry(_ done: @escaping (Bool) -> Void) {
        queue.async { [self] in
            interrupted = false
            silentTold = false
            restarted = false
            revivals = 0
            let ok = wanted && startEngine()
            DispatchQueue.main.async { done(ok) }
        }
    }

    /// The last call is over, or the page started afresh: every call left is closed and the microphone goes.
    func close() {
        queue.async { [self] in
            let left = routes.values
            routes = [:]
            for route in left { route.close() }
            stop()
        }
    }

    // MARK: - The sockets' side

    /// A call's socket. Silent both ways until `set`.
    func add(_ id: String, send: @escaping (String) -> Void, close: @escaping () -> Void) {
        queue.async { [self] in routes[id] = Route(send: send, close: close) }
    }

    func set(_ id: String, mic: Bool, voice: Bool) {
        queue.async { [self] in
            guard var route = routes[id] else { return }
            if route.voice && !voice { silencePlayer() }
            route.mic = mic
            route.voice = voice
            routes[id] = route
            guard mic || voice, wanted else { return }
            // Resumed after a phone call took the audio.
            interrupted = false
            if !running {
                revivals = 0
                startEngine()
            }
        }
    }

    func remove(_ id: String) {
        queue.async { [self] in
            guard let route = routes.removeValue(forKey: id) else { return }
            if route.voice { silencePlayer() }
            if background { stopIfUnused(after: Self.endedGrace) }
        }
    }

    /// A frame from the Mac. True when it was sound, which the page never sees.
    func take(_ id: String, _ text: String) -> Bool {
        switch CallAudioRules.frame(text) {
        case .page: return false
        case .nothing: return true
        case .interrupted:
            queue.async { [self] in if routes[id]?.voice == true { silencePlayer() } }
            return true
        case .voice(let pcm):
            queue.async { [self] in if routes[id]?.voice == true { play(pcm) } }
            return true
        }
    }

    // MARK: - On the queue

    private var running: Bool { engine?.isRunning == true }
    private var listening: Bool { routes.values.contains { $0.mic } }
    private var now: Double { ProcessInfo.processInfo.systemUptime }

    @discardableResult
    private func startEngine() -> Bool {
        dropEngine()
        startWatching()
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP, .mixWithOthers])
            try session.setActive(true)
            let engine = AVAudioEngine()
            let player = AVAudioPlayerNode()
            // Echo cancellation: without it the microphone hears AASC from the speaker and answers it.
            try engine.inputNode.setVoiceProcessingEnabled(true)
            let format = engine.inputNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { return false }
            generation += 1
            let mine = generation
            // AVAudioEngine throws Objective-C exceptions when the hardware changes under it (headphones, Bluetooth).
            var startError: Error?
            let calm = CallAudioCatch.run {
                engine.attach(player)
                engine.connect(player, to: engine.mainMixerNode, format: self.voiceFormat)
                // No format: whatever the hardware has at that moment; each buffer says its own rate.
                engine.inputNode.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: nil) { [weak self] buffer, _ in
                    guard let self, let channel = buffer.floatChannelData?[0] else { return }
                    let samples = Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
                    let rate = buffer.format.sampleRate
                    self.queue.async { if self.generation == mine { self.heard(samples, rate: rate) } }
                }
                engine.prepare()
                do { try engine.start() } catch { startError = error }
                if startError == nil { player.play() }
            }
            guard calm, startError == nil else {
                _ = CallAudioCatch.run { engine.stop() }
                return false
            }
            self.engine = engine
            self.player = player
            watch = MicrophoneWatch(now: now)
            return true
        } catch {
            return false
        }
    }

    private func dropEngine() {
        generation += 1
        guard let engine else { return }
        _ = CallAudioCatch.run { [player] in
            engine.inputNode.removeTap(onBus: 0)
            player?.stop()
            engine.stop()
        }
        microphoneRate = 0
        self.engine = nil
        player = nil
    }

    private func stop() {
        watchTimer?.cancel()
        watchTimer = nil
        dropEngine()
        silentTold = false
        restarted = false
        revivals = 0
        interrupted = false
        guard wanted else { return }
        wanted = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func heard(_ samples: [Float], rate: Double) {
        guard rate > 0 else { return }
        if rate != microphoneRate {
            microphoneRate = rate
            resampler = CallResampler(from: rate)
        }
        watch.chunk(samples, now: now)
        let pcm = CallAudioRules.pcm16(resampler.add(samples))
        guard !pcm.isEmpty, listening else { return }
        let frame = CallAudioRules.microphoneFrame(pcm)
        for route in routes.values where route.mic { route.send(frame) }
    }

    private func play(_ pcm: Data) {
        let samples = CallAudioRules.samples(pcm)
        guard running, let player, let voiceFormat,
              let buffer = AVAudioPCMBuffer(pcmFormat: voiceFormat, frameCapacity: AVAudioFrameCount(samples.count)),
              let channel = buffer.floatChannelData?[0] else { return }
        for (i, sample) in samples.enumerated() { channel[i] = sample }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        _ = CallAudioCatch.run { player.scheduleBuffer(buffer, completionHandler: nil) }
    }

    /// Drops what is queued; the next chunk plays at once.
    private func silencePlayer() {
        guard running, let player else { return }
        _ = CallAudioCatch.run {
            player.stop()
            player.play()
        }
    }

    private func interruption(_ note: Notification) {
        guard wanted, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        let began = type == .began
        if began {
            interrupted = true
            dropEngine()
            // Resume is the person's: nothing is heard or said again until the page sets a route.
            for id in routes.keys {
                routes[id]?.mic = false
                routes[id]?.voice = false
            }
        } else {
            interrupted = false
            // Running, silent: iOS suspends an app without audio, and the paused call's socket would die with it.
            startEngine()
        }
        DispatchQueue.main.async { self.onInterruption?(began) }
    }

    // MARK: - A microphone that gives nothing

    private func startWatching() {
        guard watchTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in self?.checkMicrophone() }
        timer.resume()
        watchTimer = timer
    }

    private func checkMicrophone() {
        // Muted and paused calls need the engine too: AASC's voice, and the app staying awake in the background.
        if wanted, !interrupted, !routes.isEmpty, !running {
            if revivals < Self.maxRevivals {
                revivals += 1
                startEngine()
            } else if listening {
                tell(silent: true)
            }
            return
        }
        guard wanted, !interrupted, listening else {
            watch.idle(now: now)
            return
        }
        switch watch.state(now: now) {
        case .fine:
            restarted = false
            revivals = 0
            tell(silent: false)
        case .waiting:
            break
        case .stopped where !restarted:
            // Once by itself, then it is the person's to try.
            restarted = true
            startEngine()
        case .stopped, .blank:
            tell(silent: true)
        }
    }

    private func tell(silent: Bool) {
        guard silent != silentTold else { return }
        silentTold = silent
        DispatchQueue.main.async { self.onMicrophone?(!silent) }
    }

    // MARK: - The background

    private func stopIfUnused(after seconds: TimeInterval) {
        guard wanted, routes.isEmpty else { return }
        queue.asyncAfter(deadline: .now() + seconds) { [self] in
            if background, wanted, routes.isEmpty { stop() }
        }
    }
}
