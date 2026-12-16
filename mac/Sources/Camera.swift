import AVFoundation
import AppKit

/// One webcam photo: the camera runs ~2.5 s first so exposure settles, then the photo is shrunk to 720 px;
/// dark rooms get auto-levels (as on Windows) so a face is still recognisable.
final class Camera: NSObject, AVCapturePhotoCaptureDelegate {
    static var busy: Camera?
    let session = AVCaptureSession()
    let output = AVCapturePhotoOutput()
    var done: ((Data?) -> Void)?

    static func capture(_ done: @escaping (Data?) -> Void) {
        guard busy == nil, AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
              let dev = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: dev) else { done(nil); return }
        let c = Camera(); busy = c
        c.done = { d in DispatchQueue.main.async { busy = nil; done(d) } }
        c.session.beginConfiguration()
        c.session.sessionPreset = .high
        if c.session.canAddInput(input) { c.session.addInput(input) }
        if c.session.canAddOutput(c.output) { c.session.addOutput(c.output) }
        c.session.commitConfiguration()
        DispatchQueue.global().async {
            c.session.startRunning()
            Thread.sleep(forTimeInterval: 2.5)
            c.output.capturePhoto(with: AVCapturePhotoSettings(), delegate: c)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { if busy === c { c.session.stopRunning(); c.done?(nil); c.done = nil } }
    }

    func photoOutput(_ o: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        session.stopRunning()
        let jpeg = photo.fileDataRepresentation().flatMap { Camera.shrink($0) }
        done?(jpeg); done = nil
    }

    /// Max 720 px, ~70% JPEG; auto-levels when dark (average brightness < 70 of 255).
    static func shrink(_ data: Data) -> Data? {
        guard let src = NSImage(data: data)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let scale = min(1.0, 720.0 / Double(max(src.width, src.height)))
        let w = Int(Double(src.width) * scale), h = Int(Double(src.height) * scale)
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue), let buf = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))
        levels(buf, count: w * h)
        guard let out = ctx.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: out).representation(using: .jpeg, properties: [.compressionFactor: 0.7])
    }

    static func levels(_ p: UnsafeMutablePointer<UInt8>, count: Int) {
        var hist = [Int](repeating: 0, count: 256); var sum = 0.0
        for i in 0..<count {
            let r: Double = Double(p[i * 4]), g: Double = Double(p[i * 4 + 1]), b: Double = Double(p[i * 4 + 2])
            let lum: Double = 0.299 * r + 0.587 * g + 0.114 * b
            let l = min(Int(lum), 255)
            hist[l] += 1; sum += Double(l)
        }
        let mean = sum / Double(max(count, 1))
        if mean >= 70 { return }
        var lo = 0, hi = 255, acc = 0
        for v in 0..<256 { acc += hist[v]; if Double(acc) >= Double(count) * 0.01 { lo = v; break } }
        acc = 0
        for v in stride(from: 255, through: 0, by: -1) { acc += hist[v]; if Double(acc) >= Double(count) * 0.005 { hi = v; break } }
        hi = max(hi, lo + 40)
        let m = max(0.02, (mean - Double(lo)) / Double(hi - lo))
        let gamma = max(0.6, min(1.0, log(0.38) / log(m)))
        var lut = [UInt8](repeating: 0, count: 256)
        let span: Double = Double(hi - lo)
        for v in 0..<256 {
            let x: Double = max(0, Double(v - lo)) / span
            let y: Double = 255 * pow(x, gamma)
            lut[v] = UInt8(max(0, min(255, y)))
        }
        for i in 0..<count {
            p[i * 4] = lut[Int(p[i * 4])]
            p[i * 4 + 1] = lut[Int(p[i * 4 + 1])]
            p[i * 4 + 2] = lut[Int(p[i * 4 + 2])]
        }
    }
}
