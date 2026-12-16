import Foundation

/// Self-update (in the root daemon): 3 minutes after start, then every 6 hours, read version.txt ("1.0.N sha256") from the
/// fixed "mac" GitHub release; if newer, download the zip, check SHA-256 and that the new app starts (--version), swap it in,
/// restart the helper and exit (launchd starts the new daemon).
enum Updater {
    static let base = "https://github.com/nyamebabaku-lab/tracklock/releases/download/mac/"

    static func newer(_ a: String, than b: String) -> Bool {
        let x = a.split(separator: ".").compactMap { Int($0) }, y = b.split(separator: ".").compactMap { Int($0) }
        for i in 0..<max(x.count, y.count) { let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0; if p != q { return p > q } }
        return false
    }

    static func check() {
        guard Paths.testData.isEmpty, Bundle.main.bundlePath == Paths.app else { return }
        do {
            let parts = String(decoding: try Api.get(base + "version.txt"), as: UTF8.self).split(whereSeparator: { $0 == " " || $0 == "\n" }).map(String.init)
            guard parts.count >= 2, newer(parts[0], than: BuildInfo.version) else { return }
            let zip = try Api.get(base + "TrackLock-mac.zip", timeout: 120)
            guard sha256hex(zip) == parts[1].lowercased() else { Log.write("update \(parts[0]): checksum mismatch"); return }
            let dir = Paths.data + "/update"
            try? FileManager.default.removeItem(atPath: dir)
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            FileManager.default.createFile(atPath: dir + "/new.zip", contents: zip)
            guard sh("/usr/bin/ditto", ["-x", "-k", dir + "/new.zip", dir]).0 == 0,
                  sh(dir + "/TrackLock.app/Contents/MacOS/TrackLock", ["--version"]).1.trimmingCharacters(in: .whitespacesAndNewlines) == parts[0]
            else { Log.write("update \(parts[0]): new app didn't start, skipped"); return }
            let old = "/Applications/.TrackLock-old.app"
            try? FileManager.default.removeItem(atPath: old)
            try FileManager.default.moveItem(atPath: Paths.app, toPath: old)
            do { try FileManager.default.moveItem(atPath: dir + "/TrackLock.app", toPath: Paths.app) }
            catch { try? FileManager.default.moveItem(atPath: old, toPath: Paths.app); throw error }
            try? FileManager.default.removeItem(atPath: dir)
            Log.write("updated \(BuildInfo.version) → \(parts[0])")
            if let u = Session.consoleUser { _ = sh("/bin/launchctl", ["kickstart", "-k", "gui/\(u.uid)/app.tracklock.agent"]) }
            exit(0) // launchd (KeepAlive) starts the new daemon
        } catch { Log.write("update check: \(error.localizedDescription)") }
    }

    static func cleanOld() { try? FileManager.default.removeItem(atPath: "/Applications/.TrackLock-old.app") }
}

@discardableResult
func sh(_ exe: String, _ args: [String]) -> (Int32, String) {
    let p = Process(); p.executableURL = URL(fileURLWithPath: exe); p.arguments = args
    let out = Pipe(); p.standardOutput = out; p.standardError = out
    do { try p.run() } catch { return (-1, "\(error)") }
    let d = out.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
    return (p.terminationStatus, String(decoding: d, as: UTF8.self))
}
