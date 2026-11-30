// Glass House: a thin Mac window onto its computer.
//
// The left side is its computer's screen (a macOS VM), live; the right side is the chat, served by
// the house that runs inside that computer. Both come through the keeper (vm/keeper.mjs), a small
// process on this Mac that runs the VM: the screen page is the keeper's, and it tells this app
// whether the computer is up and where its house is. Opening the app starts the keeper if needed
// and the computer if it is off. The keeper and the VM are separate processes, so quitting the app
// never stops a run. Build with ./build.sh.

import AppKit
import WebKit

let defaults = UserDefaults.standard
let home = NSHomeDirectory()
let env = ProcessInfo.processInfo.environment
// Where the house's code and Node live; `defaults write com.glasshouse.app houseDir <path>` moves them.
let houseDir = defaults.string(forKey: "houseDir") ?? home + "/Desktop/claude-code/glass-house"
let nodePath = defaults.string(forKey: "node") ?? home + "/.nvm/versions/node/v22.22.0/bin/node"
let dataDir = ProcessInfo.processInfo.environment["GLASS_HOUSE_DATA"] ?? home + "/Library/Application Support/Glass House"
// Stage 23: its computer may be another Mac (the Mac Studio), whose keeper runs there. The app then
// comes in through that keeper's door over Tailscale, as the phone does, with the pairing token
// (kept in `door-token` in the data folder, 0600, never shown):
//   defaults write com.glasshouse.app door https://your-mac.your-tailnet.ts.net:4873/
// Without it, the keeper is on this Mac (127.0.0.1), as before.
let doorURL: URL? = (env["GLASS_HOUSE_DOOR"] ?? defaults.string(forKey: "door")).flatMap { URL(string: $0.hasSuffix("/") ? $0 : $0 + "/") }
let doorToken: String? = (try? String(contentsOfFile: dataDir + "/door-token", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
let remote = doorURL != nil
let keeperPort = defaults.integer(forKey: "keeperPort") == 0 ? 4871 : defaults.integer(forKey: "keeperPort")
let keeperURL = doorURL ?? URL(string: "http://127.0.0.1:\(keeperPort)/")!
// The chat, through the keeper's relay (the keeper also says this address once the house is up).
let relayPort = defaults.integer(forKey: "relayPort") == 0 ? 4872 : defaults.integer(forKey: "relayPort")
let relayURL = doorURL ?? URL(string: "http://127.0.0.1:\(relayPort)/")!

/// Requests the app makes itself carry the token when they go through a door.
func authorized(_ url: URL, timeout: TimeInterval) -> URLRequest {
    var req = URLRequest(url: url, timeoutInterval: timeout)
    if remote, let t = doorToken, url.host == doorURL?.host { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
    return req
}

/// The pages (and the screen's websocket) carry it as the door's cookie.
func giveDoorCookie(_ done: @escaping () -> Void) {
    guard remote, let door = doorURL, let host = door.host, let t = doorToken,
          let cookie = HTTPCookie(properties: [.name: "glasshouse", .value: t, .domain: host, .path: "/", .secure: "TRUE",
                                               .expires: Date().addingTimeInterval(3600 * 24 * 365)])
    else { return done() }
    WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie) { done() }
}
// GLASS_HOUSE_APP_DEBUG=1 prints what the app does; GLASS_HOUSE_SNAPSHOT=<file.png> also saves what
// the window shows once the page has loaded.
let debugOn = env["GLASS_HOUSE_APP_DEBUG"] != nil || env["GLASS_HOUSE_SNAPSHOT"] != nil || env["GLASS_HOUSE_BENCH"] != nil
// Seconds since the app started, on every line, so a log is also a timing.
let launchedAt = Date()

func debug(_ message: String) {
    let t = String(format: "%.3f", Date().timeIntervalSince(launchedAt))
    if debugOn { FileHandle.standardError.write(("[glass-house +\(t)s] " + message + "\n").data(using: .utf8)!) }
}

/// GLASS_HOUSE_BENCH=watch|drive puts the measuring probe (tools/bench-probe.js, Stage 17) into
/// both pages; it reports through the "bench" handler, printed to the log. Unset, nothing is added.
/// The probe is read from the data folder (GLASS_HOUSE_BENCH_PROBE moves it), not the Desktop,
/// which macOS guards.
let benchProbe: WKUserScript? = {
    guard let mode = env["GLASS_HOUSE_BENCH"],
          let js = try? String(contentsOfFile: env["GLASS_HOUSE_BENCH_PROBE"] ?? dataDir + "/bench-probe.js", encoding: .utf8)
    else { return nil }
    return WKUserScript(source: "window.glassHouseBench = \"\(mode)\";\n" + js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
}()

final class BenchLog: NSObject, WKScriptMessageHandler {
    let side: String
    init(_ side: String) { self.side = side }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        debug("bench \(side) \(message.body)")
    }
}

/// Asks the keeper who it is. Anything else on the port (or nothing) is "no keeper".
func keeperAnswers(_ done: @escaping (Bool) -> Void) {
    // through a door, the door answering with our token is the keeper answering
    let req = authorized(keeperURL.appendingPathComponent(remote ? "door" : "api/hello"), timeout: remote ? 5 : 1.5)
    URLSession.shared.dataTask(with: req) { data, _, _ in
        let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let ok = json?[remote ? "glassHouseDoor" : "glassHouseKeeper"] as? Bool == true
        DispatchQueue.main.async { done(ok) }
    }.resume()
}

/// Calls the keeper; the answer (JSON) comes back on the main queue.
func keeper(_ method: String, _ path: String, _ body: [String: Any]? = nil, timeout: TimeInterval = 10,
            done: @escaping (Any?) -> Void = { _ in }) {
    var req = authorized(keeperURL.appendingPathComponent(path), timeout: timeout)
    req.httpMethod = method
    if let body = body {
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    }
    URLSession.shared.dataTask(with: req) { data, _, _ in
        let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) }
        DispatchQueue.main.async { done(json) }
    }.resume()
}

