import Foundation
import AppKit

/// TrackLock (one app, several jobs):
///   TrackLock                 → user helper (started by launchd at login)
///   TrackLock --daemon        → root background service (launchd, from start-up)
///   sudo TrackLock --setup K  → first install (called by install.sh): PIN, settings, start-up items
///   sudo TrackLock uninstall  → removal, only with the PIN
///   TrackLock --version / --selftest
let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "--daemon": Daemon.run()
case "--version": print(BuildInfo.version)
case "--selftest": SelfTest.run()
case "--setup": Setup.install(key: args.count > 2 ? args[2] : "")
case "uninstall", "--uninstall": Setup.uninstall()
default: Agent.run()
}

enum Setup {
    static func fail(_ s: String) -> Never { FileHandle.standardError.write(("✗ " + s + "\n").data(using: .utf8)!); exit(1) }
    static func ask(_ prompt: String, secret: Bool) -> String {
        if secret { return getpass(prompt).map { String(cString: $0) } ?? "" }
        print(prompt, terminator: ""); fflush(stdout)
        guard let tty = fopen("/dev/tty", "r") else { return "" }
        defer { fclose(tty) }
        var line: UnsafeMutablePointer<CChar>? = nil; var cap = 0
        guard getline(&line, &cap, tty) > 0, let l = line else { return "" }
        defer { free(line) }
        return String(cString: l).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func install(key: String) {
        if geteuid() != 0 && Paths.testData.isEmpty { fail("Run with sudo.") }
        guard key.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { fail("That key doesn't look right. Copy the whole command again from the dashboard.") }
        print("Checking the key with the TrackLock server…")
        let res: JObj
        do { res = (try Api.rpc("tracklock_report", ["p_key": key, "p_points": [] as [Any], "p_status": ["version": BuildInfo.version] as JObj])) as? JObj ?? [:] }
        catch let e as Api.ApiError { fail(e.unknownDevice ? "The server doesn't know this key. Create the Mac again in the dashboard (Add a device → Mac)." : "Server error: \(e.body)") }
        catch { fail("No internet connection? \(error.localizedDescription)") }

        let existing = Config.load()
        var pin = ""
        if let c = existing, !c.pinHash.isEmpty {
            print("TrackLock is already installed here. Enter the current TrackLock PIN to replace it.")
            if !c.pinOk(ask("Current PIN: ", secret: true)) { fail("Wrong PIN.") }
        }
        while true {
            pin = ask("Choose a TrackLock PIN (4–8 digits, unlocks this Mac and is needed to remove TrackLock): ", secret: true)
            guard pin.range(of: "^[0-9]{4,8}$", options: .regularExpression) != nil else { print("Use 4 to 8 digits."); continue }
            if ask("Same PIN again: ", secret: true) == pin { break }
            print("The two PINs were different. Try again.")
        }
        Paths.prepare()
        let c = Config()
        c.key = key; c.name = Machine.name; c.pinHash = Config.hash(pin)
        c.lockMessage = res.s("lock_message", c.lockMessage); c.phone = res.s("contact_phone"); c.lost = res.b("lost_mode")
        c.save()
        if !Paths.testData.isEmpty { print("Test mode: config written to \(Paths.data)"); return }

        let daemon: JObj = ["Label": "app.tracklock.daemon", "ProgramArguments": [Paths.exe, "--daemon"], "RunAtLoad": true, "KeepAlive": true, "ThrottleInterval": 10]
        let agent: JObj = ["Label": "app.tracklock.agent", "ProgramArguments": [Paths.exe], "RunAtLoad": true, "KeepAlive": true,
                           "LimitLoadToSessionType": "Aqua", "ProcessType": "Interactive"]
        for (path, plist) in [(Paths.daemonPlist, daemon), (Paths.agentPlist, agent)] {
            let d = try! PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            FileManager.default.createFile(atPath: path, contents: d)
            chown(path, 0, 0); chmod(path, 0o644)
        }
        sh("/bin/launchctl", ["bootout", "system/app.tracklock.daemon"])
        let r = sh("/bin/launchctl", ["bootstrap", "system", Paths.daemonPlist])
        if r.0 != 0 { fail("Couldn't start the background service: \(r.1)") }
        if let u = Session.consoleUser {
            sh("/bin/launchctl", ["bootout", "gui/\(u.uid)/app.tracklock.agent"])
            sh("/bin/launchctl", ["bootstrap", "gui/\(u.uid)", Paths.agentPlist])
        }
        print("""

        ✓ This Mac is now protected by TrackLock Pro.
          • A shield icon appears in the menu bar. If macOS asks for Location and Camera for TrackLock, click Allow.
          • For precise locations: System Settings → Privacy & Security → Location Services → TrackLock on.
          • It shows up on your dashboard within a minute. Set the number shown on the lock screen there (device ⚙).
          • To remove later: sudo \(Paths.exe) uninstall
        """)
    }

    static func uninstall() {
        if geteuid() != 0 { fail("Run with sudo: sudo \(Paths.exe) uninstall") }
        if let c = Config.load() {
            var ok = false
            for i in 1...5 {
                if c.pinOk(ask("TrackLock PIN: ", secret: true)) { ok = true; break }
                print("Wrong PIN.")
                if i == 3 { Queue.addEvent("wrong_pin", ["via": "uninstall", "tries": "3"]) }
            }
            if !ok { fail("Too many wrong PINs.") }
        }
        if let u = Session.consoleUser { sh("/bin/launchctl", ["bootout", "gui/\(u.uid)/app.tracklock.agent"]) }
        try? FileManager.default.removeItem(atPath: Paths.agentPlist)
        try? FileManager.default.removeItem(atPath: Paths.daemonPlist)
        try? FileManager.default.removeItem(atPath: Paths.data)
        try? FileManager.default.removeItem(atPath: Paths.app)
        print("✓ TrackLock Pro was removed. Remove the Mac from your dashboard too if you no longer need it.")
        sh("/bin/launchctl", ["bootout", "system/app.tracklock.daemon"]) // stops the service (last: may end this process if run by it)
    }
}

enum SelfTest {
    static func run() {
        var r: JObj = ["version": BuildInfo.version, "machine_uid": Machine.uid, "model": Machine.model, "name": Machine.name, "root": geteuid() == 0]
        let p = Power.battery(); r["battery"] = p.percent ?? NSNull(); r["charging"] = p.charging
        if let f = Locator.byIp() { r["ip_location"] = String(format: "%.2f,%.2f", f.lat, f.lng) } else { r["ip_location"] = "failed" }
        do { _ = try Api.rpc("tracklock_report", ["p_key": String(repeating: "0", count: 64)]); r["server"] = "unexpected ok" }
        catch let e as Api.ApiError { r["server"] = e.unknownDevice ? "reachable (fake key refused as expected)" : "error \(e.body)" }
        catch { r["server"] = "offline \(error.localizedDescription)" }
        r["levels_ok"] = Camera.shrink(Camera.testJpeg()) != nil
        print(J.str(r))
    }
}

extension Camera {
    /// A small dark test image (for --selftest: checks the photo shrinking / brightening code without a camera).
    static func testJpeg() -> Data {
        let w = 64, h = 48
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(red: 0.05, green: 0.05, blue: 0.06, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.setFillColor(CGColor(red: 0.2, green: 0.15, blue: 0.1, alpha: 1)); ctx.fill(CGRect(x: 20, y: 10, width: 24, height: 28))
        return NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .jpeg, properties: [:])!
    }
}
