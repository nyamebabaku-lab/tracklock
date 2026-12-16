import Foundation
import CryptoKit
import IOKit

/// Where everything lives. TRACKLOCK_DATA (tests only) moves the data folder somewhere harmless.
enum Paths {
    static let testData = ProcessInfo.processInfo.environment["TRACKLOCK_DATA"] ?? ""
    static let data = testData.isEmpty ? "/Library/Application Support/TrackLock" : testData
    static let config = data + "/config.json"      // root only (device key, PIN hash)
    static let state = data + "/state.json"        // readable by the user helper
    static let inbox = data + "/inbox"             // helper → daemon (users may create files, not list them)
    static let queue = data + "/queue"             // offline queue, root only
    static let photos = queue + "/photos"
    static let log = data + "/tracklock.log"
    static let app = "/Applications/TrackLock.app"
    static let exe = app + "/Contents/MacOS/TrackLock"
    static let daemonPlist = "/Library/LaunchDaemons/app.tracklock.daemon.plist"
    static let agentPlist = "/Library/LaunchAgents/app.tracklock.agent.plist"

    static func prepare() {
        let fm = FileManager.default
        for (dir, mode) in [(data, 0o755), (inbox, 0o1733), (queue, 0o700), (photos, 0o700)] {
            try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
            if testData.isEmpty { chmod(dir, mode_t(mode)) }
        }
    }

    static func writeAtomic(_ path: String, _ text: String, mode: Int) {
        let tmp = path + ".tmp"
        try? text.write(toFile: tmp, atomically: false, encoding: .utf8)
        chmod(tmp, mode_t(mode))
        _ = rename(tmp, path)
    }
}

enum Log {
    static func write(_ s: String) {
        let line = "\(Date().stamp) \(s)\n"
        if let h = FileHandle(forWritingAtPath: Paths.log) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
        else { FileManager.default.createFile(atPath: Paths.log, contents: line.data(using: .utf8)); chmod(Paths.log, 0o600) }
        if let a = try? FileManager.default.attributesOfItem(atPath: Paths.log), let n = a[.size] as? Int, n > 400_000 {
            _ = try? FileManager.default.removeItem(atPath: Paths.log + ".1"); _ = rename(Paths.log, Paths.log + ".1")
        }
    }
}

