import AppKit
import CoreLocation
import AVFoundation

/// "TrackLock" started by launchd in each logged-in user's session (LaunchAgent).
/// Menu-bar shield; lock screen, alarm, webcam photo, precise location. Follows state.json, answers via the inbox.
final class Agent: NSObject, NSApplicationDelegate, CLLocationManagerDelegate {
    var status: NSStatusItem!
    let loc = CLLocationManager()
    var lockWindows: [LockWindow] = []
    var doneLocate = "", donePhoto = "", pendingReq = ""
    var lastFix = Date.distantPast, lastReport = Date.distantPast, asked = Date.distantPast
    var locationOk = false, cameraOk = false, busyFix = false
    var lockedNow = false

    static func run() {
        let app = NSApplication.shared
        let d = Agent()
        app.delegate = d
        app.setActivationPolicy(.accessory)
        app.run()
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status.button?.image = NSImage(systemSymbolName: "lock.shield", accessibilityDescription: "TrackLock Pro")
        let menu = NSMenu()
        menu.addItem(withTitle: "Protected by TrackLock Pro", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Open my TrackLock dashboard", action: #selector(openDash), keyEquivalent: "").target = self
        status.menu = menu

        loc.delegate = self
        loc.desiredAccuracy = kCLLocationAccuracyBest
        if #available(macOS 11.0, *) { if loc.authorizationStatus == .notDetermined { loc.requestAlwaysAuthorization() } }
        AVCaptureDevice.requestAccess(for: .video) { ok in self.cameraOk = ok && AVCaptureDevice.default(for: .video) != nil }
        cameraOk = AVCaptureDevice.authorizationStatus(for: .video) == .authorized
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in self.tick() }
        report()
    }

    @objc func openDash() { NSWorkspace.shared.open(URL(string: "https://nyamebabaku-lab.github.io/tracklock/")!) }

    func tick() {
        let st = J.read(Paths.state)
        if st.isEmpty { if !FileManager.default.fileExists(atPath: Paths.exe) && Paths.testData.isEmpty { NSApp.terminate(nil) }; return }

        // Lock screen
        if st.b("locked") && !lockedNow { showLock(st.s("message"), st.s("phone")) }
        else if !st.b("locked") && lockedNow { hideLock() }
        if lockedNow { for w in lockWindows { w.orderFrontRegardless() }; NSApp.activate(ignoringOtherApps: true) }

        // Alarm
        if st.l("alarm_until") > Date().ms { Alarm.start() } else { Alarm.stop() }

        // Locate now / regular location
        let req = st.s("locate_req")
        let interval = max(20, Int(st.l("interval_s", 300)))
        if !busyFix && ((!req.isEmpty && req != doneLocate) || Date().timeIntervalSince(lastFix) >= Double(interval)) {
            if !req.isEmpty && req != doneLocate { doneLocate = req; pendingReq = req } else { pendingReq = "" }
            busyFix = true; lastFix = Date(); asked = Date()
            loc.requestLocation()
        }
        if busyFix && Date().timeIntervalSince(asked) > 40 { busyFix = false } // no answer

        // Photo
        let ph = st.s("photo_req")
        if !ph.isEmpty && ph != donePhoto {
            donePhoto = ph
            let reason = st.s("photo_reason", "dashboard")
            Camera.capture { jpeg in
                guard let jpeg = jpeg else { return }
                let id = UUID().uuidString.lowercased()
                inboxWrite("photo-\(id).json", J.str(["reason": reason, "req": ph] as JObj))
                FileManager.default.createFile(atPath: Paths.inbox + "/photo-\(id).jpg", contents: jpeg)
            }
        }
        if Date().timeIntervalSince(lastReport) >= 60 { report() }
        status.button?.toolTip = st.b("lost") ? "TrackLock Pro: LOST MODE" : "Protected by TrackLock Pro"
    }

    func report() {
        lastReport = Date()
        cameraOk = AVCaptureDevice.authorizationStatus(for: .video) == .authorized && AVCaptureDevice.default(for: .video) != nil
        inboxWrite("helper.json", J.str(["location": locationOk, "camera": cameraOk, "at": Date().iso] as JObj))
    }

    // CoreLocation
    func locationManager(_ m: CLLocationManager, didUpdateLocations ls: [CLLocation]) {
        busyFix = false
        guard let l = ls.last else { return }
        locationOk = true
        inboxWrite("fix-\(UUID().uuidString.lowercased()).json", J.str(["at": l.timestamp.iso, "lat": l.coordinate.latitude, "lng": l.coordinate.longitude,
                                                                  "acc": l.horizontalAccuracy, "source": "wifi", "req": pendingReq] as JObj))
        pendingReq = ""
    }
    func locationManager(_ m: CLLocationManager, didFailWithError e: Error) { busyFix = false; locationOk = false }