/// Starts the keeper as its own process. It is not tied to this app: its output goes to a file,
/// and the app never stops it.
func startKeeper() {
    if remote { return debug("the keeper is on the other Mac; nothing to start here") }
    let script = houseDir + "/vm/keeper.mjs"
    guard FileManager.default.fileExists(atPath: script) else { return debug("no keeper at \(script)") }
    try? FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
    let logPath = dataDir + "/keeper.log"
    if !FileManager.default.fileExists(atPath: logPath) { FileManager.default.createFile(atPath: logPath, contents: nil) }
    let log = FileHandle(forWritingAtPath: logPath)
    log?.seekToEndOfFile()
    let p = Process()
    p.executableURL = URL(fileURLWithPath: nodePath)
    p.arguments = [script]
    p.currentDirectoryURL = URL(fileURLWithPath: houseDir)
    var e = env
    e["PATH"] = (nodePath as NSString).deletingLastPathComponent + ":/usr/bin:/bin:/usr/sbin:/sbin"
    e["GLASS_HOUSE_KEEPER_PORT"] = String(keeperPort)
    e.removeValue(forKey: "GLASS_HOUSE_SNAPSHOT")
    p.environment = e
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = log
    p.standardError = log
    do {
        try p.run()
        debug("started the keeper, pid \(p.processIdentifier)")
    } catch {
        debug("could not start the keeper: \(error.localizedDescription)")
    }
}

