import Foundation
import IOKit.ps
import Network

/// "TrackLock --daemon": runs as root from launchd at start-up (before anyone logs in), restarted if it stops.
/// Reports, keeps the offline queue, runs commands, checks the PIN and watches for wrong login passwords.
/// The user helper (--agent) does what needs the screen: lock window, sound, webcam, precise location.
final class Daemon {
    let gate = NSLock()
    var cfg: Config!
    var locked = false, lockMsg = "", lockPhone = "", alarmUntil: Int64 = 0
    var locateReq = "", photoReq = "", photoReason = ""
    var locateDeadline: [String: Date] = [:]
    var lastFix = Date.distantPast, lastSync = Date.distantPast, lastSyncOk = Date.distantPast
    var nextUpdate = Date().addingTimeInterval(180)
    var syncing = false, kick = false
    var helperSeen = Date.distantPast, helperLocation = false, helperCamera = false, systemLocation = false
    var wrongPin = 0, wrongPinStart = Date.distantPast, wrongPw = 0, wrongPwStart = Date.distantPast
    let net = NWPathMonitor()
    var network = "unknown"

    static func run() {
        Paths.prepare()
        // one daemon per data folder
        let fd = open(Paths.data + "/.daemon.lock", O_CREAT | O_RDWR, 0o600)
        if flock(fd, LOCK_EX | LOCK_NB) != 0 { return }
        Daemon().loop()
    }

    func loop() {
        Log.write("daemon \(BuildInfo.version) started")
        guard let c = Config.load() else { Log.write("not set up"); return }
        cfg = c
        net.pathUpdateHandler = { [weak self] p in
            self?.network = p.status != .satisfied ? "none" : p.usesInterfaceType(.wifi) ? "wifi" : p.usesInterfaceType(.wiredEthernet) ? "ethernet" : p.usesInterfaceType(.cellular) ? "mobile" : "other"
        }
        net.start(queue: DispatchQueue(label: "net"))
        loadState()
        watchWrongPasswords()
        Updater.cleanOld()
        while true {
            autoreleasepool { tick() }
            Thread.sleep(forTimeInterval: 2)
        }
    }

    var helperAlive: Bool { Date().timeIntervalSince(helperSeen) < 150 }

    func tick() {
        readInbox()
        let now = Date()
        // Locate requests the helper didn't answer in time → our own fix (IP based) instead.
        for (id, dl) in locateDeadline where dl < now {
            locateDeadline[id] = nil
            DispatchQueue.global().async {
                if let f = Locator.byIp() {
                    self.addFix(lat: f.lat, lng: f.lng, acc: f.acc, at: Date(), source: "locate")
                    self.ack(id, "done", ["lat": f.lat, "lng": f.lng, "acc": f.acc, "source": "ip"])
                } else { self.ack(id, "failed", ["error": "No location available"]) }
                self.gate.lock(); if self.locateReq == id { self.locateReq = ""; self.writeState() }; self.gate.unlock()
            }
        }
        // No fix from the helper for a whole interval (nobody logged in, or location off) → fill the gap.
        if now.timeIntervalSince(lastFix) > Double(cfg.interval + 60) {
            lastFix = now
            DispatchQueue.global().async {
                let f = Locator.byIp()
                self.systemLocation = f != nil
                if let f = f { self.addFix(lat: f.lat, lng: f.lng, acc: f.acc, at: Date(), source: "ip") }
            }
        }
        if now >= nextUpdate {
            nextUpdate = now.addingTimeInterval(6 * 3600)
            DispatchQueue.global().async { Updater.check() }
        }
        let every = cfg.lost ? 20.0 : 60.0
        if (kick || now.timeIntervalSince(lastSync) >= every) && !syncing {
            kick = false; lastSync = now; syncing = true
            DispatchQueue.global().async { self.sync(); self.syncing = false }
        }
    }