    // Lock screen on every display, above everything; app switching / force quit / log out disabled while shown.
    func showLock(_ message: String, _ phone: String) {
        lockedNow = true
        Lock.systemLock()
        for (i, sc) in NSScreen.screens.enumerated() {
            let w = LockWindow(screen: sc, message: message, phone: phone, primary: i == 0)
            w.makeKeyAndOrderFront(nil); lockWindows.append(w)
        }
        NSApp.presentationOptions = [.hideDock, .hideMenuBar, .disableProcessSwitching, .disableForceQuit, .disableSessionTermination, .disableHideApplication]
        NSApp.activate(ignoringOtherApps: true)
        lockWindows.first?.makeKey()
    }
    func hideLock() {
        lockedNow = false
        NSApp.presentationOptions = []
        for w in lockWindows { w.allowClose = true; w.close() }
        lockWindows = []
    }
}

func inboxWrite(_ name: String, _ text: String) {
    let f = Paths.inbox + "/" + name
    FileManager.default.createFile(atPath: f, contents: text.data(using: .utf8))
}

enum Lock {
    /// Locks the session like Ctrl-⌘-Q (private API, best effort).
    static func systemLock() {
        guard let h = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY),
              let sym = dlsym(h, "SACLockScreenImmediate") else { return }
        typealias F = @convention(c) () -> Int32
        _ = unsafeBitCast(sym, to: F.self)()
    }
}

final class LockWindow: NSWindow {
    var allowClose = false
    let pin = NSSecureTextField()
    let err = NSTextField(labelWithString: "")

    init(screen: NSScreen, message: String, phone: String, primary: Bool) {
        super.init(contentRect: screen.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        setFrame(screen.frame, display: true)
        level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()))
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        backgroundColor = NSColor(red: 11/255, green: 18/255, blue: 32/255, alpha: 1)
        isReleasedWhenClosed = false
        hidesOnDeactivate = false

        func label(_ t: String, _ size: CGFloat, _ c: NSColor, bold: Bool = false) -> NSTextField {
            let l = NSTextField(wrappingLabelWithString: t)
            l.font = bold ? .boldSystemFont(ofSize: size) : .systemFont(ofSize: size)
            l.textColor = c; l.alignment = .center; l.preferredMaxLayoutWidth = min(900, screen.frame.width - 80)
            return l
        }
        var views: [NSView] = [
            label("🔒", 60, .white),
            label("This Mac is locked", 34, .white, bold: true),
            label("Protected by TrackLock Pro · its location is being tracked", 14, NSColor(red: 252/255, green: 165/255, blue: 165/255, alpha: 1)),
            label(message, 20, NSColor(white: 0.9, alpha: 1)),
        ]
        if !phone.isEmpty { views.append(label("Owner: " + phone, 26, NSColor(red: 34/255, green: 211/255, blue: 238/255, alpha: 1), bold: true)) }
        if primary {
            pin.placeholderString = "Owner PIN"; pin.font = .systemFont(ofSize: 20); pin.alignment = .center
            pin.widthAnchor.constraint(equalToConstant: 220).isActive = true
            pin.target = self; pin.action = #selector(tryPin)
            let go = NSButton(title: "Unlock", target: self, action: #selector(tryPin))
            go.bezelStyle = .rounded; go.keyEquivalent = "\r"
            let row = NSStackView(views: [pin, go]); row.orientation = .horizontal
            err.textColor = NSColor(red: 248/255, green: 113/255, blue: 113/255, alpha: 1); err.font = .systemFont(ofSize: 14)
            views += [row, err]
        }
        let stack = NSStackView(views: views)
        stack.orientation = .vertical; stack.alignment = .centerX; stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        let root = NSView(frame: screen.frame)
        root.addSubview(stack)
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: root.centerXAnchor), stack.centerYAnchor.constraint(equalTo: root.centerYAnchor)])
        contentView = root
        if primary { makeFirstResponder(pin) }
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func close() { if allowClose { super.close() } }
    override func performClose(_ sender: Any?) {}
    override func cancelOperation(_ sender: Any?) {}

    @objc func tryPin() {
        let p = pin.stringValue.trimmingCharacters(in: .whitespaces)
        pin.stringValue = ""
        if p.count < 4 { err.stringValue = "Only the owner can unlock this Mac."; return }
        inboxWrite("pin-\(UUID().uuidString.lowercased()).txt", p)
        err.stringValue = "Checking…"
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if !self.allowClose { self.err.stringValue = "Wrong PIN." } }
    }
}
