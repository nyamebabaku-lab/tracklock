import AVFoundation
import Foundation

/// Siren (960/770 Hz, generated) on a loop at full volume; the volume is pushed back to 100% if someone lowers it.
enum Alarm {
    static var player: AVAudioPlayer?
    static var lastMax = Date.distantPast

    static func start() {
        if player == nil {
            player = try? AVAudioPlayer(data: siren())
            player?.numberOfLoops = -1; player?.volume = 1
            player?.play()
        }
        if Date().timeIntervalSince(lastMax) > 2 { lastMax = Date(); maxVolume() }
    }
    static func stop() { player?.stop(); player = nil }

    static func maxVolume() {
        NSAppleScript(source: "set volume output volume 100 without output muted")?.executeAndReturnError(nil)
    }

    static func siren() -> Data {
        let rate = 22050, secs = 2, n = rate * secs
        var pcm = Data(capacity: n * 2)
        for i in 0..<n {
            let t = Double(i) / Double(rate)
            let f = (i / (rate / 2)) % 2 == 0 ? 960.0 : 770.0
            let s = Int16(sin(2 * .pi * f * t) * 30000)
            withUnsafeBytes(of: s.littleEndian) { pcm.append(contentsOf: $0) }
        }
        var h = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { h.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { h.append(contentsOf: $0) } }
        h.append("RIFF".data(using: .ascii)!); u32(UInt32(36 + pcm.count)); h.append("WAVEfmt ".data(using: .ascii)!)
        u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
        h.append("data".data(using: .ascii)!); u32(UInt32(pcm.count))
        return h + pcm
    }
}