/// One side of the window: a web view that shows pages from one place (the keeper's screen page,
/// or the house's chat) and opens anything else in the normal browser.
final class Pane: NSObject, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView
    private(set) var url: URL?
    private var retry: Timer?
    private var tries = 0
    var onLoaded: (() -> Void)?

    init(handler: WKScriptMessageHandler? = nil, name: String = "computer") {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        if let handler = handler { config.userContentController.add(handler, name: name) }
        if let probe = benchProbe {
            config.userContentController.addUserScript(probe)
            config.userContentController.add(BenchLog(name), name: "bench")
        }
        // spoken replies play when they arrive, not only right after a click
        config.mediaTypesRequiringUserActionForPlayback = []
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
    }

    func load(_ url: URL?) {
        retry?.invalidate()
        self.url = url
        tries = 0
        guard let url = url else { return blank() }
        web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5))
    }

    func reload() { load(url) }

    private func blank() {
        web.loadHTMLString("<body style='margin:0;background:transparent'></body>", baseURL: nil)
    }

    // Not answering yet: a quiet blank pane, then try again shortly. This only runs until the page
    // has loaded once; after that the page keeps its own connection.
    private func waitAndRetry() {
        blank()
        tries += 1
        let url = self.url
        retry = Timer.scheduledTimer(withTimeInterval: tries < 20 ? 0.5 : 3, repeats: false) { [weak self] _ in
            if self?.url == url { self?.load(url) }
        }
    }

    private func mine(_ u: URL?) -> Bool { u?.host == url?.host && u?.port == url?.port }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        debug("load failed (\(url?.absoluteString ?? "-")): \(error.localizedDescription)")
        if url != nil { waitAndRetry() }
    }

    // The page's web process ended (it ran out of memory, or WebKit stopped it): the pane would stay
    // blank, so load it again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        debug("web process ended (\(url?.absoluteString ?? "-")); loading again")
        reload()
    }

    // The keeper answering with an error instead of the page (nothing to serve yet): a quiet blank
    // and another try, rather than the error's words in the pane.
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let code = (response.response as? HTTPURLResponse)?.statusCode, code >= 500 {
            debug("load answered \(code) (\(url?.absoluteString ?? "-"))")
            decisionHandler(.cancel)
            return waitAndRetry()
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard url != nil, mine(webView.url) else { return }
        tries = 0
        debug("loaded \(webView.url!.absoluteString)")
        onLoaded?()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = action.request.url else { return decisionHandler(.cancel) }
        // a frame inside its own page loads there (the screen page hosts Glass's viewer, Stage 23);
        // only the pane's own page going somewhere else opens outside the app
        if mine(u) || u.scheme == "about" || action.targetFrame?.isMainFrame == false {
            decisionHandler(.allow)
        } else {
            NSWorkspace.shared.open(u)
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    // The chat's mic (Stage 6): granted to the app's own page only, so WebKit asks nothing more.
    // macOS still asks once whether Glass House may use the microphone; that answer is Anoop's.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let ours = origin.host == url?.host && origin.port == (url?.port ?? 0) && type == .microphone
        debug("mic asked by \(origin.host):\(origin.port): \(ours ? "granted" : "denied")")
        decisionHandler(ours ? .grant : .deny)
    }

    // confirm() in the page (a JavaScript dialog) as an alert
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
}

/// The thin strip under its screen: what it is doing now (or last did), from the running session
/// as the chat page reads it (GET /api/now). A small navy dot breathes while it works. No label of
/// its own: the words are the page's ("Now: …", "Last: …").
final class NowStrip: NSView {
    private let text = NSTextField(labelWithString: "")
    private let dot = NSView()

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        // the window's own colour, light or dark, so the strip reads as the edge of the screen side
        text.font = .systemFont(ofSize: 11.5)
        text.textColor = NSColor(calibratedRed: 0.42, green: 0.455, blue: 0.537, alpha: 1)
        text.lineBreakMode = .byTruncatingTail
        text.alignment = .center
        text.translatesAutoresizingMaskIntoConstraints = false
        dot.wantsLayer = true
        dot.layer?.backgroundColor = NSColor(calibratedRed: 0.114, green: 0.208, blue: 0.341, alpha: 1).cgColor
        dot.layer?.cornerRadius = 3
        dot.translatesAutoresizingMaskIntoConstraints = false
        dot.isHidden = true
        addSubview(text)
        addSubview(dot)
        NSLayoutConstraint.activate([
            text.centerYAnchor.constraint(equalTo: centerYAnchor),
            text.centerXAnchor.constraint(equalTo: centerXAnchor, constant: 6),
            text.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 28),
            text.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -16),
            dot.widthAnchor.constraint(equalToConstant: 6),
            dot.heightAnchor.constraint(equalToConstant: 6),
            dot.centerYAnchor.constraint(equalTo: centerYAnchor),
            dot.trailingAnchor.constraint(equalTo: text.leadingAnchor, constant: -7),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    private var dark: Bool { effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }
    override func updateLayer() {
        layer?.backgroundColor = (dark ? NSColor(calibratedRed: 0.106, green: 0.118, blue: 0.141, alpha: 1)
                                       : NSColor(calibratedRed: 0.937, green: 0.945, blue: 0.961, alpha: 1)).cgColor
    }
    override var wantsUpdateLayer: Bool { true }
    private var ink: NSColor { dark ? NSColor(calibratedRed: 0.86, green: 0.89, blue: 0.94, alpha: 1) : NSColor(calibratedRed: 0.114, green: 0.208, blue: 0.341, alpha: 1) }
    private var faint: NSColor { dark ? NSColor(calibratedRed: 0.55, green: 0.59, blue: 0.66, alpha: 1) : NSColor(calibratedRed: 0.42, green: 0.455, blue: 0.537, alpha: 1) }