    // ---------- inbox (files from the helper) ----------
    func readInbox() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: Paths.inbox) else { return }
        for name in names {
            let f = Paths.inbox + "/" + name
            let age = ((try? fm.attributesOfItem(atPath: f))?[.modificationDate] as? Date).map { Date().timeIntervalSince($0) } ?? 0
            if name.hasPrefix("fix-") && name.hasSuffix(".json") {
                let d = J.read(f); try? fm.removeItem(atPath: f)
                guard let lat = d.d("lat"), let lng = d.d("lng"), abs(lat) <= 90, abs(lng) <= 180 else { continue }
                let req = d.s("req")
                addFix(lat: lat, lng: lng, acc: d.d("acc"), at: Date.fromIso(d.s("at")) ?? Date(), source: req.isEmpty ? d.s("source", "wifi") : "locate")
                helperLocation = true
                if !req.isEmpty, locateDeadline.removeValue(forKey: req) != nil {
                    ack(req, "done", ["lat": lat, "lng": lng, "acc": d.d("acc") ?? NSNull(), "source": d.s("source", "wifi")])
                    gate.lock(); if locateReq == req { locateReq = ""; writeState() }; gate.unlock()
                }
            } else if name.hasPrefix("photo-") && name.hasSuffix(".jpg") {
                if age < 2 { continue } // still being written
                let meta = f.replacingOccurrences(of: ".jpg", with: ".json")
                let d = J.read(meta)
                if let bytes = fm.contents(atPath: f), bytes.count > 10, bytes.count < 400_000, bytes[0] == 0xFF, bytes[1] == 0xD8 {
                    savePhoto(bytes, reason: d.s("reason", "dashboard"))
                }
                try? fm.removeItem(atPath: f); try? fm.removeItem(atPath: meta)
                let req = d.s("req")
                gate.lock(); if !req.isEmpty && photoReq == req { photoReq = ""; writeState() }; gate.unlock()
                kick = true
            } else if name.hasPrefix("pin-") {
                let pin = (try? String(contentsOfFile: f, encoding: .utf8)) ?? ""
                try? fm.removeItem(atPath: f)
                pinAttempt(pin)
            } else if name == "helper.json" {
                let d = J.read(f)
                helperSeen = Date(); helperLocation = d.b("location"); helperCamera = d.b("camera")
                try? fm.removeItem(atPath: f)
            } else if age > 600 { try? fm.removeItem(atPath: f) } // junk / abandoned
        }
    }

    func addFix(lat: Double, lng: Double, acc: Double?, at: Date, source: String) {
        lastFix = Date()
        Queue.addPoint(at: min(at, Date()), lat: lat, lng: lng, acc: acc, source: source, battery: Power.battery().percent)
    }

    func savePhoto(_ jpeg: Data, reason: String) {
        let id = UUID().uuidString.lowercased()
        FileManager.default.createFile(atPath: Paths.photos + "/\(id).jpg", contents: jpeg)
        Paths.writeAtomic(Paths.photos + "/\(id).json", J.str(["at": Date().iso, "reason": reason] as JObj), mode: 0o600)
    }

    /// Photo of whoever is at the Mac: done by the helper (only it may use the camera).
    func requestPhoto(_ reason: String) {
        gate.lock(); photoReq = UUID().uuidString.lowercased(); photoReason = reason; writeState(); gate.unlock()
    }

    func pinAttempt(_ pin: String) {
        let now = Date()
        if now.timeIntervalSince(wrongPinStart) >= 3600 { wrongPin = 0; wrongPinStart = now }
        if wrongPin >= 10 { return }
        if cfg.pinOk(pin) {
            wrongPin = 0
            gate.lock(); locked = false; alarmUntil = 0; writeState(); gate.unlock()
            kick = true; return
        }
        wrongPin += 1
        if wrongPin == 2 || wrongPin % 3 == 0 {
            Queue.addEvent("wrong_pin", ["via": "lock_screen", "tries": "\(wrongPin)"])
            requestPhoto("wrong_pin"); kick = true
        }
    }

    /// Wrong passwords at the login window / lock screen, from the system log (best effort: wording differs by macOS version).
    func watchWrongPasswords() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/log")
        p.arguments = ["stream", "--style", "ndjson", "--predicate",
                       "(process == \"loginwindow\" OR process == \"authd\" OR process == \"coreauthd\" OR process == \"SecurityAgent\") AND (eventMessage CONTAINS[c] \"authentication failed\" OR eventMessage CONTAINS[c] \"failed to authenticate\" OR eventMessage CONTAINS[c] \"incorrect password\" OR eventMessage CONTAINS[c] \"bad password\")"]
        let pipe = Pipe(); p.standardOutput = pipe; p.standardError = FileHandle.nullDevice
        var lastHit = Date.distantPast
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            guard let self = self, let s = String(data: h.availableData, encoding: .utf8), s.contains("eventMessage") else { return }
            let now = Date()
            if now.timeIntervalSince(lastHit) < 3 { return } // one wrong password logs several lines
            lastHit = now
            if now.timeIntervalSince(self.wrongPwStart) >= 1800 { self.wrongPw = 0; self.wrongPwStart = now }
            self.wrongPw += 1
            if self.wrongPw == 2 || self.wrongPw % 3 == 0 {
                Queue.addEvent("wrong_screen_password", ["tries": "\(self.wrongPw)"])
                self.requestPhoto("wrong_password"); self.kick = true
            }
        }
        p.terminationHandler = { [weak self] _ in DispatchQueue.global().asyncAfter(deadline: .now() + 30) { self?.watchWrongPasswords() } }
        do { try p.run() } catch { Log.write("log stream: \(error)") }
    }

    // ---------- state.json (read by the helper) ----------
    func loadState() {
        let d = J.read(Paths.state)
        locked = d.b("locked"); lockMsg = d.s("message", cfg.lockMessage); lockPhone = d.s("phone", cfg.phone); alarmUntil = d.l("alarm_until")
        writeState()
    }
    func writeState() {
        Paths.writeAtomic(Paths.state, J.str([
            "locked": locked, "message": lockMsg, "phone": lockPhone, "alarm_until": alarmUntil,
            "locate_req": locateReq, "photo_req": photoReq, "photo_reason": photoReason,
            "interval_s": cfg.interval, "name": cfg.name, "lost": cfg.lost, "updated": Date().iso,
            "last_sync": lastSyncOk == .distantPast ? "" : lastSyncOk.iso,
        ] as JObj), mode: 0o644)
    }

    // ---------- sync ----------
    var acksFile: String { Paths.queue + "/acks.jsonl" }
    func ack(_ id: String, _ status: String, _ result: JObj = [:]) {
        Queue.append(acksFile, J.str(["id": id, "status": status, "result": result] as JObj), keep: 500)
        kick = true
    }

    func sync() {
        do {
            let acks = Queue.lines(acksFile)
            for a in acks.map(J.obj) {
                do { _ = try Api.device(cfg, "tracklock_ack", ["p_command": a.s("id"), "p_status": a.s("status"), "p_result": a["result"] ?? [:]]) }
                catch is Api.ApiError { /* refused: drop */ }
            }
            if !acks.isEmpty { Queue.lock.lock(); Paths.writeAtomic(acksFile, Queue.lines(acksFile).dropFirst(acks.count).joined(separator: "\n") + "\n", mode: 0o600); Queue.lock.unlock() }

            let ev = Queue.take(true, max: 100)
            if !ev.isEmpty { _ = try Api.device(cfg, "tracklock_events_upload", ["p_events": ev]); Queue.drop(true, count: ev.count) }

            let fm = FileManager.default
            let jpgs = ((try? fm.contentsOfDirectory(atPath: Paths.photos)) ?? []).filter { $0.hasSuffix(".jpg") }.sorted().prefix(3)
            for j in jpgs {
                let f = Paths.photos + "/" + j, meta = f.replacingOccurrences(of: ".jpg", with: ".json")
                let d = J.read(meta)
                if let bytes = fm.contents(atPath: f) {
                    do {
                        _ = try Api.device(cfg, "tracklock_photo_upload", ["p_id": String(j.dropLast(4)), "p_at": d.s("at", Date().iso), "p_reason": d.s("reason"),
                                                                           "p_lat": NSNull(), "p_lng": NSNull(), "p_jpeg_b64": bytes.base64EncodedString()])
                    } catch let e as Api.ApiError where !e.unknownDevice { Log.write("photo refused: \(e.body)") }
                }
                try? fm.removeItem(atPath: f); try? fm.removeItem(atPath: meta)
            }

            for _ in 0..<10 {
                let pts = Queue.take(false, max: 300)
                let res = (try Api.device(cfg, "tracklock_report", ["p_points": pts, "p_status": status()])) as? JObj ?? [:]
                Queue.drop(false, count: pts.count)
                apply(res)
                if pts.count < 300 { break }
            }
            lastSyncOk = Date()
            gate.lock(); writeState(); gate.unlock()
        } catch let e as Api.ApiError { Log.write("sync refused: \(e.body)") }
        catch { Log.write("sync offline: \(error.localizedDescription)") }
    }

    func status() -> JObj {
        let p = Power.battery()
        var s: JObj = ["charging": p.charging, "network": network, "locked": locked, "alarm": alarmUntil > Date().ms, "version": BuildInfo.version,
                       "perms": ["location": helperLocation || systemLocation, "camera": helperCamera, "signed_in": Session.consoleUser != nil, "helper": helperAlive] as JObj]
        if let b = p.percent { s["battery"] = b }
        return s
    }

    func apply(_ r: JObj) {
        let lost = r.b("lost_mode"), iv = Int(r.l("interval_s", 300))
        let msg = r.s("lock_message", cfg.lockMessage), phone = r.s("contact_phone", cfg.phone)
        if lost != cfg.lost || iv != cfg.interval || msg != cfg.lockMessage || phone != cfg.phone {
            cfg.lost = lost; cfg.interval = iv; cfg.lockMessage = msg; cfg.phone = phone; cfg.save()
            gate.lock(); writeState(); gate.unlock()
        }
        for c in (r["commands"] as? [JObj]) ?? [] { run(c) }
    }

    func run(_ c: JObj) {
        let id = c.s("id"), kind = c.s("kind"), p = (c["payload"] as? JObj) ?? [:]
        let user = Session.consoleUser != nil
        gate.lock(); defer { gate.unlock() }
        switch kind {
        case "locate":
            locateReq = id; locateDeadline[id] = Date().addingTimeInterval(helperAlive ? 40 : 1); writeState()
        case "lock":
            locked = true; lockMsg = p.s("message", cfg.lockMessage); lockPhone = p.s("phone", cfg.phone); writeState()
            ack(id, "done", ["signed_in": user, "note": user ? "Lock screen shown" : "Nobody logged in: the Mac's login screen is already locked; TrackLock lock appears after login"])
        case "unlock": locked = false; alarmUntil = 0; writeState(); ack(id, "done")
        case "alarm":
            alarmUntil = Date().ms + max(10, min(p.l("seconds", 120), 600)) * 1000; writeState()
            ack(id, helperAlive ? "done" : "failed", helperAlive ? [:] : ["error": "Nobody is logged in to the Mac, so sound can't play yet. It plays after login if still within 10 minutes."])
        case "stop_alarm": alarmUntil = 0; writeState(); ack(id, "done")
        case "photo":
            photoReq = UUID().uuidString.lowercased(); photoReason = "dashboard"; writeState()
            ack(id, helperAlive ? "done" : "failed", helperAlive ? [:] : ["error": "Nobody is logged in: the camera can only be used after login. Taken then."])
        case "lost_on", "lost_off": ack(id, "done")
        default: ack(id, "failed", ["error": "Not supported on Mac"])
        }
    }
}

