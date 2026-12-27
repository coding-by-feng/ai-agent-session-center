// CallAudioRules.swift — the pure half of CallAudioEngine.swift (Dec 27 2026): what a frame on the call's socket is,
// the microphone's samples as the Mac takes them, and when a microphone counts as silent. Foundation only, so
// RulesTests checks it without Xcode. The frames are server/voice/callAudioRelay.ts's.
import Foundation

enum CallAudioFrame: Equatable {
    /// AASC's voice: 24 kHz 16-bit little-endian mono PCM.
    case voice(Data)
    /// The person spoke over the voice: drop what is queued.
    case interrupted
    /// Not about sound (the transcript, the end): the page's.
    case page
    /// A keepalive, or sound that can't be read.
    case nothing
}

enum CallAudioRules {
    static let inputRate = 16_000.0
    static let outputRate = 24_000.0

    static func frame(_ text: String) -> CallAudioFrame {
        guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let kind = object["t"] as? String else { return .page }
        switch kind {
        case "a":
            guard let base64 = object["d"] as? String, let pcm = Data(base64Encoded: base64), pcm.count >= 2 else { return .nothing }
            return .voice(pcm)
        case "int": return .interrupted
        case "k": return .nothing
        default: return .page
        }
    }

    /// A microphone chunk as the Mac takes it. Base64 needs no escaping in JSON.
    static func microphoneFrame(_ pcm: Data) -> String {
        "{\"t\":\"a\",\"d\":\"\(pcm.base64EncodedString())\"}"
    }

    /// Samples (-1...1) as 16-bit little-endian PCM; anything outside is clipped, and not-a-number is silence.
    static func pcm16(_ samples: [Float]) -> Data {
        var out = Data(capacity: samples.count * 2)
        for sample in samples {
            let value = sample.isNaN ? 0 : max(-1, min(1, sample))
            let bits = UInt16(bitPattern: Int16((value * 32_767).rounded()))
            out.append(UInt8(bits & 0xff))
            out.append(UInt8(bits >> 8))
        }
        return out
    }

    /// 16-bit little-endian PCM as samples; an odd last byte is dropped.
    static func samples(_ pcm: Data) -> [Float] {
        let bytes = [UInt8](pcm)
        return (0..<(bytes.count / 2)).map { i in
            Float(Int16(bitPattern: UInt16(bytes[i * 2]) | UInt16(bytes[i * 2 + 1]) << 8)) / 32_768
        }
    }
}

/// The microphone's rate to the Mac's: each output sample is the average of the span it covers, and what a chunk leaves
/// over goes into the next one. A slower microphone (some Bluetooth headsets) has its samples repeated.
struct CallResampler {
    private let ratio: Double
    private var carry: [Float] = []

    init(from rate: Double, to target: Double = CallAudioRules.inputRate) {
        ratio = rate / target
    }

    mutating func add(_ chunk: [Float]) -> [Float] {
        let input = carry + chunk
        let count = Int(Double(input.count) / ratio)
        var out: [Float] = []
        out.reserveCapacity(count)
        for i in 0..<count {
            let from = min(Int(Double(i) * ratio), input.count - 1)
            let to = min(max(Int(Double(i + 1) * ratio), from + 1), input.count)
            out.append(input[from..<to].reduce(0, +) / Float(to - from))
        }
        carry = Array(input[min(Int(Double(count) * ratio), input.count)...])
        return out
    }
}

/// Whether the microphone gives anything. Times are seconds on one clock.
struct MicrophoneWatch {
    enum State: Equatable {
        case fine
        /// Just started: nothing yet, and not long enough to say.
        case waiting
        /// No samples at all: the audio engine stopped.
        case stopped
        /// Samples, but every one is exactly zero since it started.
        case blank
    }

    static let stoppedAfter = 4.0
    static let blankAfter = 10.0

    private var startedAt: Double
    private var lastChunk: Double
    private var arrived = false
    private var heard = false

    init(now: Double) {
        startedAt = now
        lastChunk = now
    }

    mutating func chunk(_ samples: [Float], now: Double) {
        lastChunk = now
        arrived = true
        if !heard { heard = samples.contains { $0 != 0 } }
    }

    /// Muted or paused: nothing is expected, so the waiting starts over.
    mutating func idle(now: Double) {
        startedAt = now
        lastChunk = now
    }

    func state(now: Double) -> State {
        if now - lastChunk > Self.stoppedAfter { return .stopped }
        if !heard && now - startedAt > Self.blankAfter { return .blank }
        return arrived ? .fine : .waiting
    }
}