    func show(now: String, busy: Bool) {
        text.stringValue = now
        text.toolTip = now
        text.textColor = busy ? ink : faint
        dot.layer?.backgroundColor = ink.cgColor
        dot.isHidden = !busy || now.isEmpty
        dot.layer?.removeAllAnimations()
        if busy {
            let a = CABasicAnimation(keyPath: "opacity")
            a.fromValue = 1
            a.toValue = 0.25
            a.duration = 0.9
            a.autoreverses = true
            a.repeatCount = .infinity
            dot.layer?.add(a, forKey: "breathe")
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSSplitViewDelegate, NSMenuDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private lazy var screen = Pane(handler: self)
    // the chat page tells the app which view shows and what it is doing now (Stage 12)
    private lazy var chat = Pane(handler: self, name: "shell")
    // reports, videos, sounds and pictures from Mail open in the app's own viewer (Stage 19)
    private let viewer = FileViewer()
    private let left = NSView()
    private let strip = NowStrip()
    private let split = NSSplitView()
    private var snapshotSignal: DispatchSourceSignal?
    private var computer: [String: Any] = [:]
    private let goBack = NSMenu(title: "Go Back To")

    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.applicationIconImage = Self.icon()
        buildMenu()
        buildWindow()
        attach()
        // the chat page tells the house whether he is here (SF-2); the app says when it is in front
        chat.onLoaded = { [weak self] in self?.tellFront(NSApp.isActive) }
        if let path = env["GLASS_HOUSE_SNAPSHOT"] {
            chat.onLoaded = { [weak self] in
                self?.tellFront(NSApp.isActive)
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self?.snapshot(to: path) }
            }
            // `kill -USR1 <pid>` saves the window again as <path minus .png>-1.png, -2.png, ...
            signal(SIGUSR1, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
            var n = 0
            source.setEventHandler { [weak self] in
                n += 1
                self?.snapshot(to: path.replacingOccurrences(of: ".png", with: "-\(n).png"))
            }
            source.resume()
            snapshotSignal = source
        }
    }

    /// Finds the keeper (starting it if need be), shows its screen page, and wakes the computer.
    private func attach() {
        // the chat opens at once, beside the screen (SP17-2): it shows what it last had while the
        // computer and its house come up, and fills in by itself
        chat.web.configuration.userContentController.add(viewer, name: "open")
        giveDoorCookie { self.attachPanes() }
        // after the Mac sleeps, the pages' streams may look open but be dead: they start fresh
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            debug("the Mac woke: pages resync")
            for pane in [self?.screen, self?.chat] {
                pane?.web.evaluateJavaScript("window.glassHouseResync && window.glassHouseResync()") { _, _ in }
            }
        }
    }

    private func attachPanes() {
        chat.load(relayURL)
        keeperAnswers { up in
            debug(up ? "attaching to the running keeper" : "no keeper running")
            if !up { startKeeper() }
            self.screen.load(keeperURL.appendingPathComponent("screen/"))
            self.wake(tries: 40)
        }
    }