enum Power {
    static func battery() -> (percent: Int?, charging: Bool) {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return (nil, true) }
        for ps in list {
            guard let d = IOPSGetPowerSourceDescription(info, ps)?.takeUnretainedValue() as? [String: Any] else { continue }
            if let cur = d["Current Capacity"] as? Int, let max = d["Max Capacity"] as? Int, max > 0 {
                return (cur * 100 / max, (d["Power Source State"] as? String) == "AC Power")
            }
        }
        return (nil, true) // desktop Mac: no battery
    }
}

enum Session {
    /// The user at the screen (nil at the login window).
    static var consoleUser: (name: String, uid: uid_t)? {
        var st = stat()
        guard stat("/dev/console", &st) == 0, st.st_uid != 0, let pw = getpwuid(st.st_uid) else { return nil }
        return (String(cString: pw.pointee.pw_name), st.st_uid)
    }
}

enum Locator {
    struct Fix { let lat: Double; let lng: Double; let acc: Double }
    /// Rough location from the internet address (city level). Used when the helper can't give a precise one.
    static func byIp() -> Fix? {
        guard let d = try? Api.get("https://ipwho.is/?fields=success,latitude,longitude", timeout: 15),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? JObj, o.b("success"),
              let lat = o.d("latitude"), let lng = o.d("longitude") else { return nil }
        return Fix(lat: lat, lng: lng, acc: 5000)
    }
}