extension Date {
    var stamp: String { let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd HH:mm:ss"; return f.string(from: self) }
    var iso: String { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f.string(from: self) }
    static func fromIso(_ s: String) -> Date? {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
    var ms: Int64 { Int64(timeIntervalSince1970 * 1000) }
}

typealias JObj = [String: Any]
enum J {
    static func str(_ o: Any) -> String { (try? JSONSerialization.data(withJSONObject: o, options: [])).flatMap { String(data: $0, encoding: .utf8) } ?? "{}" }
    static func obj(_ s: String) -> JObj { (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? JObj ?? [:] }
    static func read(_ path: String) -> JObj { (try? String(contentsOfFile: path, encoding: .utf8)).map(obj) ?? [:] }
}
extension Dictionary where Key == String, Value == Any {
    func s(_ k: String, _ d: String = "") -> String { (self[k] as? String) ?? (self[k].map { "\($0)" }.flatMap { $0 == "<null>" ? nil : $0 } ?? d) }
    func b(_ k: String) -> Bool { (self[k] as? Bool) ?? ((self[k] as? NSNumber)?.boolValue ?? false) }
    func d(_ k: String) -> Double? { (self[k] as? NSNumber)?.doubleValue ?? (self[k] as? String).flatMap(Double.init) }
    func l(_ k: String, _ d: Int64 = 0) -> Int64 { (self[k] as? NSNumber)?.int64Value ?? d }
}

enum Machine {
    /// Hardware UUID: survives reinstalls of TrackLock (not of macOS).
    static var uid: String {
        let service = IOServiceGetMatchingService(0, IOServiceMatching("IOPlatformExpertDevice"))
        defer { IOObjectRelease(service) }
        let v = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String
        return "mac-" + (v ?? "unknown").lowercased()
    }
    static var model: String {
        var size = 0; sysctlbyname("hw.model", nil, &size, nil, 0)
        var buf = [CChar](repeating: 0, count: max(size, 1)); sysctlbyname("hw.model", &buf, &size, nil, 0)
        return String(cString: buf)
    }
    static var name: String { Host.current().localizedName ?? "Mac" }
}

func sha256hex(_ s: String) -> String { sha256hex(Data(s.utf8)) }
func sha256hex(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

/// config.json (root only): device key, PIN hash and the last settings from the server.
final class Config {
    var key = "", deviceId = "", name = "", pinHash = "", lockMessage = "This Mac is lost. Please call the owner.", phone = ""
    var lost = false, interval = 300

    static func load() -> Config? {
        let d = J.read(Paths.config)
        guard !d.s("key").isEmpty else { return nil }
        let c = Config()
        c.key = d.s("key"); c.deviceId = d.s("device_id"); c.name = d.s("name"); c.pinHash = d.s("pin_hash")
        c.lockMessage = d.s("lock_message", c.lockMessage); c.phone = d.s("phone"); c.lost = d.b("lost"); c.interval = Int(d.l("interval_s", 300))
        return c
    }
    func save() {
        Paths.writeAtomic(Paths.config, J.str(["key": key, "device_id": deviceId, "name": name, "pin_hash": pinHash, "lock_message": lockMessage,
                                               "phone": phone, "lost": lost, "interval_s": interval] as JObj), mode: 0o600)
    }
    static func hash(_ pin: String) -> String { sha256hex("tracklock:\(Machine.uid):\(pin)") }
    func pinOk(_ pin: String) -> Bool { !pinHash.isEmpty && Config.hash(pin.trimmingCharacters(in: .whitespaces)) == pinHash }
}

/// Calls the public.tracklock_* functions (same as Android/Windows). Blocking: only call from background threads.
enum Api {
    struct ApiError: Error { let code: Int; let body: String; var unknownDevice: Bool { body.contains("unknown device") || body.contains("bad device key") } }

    static func rpc(_ fn: String, _ args: JObj, timeout: Double = 25) throws -> Any? {
        var req = URLRequest(url: URL(string: BuildInfo.url + "/rest/v1/rpc/" + fn)!, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(BuildInfo.anon, forHTTPHeaderField: "apikey")
        req.setValue("Bearer " + BuildInfo.anon, forHTTPHeaderField: "Authorization")
        req.setValue("public", forHTTPHeaderField: "Content-Profile") // functions live in the "public" schema
        req.setValue("TrackLockPro-Mac/" + BuildInfo.version, forHTTPHeaderField: "User-Agent")
        req.httpBody = try JSONSerialization.data(withJSONObject: args)
        let (data, code) = try fetch(req)
        if code >= 400 { throw ApiError(code: code, body: String(data: data, encoding: .utf8) ?? "") }
        return data.isEmpty ? nil : try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    }

    static func device(_ c: Config, _ fn: String, _ args: JObj) throws -> Any? { var a = args; a["p_key"] = c.key; return try rpc(fn, a) }

    static func get(_ url: String, timeout: Double = 30) throws -> Data {
        var req = URLRequest(url: URL(string: url)!, timeoutInterval: timeout)
        req.setValue("TrackLockPro-Mac/" + BuildInfo.version, forHTTPHeaderField: "User-Agent")
        let (data, code) = try fetch(req)
        if code >= 400 { throw ApiError(code: code, body: "HTTP \(code)") }
        return data
    }

    static func fetch(_ req: URLRequest) throws -> (Data, Int) {
        let sem = DispatchSemaphore(value: 0)
        var out: (Data, Int)? = nil; var err: Error? = nil
        URLSession.shared.dataTask(with: req) { d, r, e in
            if let e = e { err = e } else { out = (d ?? Data(), (r as? HTTPURLResponse)?.statusCode ?? 0) }
            sem.signal()
        }.resume()
        sem.wait()
        if let e = err { throw e }
        return out!
    }
}

/// Offline queue: one JSON line per location / alert; photos as files.
enum Queue {
    static let lock = NSLock()
    static var points: String { Paths.queue + "/points.jsonl" }
    static var events: String { Paths.queue + "/events.jsonl" }

    static func addPoint(at: Date, lat: Double, lng: Double, acc: Double?, source: String, battery: Int?) {
        var p: JObj = ["id": UUID().uuidString.lowercased(), "at": at.iso, "lat": lat, "lng": lng, "source": source]
        if let a = acc { p["acc"] = a }
        if let b = battery { p["battery"] = b }
        append(points, J.str(p), keep: 9000)
    }
    static func addEvent(_ kind: String, _ detail: JObj = [:]) {
        append(events, J.str(["id": UUID().uuidString.lowercased(), "at": Date().iso, "kind": kind, "detail": detail] as JObj), keep: 500)
    }
    static func lines(_ f: String) -> [String] { ((try? String(contentsOfFile: f, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init).filter { !$0.isEmpty } }
    static func append(_ f: String, _ line: String, keep: Int) {
        lock.lock(); defer { lock.unlock() }
        var l = lines(f); l.append(line)
        if l.count > keep * 12 / 10 { l = Array(l.suffix(keep)) }
        Paths.writeAtomic(f, l.joined(separator: "\n") + "\n", mode: 0o600)
    }
    static func take(_ events: Bool, max: Int) -> [JObj] {
        lock.lock(); defer { lock.unlock() }
        return lines(events ? self.events : points).prefix(max).map(J.obj)
    }
    static func drop(_ events: Bool, count: Int) {
        lock.lock(); defer { lock.unlock() }
        let f = events ? self.events : points
        Paths.writeAtomic(f, lines(f).dropFirst(count).joined(separator: "\n") + "\n", mode: 0o600)
    }
}