    private func wake(tries: Int) {
        keeper("POST", "api/computer/start", timeout: 1) { _ in }
        // the keeper may still be starting; the start request is answered only once it is up
        keeperAnswers { up in
            if !up && tries > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.wake(tries: tries - 1) }
            }
        }
    }

    /// The screen page passes on every change of its computer's state. The chat shows only
    /// while the house in it answers; when the computer is off the right side is quiet too.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let state = message.body as? [String: Any] else { return }
        if message.name == "shell" {
            strip.show(now: state["now"] as? String ?? "", busy: state["busy"] as? Bool ?? false)
            return
        }
        if state["state"] as? String != computer["state"] as? String { loadSnapshots() }
        computer = state
        let house = (state["house"] as? String).flatMap(URL.init(string:))
        debug("computer: \(state["state"] ?? "?") \(house?.absoluteString ?? "")")
        // The chat is never emptied when the house goes (SP17-4): the page keeps what it has, says
        // plainly that the house is away and reconnects by itself. A house at a new address loads.
        // (through a door the chat is the door itself, whatever address the keeper gives its own Mac)
        if !remote, let house, house != chat.url { chat.load(house) }
    }

    // He is "here" while this app is in front and he has touched the keyboard or mouse in the last
    // few minutes: an app left in front while he is away must not keep the house from reaching his
    // phone. Checked on every change of front app, and every 20 s.
    private let idleAway: Double = 180
    private var frontSaid: Bool?
    private var frontTimer: Timer?
    func applicationDidBecomeActive(_ note: Notification) { tellFront(true) }
    func applicationDidResignActive(_ note: Notification) { tellFront(false) }
    private func tellFront(_ active: Bool, force: Bool = true) {
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        let here = active && idle < idleAway
        if frontTimer == nil {
            frontTimer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in self?.tellFront(NSApp.isActive, force: false) }
        }
        if !force && here == frontSaid { return }
        frontSaid = here
        chat.web.evaluateJavaScript("window.glassHouseFront && window.glassHouseFront(\(here))") { _, _ in }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func buildWindow() {
        let frame = (NSScreen.main ?? NSScreen.screens[0]).visibleFrame
        let size = NSSize(width: min(1320, frame.width * 0.9), height: min(860, frame.height * 0.9))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Glass House"
        window.minSize = NSSize(width: 420, height: 480)
        window.backgroundColor = NSColor(name: nil) { a in
            a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                ? NSColor(calibratedRed: 0.106, green: 0.118, blue: 0.141, alpha: 1)
                : NSColor(calibratedRed: 0.937, green: 0.945, blue: 0.961, alpha: 1)
        }
        split.isVertical = true
        split.dividerStyle = .thin
        split.delegate = self
        // the left side: its screen, large, with a thin strip under it saying what it is doing now
        screen.web.translatesAutoresizingMaskIntoConstraints = false
        strip.translatesAutoresizingMaskIntoConstraints = false
        left.addSubview(screen.web)
        left.addSubview(strip)
        NSLayoutConstraint.activate([
            screen.web.topAnchor.constraint(equalTo: left.topAnchor),
            screen.web.leadingAnchor.constraint(equalTo: left.leadingAnchor),
            screen.web.trailingAnchor.constraint(equalTo: left.trailingAnchor),
            strip.topAnchor.constraint(equalTo: screen.web.bottomAnchor),
            strip.leadingAnchor.constraint(equalTo: left.leadingAnchor),
            strip.trailingAnchor.constraint(equalTo: left.trailingAnchor),
            strip.bottomAnchor.constraint(equalTo: left.bottomAnchor),
            strip.heightAnchor.constraint(equalToConstant: 26),
        ])
        split.addArrangedSubview(left)
        split.addArrangedSubview(chat.web)
        split.setHoldingPriority(.defaultLow, forSubviewAt: 0)
        split.setHoldingPriority(.defaultHigh, forSubviewAt: 1)
        window.contentView = split
        window.center()
        window.setFrameAutosaveName("GlassHouseWindow")
        split.autosaveName = "GlassHouseSplit"
        if defaults.object(forKey: "NSSplitView Subview Frames GlassHouseSplit") == nil {
            split.setPosition(window.contentView!.bounds.width - 440, ofDividerAt: 0)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // The chat keeps the width its top bar needs: the tabs, a new conversation, Settings and Home fit
    // from 420 (measured 26 Nov; at 360 Settings and Home fell off its edge). The screen side may close.
    // (The screen fills its pane through Glass's own Fit this device, which reshapes the Studio's desktop
    // to the pane; an app-side fit that trimmed the window to 16:9 fought it and was taken out.)
    private let chatMin: CGFloat = 440
    func splitView(_ splitView: NSSplitView, constrainMaxCoordinate proposed: CGFloat, ofSubviewAt index: Int) -> CGFloat {
        min(proposed, splitView.bounds.width - chatMin)
    }

    func splitView(_ splitView: NSSplitView, canCollapseSubview subview: NSView) -> Bool { subview === left }

    private func buildMenu() {
        let main = NSMenu()
        let app = NSMenu()
        app.addItem(NSMenuItem(title: "Settings…", action: #selector(openSettings), keyEquivalent: ","))
        app.addItem(.separator())
        app.addItem(NSMenuItem(title: "Reload", action: #selector(reload), keyEquivalent: "r"))
        app.addItem(.separator())
        app.addItem(NSMenuItem(title: "Quit Glass House", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        let edit = NSMenu(title: "Edit")
        for (title, action, key) in [("Undo", Selector(("undo:")), "z"), ("Redo", Selector(("redo:")), "Z"),
                                     ("Cut", #selector(NSText.cut(_:)), "x"), ("Copy", #selector(NSText.copy(_:)), "c"),
                                     ("Paste", #selector(NSText.paste(_:)), "v"), ("Select All", #selector(NSText.selectAll(_:)), "a")] {
            edit.addItem(NSMenuItem(title: title, action: action, keyEquivalent: key))
        }
        // its computer: on and off, its drawer, and going back to an earlier night
        let comp = NSMenu(title: "Computer")
        comp.delegate = self
        comp.autoenablesItems = false
        comp.addItem(NSMenuItem(title: "Start", action: #selector(startComputer), keyEquivalent: ""))
        comp.addItem(NSMenuItem(title: "Shut Down", action: #selector(stopComputer), keyEquivalent: ""))
        comp.addItem(.separator())
        comp.addItem(NSMenuItem(title: "Open Inbox", action: #selector(openInbox), keyEquivalent: ""))
        comp.addItem(NSMenuItem(title: "Open Outbox", action: #selector(openOutbox), keyEquivalent: ""))
        comp.addItem(.separator())
        comp.addItem(NSMenuItem(title: "Take Snapshot Now", action: #selector(takeSnapshot), keyEquivalent: ""))
        let back = NSMenuItem(title: "Go Back To", action: nil, keyEquivalent: "")
        back.submenu = goBack
        comp.addItem(back)
        comp.addItem(.separator())
        comp.addItem(NSMenuItem(title: "Pair a Phone…", action: #selector(pairPhone), keyEquivalent: ""))
        let win = NSMenu(title: "Window")
        win.addItem(NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        win.addItem(NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"))
        for menu in [app, edit, comp, win] {
            let holder = NSMenuItem()
            holder.submenu = menu
            main.addItem(holder)
        }
        NSApp.mainMenu = main
    }

    // The Computer menu reflects the computer as it is when it opens, snapshots included.
    func menuNeedsUpdate(_ menu: NSMenu) {
        guard menu.title == "Computer" else { return }
        let state = computer["state"] as? String ?? "unknown"
        // a real Mac as its computer (Stage 23) is never shut down or rolled back from here, and
        // its Inbox and Outbox are on that Mac
        let host = computer["computer"] as? String == "host"
        for title in ["Start", "Shut Down", "Take Snapshot Now", "Go Back To"] { menu.item(withTitle: title)?.isHidden = host }
        for title in ["Open Inbox", "Open Outbox"] { menu.item(withTitle: title)?.isHidden = remote }
        menu.item(withTitle: "Start")?.isEnabled = state == "stopped"
        menu.item(withTitle: "Shut Down")?.isEnabled = state == "running" || state == "starting"
        menu.item(withTitle: "Take Snapshot Now")?.isEnabled = state == "running" || state == "stopped"
        goBack.removeAllItems()
        // the list as last heard (asking the keeper here held the whole app up while the menu
        // opened); asked again now for next time
        let list = snapList
        loadSnapshots()
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let show = DateFormatter()
        show.dateFormat = "EEE d MMM, HH:mm"
        for s in list {
            guard let name = s["name"] as? String else { continue }
            let at = (s["at"] as? String).flatMap { iso.date(from: $0) }
            let item = NSMenuItem(title: at.map(show.string(from:)) ?? name, action: #selector(rollBack(_:)), keyEquivalent: "")
            item.representedObject = name
            item.isEnabled = state == "running" || state == "stopped"
            goBack.addItem(item)
        }
        menu.item(withTitle: "Go Back To")?.isEnabled = !list.isEmpty
    }

    private var snapList: [[String: Any]] = []
    private func loadSnapshots() {
        keeper("GET", "api/snapshots", timeout: 5) { [weak self] json in
            if let list = json as? [[String: Any]] { self?.snapList = list }
        }
    }

    @objc private func startComputer() { keeper("POST", "api/computer/start", timeout: 300) }
    @objc private func stopComputer() { keeper("POST", "api/computer/stop", timeout: 300) }
    @objc private func takeSnapshot() { keeper("POST", "api/snapshots/take", timeout: 300) { [weak self] _ in self?.loadSnapshots() } }
    @objc private func openInbox() { openBox("Inbox") }
    @objc private func openOutbox() { openBox("Outbox") }

    private func openBox(_ name: String) {
        let dir = env["GLASS_HOUSE_BOXES"] ?? home + "/Glass House"
        try? FileManager.default.createDirectory(atPath: dir + "/" + name, withIntermediateDirectories: true)
        NSWorkspace.shared.open(URL(fileURLWithPath: dir + "/" + name))
    }

    @objc private func rollBack(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        let alert = NSAlert()
        alert.messageText = "Go back to \(sender.title)?"
        alert.informativeText = "Its computer restarts as it was then. How it is now is kept as a snapshot, so you can come back."
        alert.addButton(withTitle: "Go Back")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        keeper("POST", "api/snapshots/rollback", ["name": name], timeout: 600)
    }

    /// A one-time code for the phone app (vm/door.mjs). It is not the token: it works once, for
    /// five minutes, and the phone trades it for the token itself.
    @objc private func pairPhone() {
        keeper("POST", "api/pair") { json in
            let alert = NSAlert()
            if let code = (json as? [String: Any])?["code"] as? String {
                alert.messageText = String(code.prefix(3)) + " " + String(code.suffix(3))
                alert.informativeText = "Type this in Glass House on your phone. It works once, for five minutes."
            } else {
                alert.messageText = "No code"
                alert.informativeText = "The keeper did not answer. Try Reload, then again."
            }
            alert.addButton(withTitle: "Done")
            alert.runModal()
        }
    }

    /// Settings live in the chat page (the same sheet the phone opens), so the menu only asks it to open.
    @objc private func openSettings() {
        window.makeKeyAndOrderFront(nil)
        chat.web.evaluateJavaScript("window.glassHouseSettings && window.glassHouseSettings()") { _, error in
            if let error = error { debug("settings: \(error.localizedDescription)") }
        }
    }

    @objc private func reload() {
        keeperAnswers { up in
            if !up { startKeeper() }
            self.screen.reload()
            self.chat.reload()
        }
    }

    /// Saves what the window shows (both sides) as a PNG, from each page's own snapshot.
    private func snapshot(to path: String) {
        let bounds = split.bounds
        screen.web.takeSnapshot(with: nil) { left, _ in
            self.chat.web.takeSnapshot(with: nil) { right, error in
                let out = NSImage(size: bounds.size)
                out.lockFocus()
                (self.window.backgroundColor ?? .white).setFill()
                bounds.fill()
                // frames in the split's own coordinates (flipped: y grows down)
                for (image, view) in [(left, self.screen.web), (right, self.chat.web)] {
                    guard let image = image else { continue }
                    let f = view.convert(view.bounds, to: self.split)
                    image.draw(in: NSRect(x: f.minX, y: bounds.height - f.maxY, width: f.width, height: f.height))
                }
                if let rep = self.strip.bitmapImageRepForCachingDisplay(in: self.strip.bounds) {
                    self.strip.cacheDisplay(in: self.strip.bounds, to: rep)
                    let f = self.strip.convert(self.strip.bounds, to: self.split)
                    rep.draw(in: NSRect(x: f.minX, y: bounds.height - f.maxY, width: f.width, height: f.height))
                }
                out.unlockFocus()
                guard let tiff = out.tiffRepresentation, let bmp = NSBitmapImageRep(data: tiff),
                      let png = bmp.representation(using: .png, properties: [:]) else { return }
                try? png.write(to: URL(fileURLWithPath: path))
                debug("snapshot saved to \(path)")
            }
        }
    }

    /// A navy glass tile with a lighter pane, drawn here so the app needs no icon file.
    private static func icon() -> NSImage {
        let image = NSImage(size: NSSize(width: 256, height: 256))
        image.lockFocus()
        let tile = NSRect(x: 22, y: 22, width: 212, height: 212)
        NSColor(calibratedRed: 0.114, green: 0.208, blue: 0.341, alpha: 1).setFill()
        NSBezierPath(roundedRect: tile, xRadius: 46, yRadius: 46).fill()
        NSColor(calibratedWhite: 1, alpha: 0.22).setFill()
        NSBezierPath(roundedRect: NSRect(x: 58, y: 58, width: 88, height: 140), xRadius: 14, yRadius: 14).fill()
        NSColor(calibratedWhite: 1, alpha: 0.9).setFill()
        NSBezierPath(roundedRect: NSRect(x: 156, y: 58, width: 42, height: 140), xRadius: 12, yRadius: 12).fill()
        image.unlockFocus()
        return image
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
