// The screen helper: a small app inside its computer that lets the house see the screen and use
// the pointer, the keys and the accessibility tree. It is an app (not a command under the house's
// launchd job) because macOS ties Screen Recording and Accessibility to an app's identity and
// signature; signed the same way every time, the permissions Anoop gave it once stay.
//
// The house talks to it on a Unix socket in ~/House (never a network port): one JSON line in, one
// JSON line out, one request at a time, so two actions never interleave.
//
// Input, the key tables, text entry and the accessibility walk are borrowed from Pet's
// dsh-plugin-voice-pet/native/helpers/cua-native.swift (Anoop's own project), cut down to what
// Glass House needs.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit
import Vision

let DEBUG = ProcessInfo.processInfo.environment["GLASS_HOUSE_DEBUG"] != nil
func log(_ s: String) {
    let f = ISO8601DateFormatter()
    FileHandle.standardOutput.write("\(f.string(from: Date())) \(s)\n".data(using: .utf8)!)
}

struct Fail: Error { let message: String }

// ---------------------------------------------------------------- state of the session

func screenLocked() -> Bool {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return (d["CGSSessionScreenIsLocked"] as? Bool) ?? ((d["CGSSessionScreenIsLocked"] as? Int) == 1)
}

// The app in front, asked of the accessibility system each time. NSWorkspace's frontmostApplication
// is only brought up to date by the main run loop, which this helper's socket loop never turns, so
// it went stale: it said Terminal while Safari was in front (24 Nov, Stage 18).
func frontApp() -> NSRunningApplication? {
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute as CFString, &v) == .success,
       let el = v, CFGetTypeID(el) == AXUIElementGetTypeID() {
        var pid: pid_t = 0
        if AXUIElementGetPid(el as! AXUIElement, &pid) == .success, let app = NSRunningApplication(processIdentifier: pid) { return app }
    }
    return NSWorkspace.shared.frontmostApplication
}

func frontmost() -> [String: Any] {
    guard let app = frontApp() else { return [:] }
    var out: [String: Any] = ["app": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? ""]
    let el = AXUIElementCreateApplication(app.processIdentifier)
    if let w = copyValue(el, kAXFocusedWindowAttribute as CFString), CFGetTypeID(w) == AXUIElementGetTypeID() {
        out["window"] = axText(w as! AXUIElement, kAXTitleAttribute as CFString)
    }
    return out
}


// Who has the screen. pi's looks and actions (and a watch's) come through here; the house's own
// work windows (Stage 18) are brought forward only when the screen has been quiet for a while,
// and if pi then acts on what it last saw, the app it saw is put back in front first, so a click
// or a keystroke never lands in a window that came up after its look.
var lastUse = Date.distantPast          // pi's last look or action
var lastSeenBundle: String? = nil       // the app in front when pi last looked or acted
var houseRaised: String? = nil          // the app the house brought forward since then
// what pi saw: the app it named in a look (it will act on that app), else the app in front. A
// "where" or "tree" is a use but not a look at what is in front, so it leaves what was seen alone.
func noteUse(_ cmd: String, _ req: [String: Any]) {
    lastUse = Date()
    if cmd == "shot", let a = req["app"] as? String, !a.isEmpty, let app = try? targetApp(a) {
        lastSeenBundle = app.bundleIdentifier
    } else if (cmd == "shot" && req["peek"] as? Bool != true) || actions.contains(cmd) {
        lastSeenBundle = frontApp()?.bundleIdentifier
    }
}
func giveBackScreen() -> String? {
    guard let h = houseRaised, let seen = lastSeenBundle, seen != h,
          frontApp()?.bundleIdentifier == h,
          let app = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == seen }) else { return nil }
    app.activate()
    pause(350)
    houseRaised = nil
    return seen
}
func showApp(_ req: [String: Any]) throws -> [String: Any] {
    let quiet = num(req, "quietMs") ?? 15000
    let idle = Date().timeIntervalSince(lastUse) * 1000
    guard idle >= quiet else { return ["shown": false, "why": "pi used the screen \(Int(idle / 1000)) s ago", "front": frontmost()] }
    let app = try targetApp(req["app"] as? String ?? "com.apple.Terminal")
    if frontApp()?.processIdentifier != app.processIdentifier {
        app.activate()
        houseRaised = app.bundleIdentifier
    }
    return ["shown": true, "front": frontmost()]
}

// The screen everything is on. CGMainDisplayID can keep naming a display that has gone (26 Nov, the
// Studio: after its virtual display was replaced it said display 16, 1x1 pixels, so every click was
// scaled to nothing); then it is the active display at the top left corner.
func mainDisplay() -> CGDirectDisplayID {
    let m = CGMainDisplayID()
    if CGDisplayIsActive(m) != 0, CGDisplayBounds(m).width > 1 { return m }
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var n: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &n)
    let active = ids.prefix(Int(n)).filter { CGDisplayMirrorsDisplay($0) == kCGNullDirectDisplay }
    return active.first(where: { CGDisplayBounds($0).origin == .zero }) ?? active.first ?? m
}
func mainBounds() -> CGRect { CGDisplayBounds(mainDisplay()) }

// ---------------------------------------------------------------- seeing

// Windows the model should not see or act on: our own figure (it ignores clicks and moves all the
// time, which would hide whether an action changed anything) and this helper.
let hiddenBundles: Set<String> = ["com.anoop.glasshouse.figure", "com.anoop.glasshouse.screen"]

func waitAsync<T>(_ body: @escaping () async throws -> T) throws -> T {
    let sem = DispatchSemaphore(value: 0)
    var result: Result<T, Error>!
    Task {
        do { result = .success(try await body()) } catch { result = .failure(error) }
        sem.signal()
    }
    sem.wait()
    return try result.get()
}

// One picture of the screen, or of one app's front window, in points (so its pixels are the
// coordinates clicks use).
func capture(app: String?) throws -> (image: CGImage, frame: CGRect, window: String) {
    try waitAsync {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == mainDisplay() }) ?? content.displays.first
        else { throw Fail(message: "no display") }
        let config = SCStreamConfiguration()
        config.showsCursor = true
        if let app, !app.isEmpty {
            let target = try targetApp(app)
            let wins = content.windows.filter {
                $0.windowLayer == 0 && $0.isOnScreen && $0.frame.width > 40 && $0.frame.height > 40
                    && $0.owningApplication?.processID == target.processIdentifier
            }
            // the app's focused window, as the accessibility tree has it; else its largest
            var focused: CGRect?
            let ax = AXUIElementCreateApplication(target.processIdentifier)
            if let w = copyValue(ax, kAXFocusedWindowAttribute as CFString), CFGetTypeID(w) == AXUIElementGetTypeID() {
                focused = Node(w as! AXUIElement).frame
            }
            let near = { (a: CGRect, b: CGRect) in abs(a.minX - b.minX) < 4 && abs(a.minY - b.minY) < 4 && abs(a.width - b.width) < 4 }
            guard let w = wins.first(where: { f in focused.map { near($0, f.frame) } ?? false })
                ?? wins.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height })
            else { throw Fail(message: "\(target.localizedName ?? app) has no window on screen") }
            config.width = Int(w.frame.width)
            config.height = Int(w.frame.height)
            let win = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: w), configuration: config)
            // drawn in its own place on a screen-sized picture, so positions in it are screen points
            let W = display.width, H = display.height
            let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.setFillColor(CGColor(gray: 0.15, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
            ctx.draw(win, in: CGRect(x: w.frame.minX, y: CGFloat(H) - w.frame.maxY, width: w.frame.width, height: w.frame.height))
            return (ctx.makeImage()!, w.frame, w.title ?? "")
        }
        let hidden = content.windows.filter { hiddenBundles.contains($0.owningApplication?.bundleIdentifier ?? "") }
        let filter = SCContentFilter(display: display, excludingWindows: hidden)
        config.width = display.width
        config.height = display.height
        let img = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return (img, CGRect(x: 0, y: 0, width: display.width, height: display.height), "")
    }
}

func jpeg(_ img: CGImage, maxWidth: Int, quality: Double) -> Data {
    var out = img
    if img.width > maxWidth {
        let h = img.height * maxWidth / img.width
        let ctx = CGContext(data: nil, width: maxWidth, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        ctx.interpolationQuality = .high
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: maxWidth, height: h))
        out = ctx.makeImage()!
    }
    let rep = NSBitmapImageRep(cgImage: out)
    return rep.representation(using: .jpeg, properties: [.compressionFactor: quality]) ?? Data()
}

// A 64x48 grey thumbnail: enough for the house to tell whether an action changed the screen.
func thumb(_ img: CGImage) -> String {
    let w = 64, h = 48
    var px = [UInt8](repeating: 0, count: w * h)
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
    ctx.interpolationQuality = .medium
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    return Data(px).base64EncodedString()
}

// The text on a picture and where each line is, in the picture's points from the top left, read
// on this computer (Vision). For a model that cannot see pictures, this is how it reads the screen.
func ocr(_ img: CGImage, origin: CGPoint) throws -> [[String: Any]] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
    let w = Double(img.width), h = Double(img.height)
    return (req.results ?? []).compactMap { o in
        guard let t = o.topCandidates(1).first, !t.string.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let b = o.boundingBox  // normalised, origin bottom left
        return ["text": t.string, "x": Int(origin.x + (b.midX * w).rounded()), "y": Int(origin.y + ((1 - b.midY) * h).rounded()),
                "w": Int((b.width * w).rounded()), "h": Int((b.height * h).rounded())]
    }
}

// ---------------------------------------------------------------- input (from Pet)

let eventSource = CGEventSource(stateID: .hidSystemState)
func pause(_ ms: Int) { usleep(useconds_t(ms * 1000)) }
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }

func mouseTypes(_ b: CGMouseButton) -> (down: CGEventType, up: CGEventType, drag: CGEventType) {
    switch b {
    case .right: return (.rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case .center: return (.otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
}

func move(_ p: CGPoint) {
    post(CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
}

func click(_ p: CGPoint, button: CGMouseButton, count: Int) {
    let t = mouseTypes(button)
    // move first so hover state settles; some views ignore a click that arrives without a move
    move(p)
    pause(40)
    for i in 1...max(1, count) {
        let d = CGEvent(mouseEventSource: eventSource, mouseType: t.down, mouseCursorPosition: p, mouseButton: button)
        d?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        post(d)
        pause(25)
        let u = CGEvent(mouseEventSource: eventSource, mouseType: t.up, mouseCursorPosition: p, mouseButton: button)
        u?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
        post(u)
        if i < count { pause(60) }
    }
}

func drag(_ a: CGPoint, _ b: CGPoint, ms: Int) {
    let t = mouseTypes(.left)
    move(a)
    pause(40)
    post(CGEvent(mouseEventSource: eventSource, mouseType: t.down, mouseCursorPosition: a, mouseButton: .left))
    let steps = max(8, min(120, ms / 8))
    for s in 1...steps {
        let p = Double(s) / Double(steps)
        // ease in and out: a linear ramp is so fast that drop targets often miss the gesture
        let e = p < 0.5 ? 2 * p * p : 1 - pow(-2 * p + 2, 2) / 2
        let q = CGPoint(x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e)
        post(CGEvent(mouseEventSource: eventSource, mouseType: t.drag, mouseCursorPosition: q, mouseButton: .left))
        pause(max(1, ms / steps))
    }
    post(CGEvent(mouseEventSource: eventSource, mouseType: t.up, mouseCursorPosition: b, mouseButton: .left))
}

func scroll(at p: CGPoint, dy: Int, dx: Int) {
    move(p)
    pause(30)
    // one line at a time, so long scrolls read as a wheel and not one jump
    let n = max(abs(dy), abs(dx))
    for i in 0..<n {
        let y = i < abs(dy) ? (dy > 0 ? -1 : 1) : 0  // positive dy scrolls down
        let x = i < abs(dx) ? (dx > 0 ? -1 : 1) : 0
        let e = CGEvent(scrollWheelEvent2Source: eventSource, units: .line, wheelCount: 2,
                        wheel1: Int32(y), wheel2: Int32(x), wheel3: 0)
        e?.location = p
        post(e)
        pause(12)
    }
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34,
    "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40,
    ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46,
    ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53, "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101,
    "f11": 103, "f10": 109, "f12": 111, "home": 115, "pageup": 116, "forwarddelete": 117,
    "f4": 118, "end": 119, "f2": 120, "pagedown": 121, "f1": 122,
    "left": 123, "right": 124, "down": 125, "up": 126,
]

func flags(_ names: [String]) -> CGEventFlags {
    var f: CGEventFlags = []
    for n in names {
        switch n {
        case "cmd", "command", "meta": f.insert(.maskCommand)
        case "shift": f.insert(.maskShift)
        case "opt", "option", "alt": f.insert(.maskAlternate)
        case "ctrl", "control": f.insert(.maskControl)
        case "fn": f.insert(.maskSecondaryFn)
        default: break
        }
    }
    return f
}

func pressKey(_ code: CGKeyCode, _ f: CGEventFlags) {
    let d = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: true)
    d?.flags = f
    post(d)
    pause(15)
    let u = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false)
    u?.flags = f
    post(u)
}

// "cmd+shift+t", "return", "down"
func pressCombo(_ combo: String) throws {
    var parts = combo.lowercased().split(separator: "+", omittingEmptySubsequences: false).map(String.init)
    if combo.hasSuffix("++") { parts = Array(parts.dropLast(2)) + ["="]; }  // "cmd++" means cmd and "+"
    guard let last = parts.last, !last.isEmpty else { throw Fail(message: "no key in \"\(combo)\"") }
    var f = flags(Array(parts.dropLast()))
    var key = last
    if let shifted = shiftedSymbols[Character(last)], last.count == 1 { key = shifted; f.insert(.maskShift) }
    guard let code = keyCodes[key] else { throw Fail(message: "unknown key \"\(last)\"") }
    pressKey(code, f)
}

// symbols that live on the shifted plane of a US layout, named by their unshifted key
let shiftedSymbols: [Character: String] = [
    "+": "=", "*": "8", "^": "6", "%": "5", "!": "1", "@": "2", "#": "3", "$": "4", "&": "7",
    "(": "9", ")": "0", "_": "-", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",",
    ">": ".", "?": "/", "~": "`",
]

let usLayout: [Character: (CGKeyCode, Bool)] = {
    let rows: [(CGKeyCode, Character?, Character?)] = [
        (0, "a", "A"), (1, "s", "S"), (2, "d", "D"), (3, "f", "F"), (4, "h", "H"),
        (5, "g", "G"), (6, "z", "Z"), (7, "x", "X"), (8, "c", "C"), (9, "v", "V"),
        (11, "b", "B"), (12, "q", "Q"), (13, "w", "W"), (14, "e", "E"), (15, "r", "R"),
        (16, "y", "Y"), (17, "t", "T"), (18, "1", "!"), (19, "2", "@"), (20, "3", "#"),
        (21, "4", "$"), (22, "6", "^"), (23, "5", "%"), (24, "=", "+"), (25, "9", "("),
        (26, "7", "&"), (27, "-", "_"), (28, "8", "*"), (29, "0", ")"), (30, "]", "}"),
        (31, "o", "O"), (32, "u", "U"), (33, "[", "{"), (34, "i", "I"), (35, "p", "P"),
        (37, "l", "L"), (38, "j", "J"), (39, "'", "\""), (40, "k", "K"), (41, ";", ":"),
        (42, "\\", "|"), (43, ",", "<"), (44, "/", "?"), (45, "n", "N"), (46, "m", "M"),
        (47, ".", ">"), (48, "\t", nil), (49, " ", nil), (50, "`", "~"), (36, "\n", nil),
    ]
    var m: [Character: (CGKeyCode, Bool)] = [:]
    for (c, a, b) in rows {
        if let a { m[a] = (c, false) }
        if let b { m[b] = (c, true) }
    }
    return m
}()

// Real key events when every character is on the US layout (an event carrying only a Unicode
// string is dropped by some apps); otherwise the pasteboard and cmd+V, then the old pasteboard back.
func typeText(_ text: String) -> String {
    let plan = text.compactMap { usLayout[$0] }
    if plan.count == text.count {
        for (c, s) in plan {
            pressKey(c, s ? .maskShift : [])
            pause(8)
        }
        return "keys"
    }
    let pb = NSPasteboard.general
    let saved = (pb.pasteboardItems ?? []).map { item in
        item.types.reduce(into: [NSPasteboard.PasteboardType: Data]()) { $0[$1] = item.data(forType: $1) }
    }
    pb.clearContents()
    pb.setString(text, forType: .string)
    pause(60)
    pressKey(9, .maskCommand)
    pause(200)
    pb.clearContents()
    if !saved.isEmpty {
        pb.writeObjects(saved.map { e in
            let i = NSPasteboardItem()
            for (t, d) in e { i.setData(d, forType: t) }
            return i
        })
    }
    return "paste"
}

// ---------------------------------------------------------------- accessibility (from Pet)

func copyValue(_ e: AXUIElement, _ name: CFString) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name, &v) == .success ? v : nil
}
func axText(_ e: AXUIElement, _ name: CFString) -> String {
    guard let v = copyValue(e, name) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}

struct Node {
    static let names: [String] = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
        kAXValueAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute,
        kAXFocusedAttribute, kAXChildrenAttribute, kAXTitleUIElementAttribute, kAXPlaceholderValueAttribute,
    ]
    let element: AXUIElement
    var values: [String: CFTypeRef] = [:]
    init(_ e: AXUIElement) {
        element = e
        var fetched: CFArray?
        // every attribute in one round trip: asked one at a time, big trees took seconds
        if AXUIElementCopyMultipleAttributeValues(e, Node.names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &fetched) == .success,
           let a = fetched as? [AnyObject], a.count == Node.names.count {
            for (i, v) in a.enumerated() {
                if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { continue }
                values[Node.names[i]] = v
            }
        }
    }
    func text(_ n: String) -> String {
        guard let v = values[n] else { return "" }
        if let s = v as? String { return s }
        if let x = v as? NSNumber { return x.stringValue }
        return ""
    }
    var role: String { text(kAXRoleAttribute) }
    var frame: CGRect? {
        guard let pv = values[kAXPositionAttribute], let sv = values[kAXSizeAttribute],
              CFGetTypeID(pv) == AXValueGetTypeID(), CFGetTypeID(sv) == AXValueGetTypeID() else { return nil }
        var p = CGPoint.zero, s = CGSize.zero
        guard AXValueGetValue(pv as! AXValue, .cgPoint, &p), AXValueGetValue(sv as! AXValue, .cgSize, &s) else { return nil }
        return CGRect(origin: p, size: s)
    }
    var children: [AXUIElement] { (values[kAXChildrenAttribute] as? [AXUIElement]) ?? [] }
    // what a person would call it: its title, description, label or placeholder
    var name: String {
        for n in [kAXTitleAttribute, kAXDescriptionAttribute] { let t = text(n); if !t.isEmpty { return t } }
        if let l = values[kAXTitleUIElementAttribute], CFGetTypeID(l) == AXUIElementGetTypeID() {
            let t = axText(l as! AXUIElement, kAXValueAttribute as CFString)
            if !t.isEmpty { return t }
        }
        return text(kAXPlaceholderValueAttribute)
    }
}

let actionable: Set<String> = [
    "AXButton", "AXTextField", "AXTextArea", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXCheckBox",
    "AXRadioButton", "AXPopUpButton", "AXSearchField", "AXComboBox", "AXMenuButton", "AXTab",
    "AXDisclosureTriangle", "AXSlider", "AXCell", "AXRow", "AXDockItem", "AXImage",
]
let takesText: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]

func targetApp(_ requested: String?) throws -> NSRunningApplication {
    guard let r = requested, !r.isEmpty else {
        guard let a = frontApp() else { throw Fail(message: "no app is in front") }
        return a
    }
    if let a = NSWorkspace.shared.runningApplications.first(where: {
        $0.bundleIdentifier == r || ($0.localizedName ?? "").localizedCaseInsensitiveCompare(r) == .orderedSame
    }) { return a }
    if let a = NSWorkspace.shared.runningApplications.first(where: { ($0.localizedName ?? "").localizedCaseInsensitiveContains(r) }) { return a }
    throw Fail(message: "no running app called \"\(r)\"")
}

struct Found { let node: Node; let depth: Int; let frame: CGRect? }

// Walk an app's tree breadth first. The Dock is included when asked for by name ("Dock").
func walk(_ app: NSRunningApplication, maxElements: Int = 5000, maxDepth: Int = 45, visit: (Found) -> Bool) {
    var queue: [(AXUIElement, Int)] = [(AXUIElementCreateApplication(app.processIdentifier), 0)]
    var i = 0
    while i < queue.count, i < maxElements {
        let (e, d) = queue[i]
        i += 1
        let n = Node(e)
        if n.role == "AXSecureTextField" || n.text(kAXSubroleAttribute) == "AXSecureTextField" { continue }  // never read a password
        if !visit(Found(node: n, depth: d, frame: n.frame)) { return }
        if d < maxDepth { for c in n.children { queue.append((c, d + 1)) } }
    }
}

func onScreen(_ f: CGRect?) -> Bool {
    guard let f, f.width > 1, f.height > 1 else { return false }
    return f.intersects(mainBounds())
}

func readTree(_ appName: String?, limit: Int) throws -> [String: Any] {
    let app = try targetApp(appName)
    var elements: [[String: Any]] = []
    var texts: [[String: Any]] = []
    var seenText = Set<String>()
    var truncated = false
    walk(app) { f in
        let n = f.node
        let r = n.role
        if r == "AXStaticText" || r == "AXHeading" {
            let v = r == "AXHeading" ? (n.name.isEmpty ? n.text(kAXValueAttribute) : n.name) : n.text(kAXValueAttribute)
            let t = v.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty, onScreen(f.frame) || r == "AXHeading" {
                let key = "\(r)|\(t)"
                if !seenText.contains(key) {
                    seenText.insert(key)
                    if texts.count < limit * 2 {
                        var x: [String: Any] = ["role": r, "text": String(t.prefix(500))]
                        if let fr = f.frame { x["x"] = Int(fr.midX); x["y"] = Int(fr.midY) }
                        texts.append(x)
                    } else { truncated = true }
                }
            }
        }
        if actionable.contains(r), onScreen(f.frame) {
            if elements.count < limit {
                let fr = f.frame!
                var x: [String: Any] = ["role": r, "name": String(n.name.prefix(200)),
                                        "x": Int(fr.midX), "y": Int(fr.midY), "w": Int(fr.width), "h": Int(fr.height)]
                let v = n.text(kAXValueAttribute)
                if !v.isEmpty, r != "AXStaticText" { x["value"] = String(v.prefix(300)) }
                if (n.values[kAXEnabledAttribute] as? NSNumber)?.boolValue == false { x["enabled"] = false }
                if (n.values[kAXFocusedAttribute] as? NSNumber)?.boolValue == true { x["focused"] = true }
                elements.append(x)
            } else { truncated = true }
        }
        return true
    }
    return ["app": app.localizedName ?? "", "elements": elements, "texts": texts, "truncated": truncated,
            "trusted": AXIsProcessTrusted()]
}

// ---------------------------------------------------------------- where an action would land
// For the house's act-as-Anoop check (house/actgate.mjs): the address of the web page in front, the
// element under a point (with the elements around it), and the element that has the keyboard focus.

// The page's address: the AXURL of the web area in the front window (any browser built on WebKit
// or Chromium exposes it). nil when the front app shows no web page.
func webURL(_ app: NSRunningApplication) -> String? {
    let el = AXUIElementCreateApplication(app.processIdentifier)
    guard let w = copyValue(el, kAXFocusedWindowAttribute as CFString), CFGetTypeID(w) == AXUIElementGetTypeID() else { return nil }
    var queue: [(AXUIElement, Int)] = [(w as! AXUIElement, 0)]
    var i = 0
    while i < queue.count, i < 600 {
        let (e, d) = queue[i]
        i += 1
        if axText(e, kAXRoleAttribute as CFString) == "AXWebArea" {
            if let u = copyValue(e, "AXURL" as CFString), CFGetTypeID(u) == CFURLGetTypeID() { return (u as! URL).absoluteString }
            continue
        }
        if d < 14, let kids = copyValue(e, kAXChildrenAttribute as CFString) as? [AXUIElement] { for c in kids { queue.append((c, d + 1)) } }
    }
    return nil
}

func describe(_ e: AXUIElement) -> [String: Any] {
    let n = Node(e)
    let secure = n.role == "AXSecureTextField" || n.text(kAXSubroleAttribute) == "AXSecureTextField"
    var x: [String: Any] = ["role": n.role, "name": String(n.name.prefix(200))]
    let v = n.text(kAXValueAttribute)
    if !v.isEmpty, !secure { x["value"] = String(v.prefix(300)) }  // never read a password
    if let f = n.frame { x["x"] = Int(f.midX); x["y"] = Int(f.midY); x["w"] = Int(f.width); x["h"] = Int(f.height) }
    return x
}
// up to 8 elements around it, nearest first: "Button \"Reply\"", "Group \"Compose\""...
func around(_ e: AXUIElement) -> [String] {
    var out: [String] = []
    var cur = e
    for _ in 0..<8 {
        guard let p = copyValue(cur, kAXParentAttribute as CFString), CFGetTypeID(p) == AXUIElementGetTypeID() else { break }
        cur = p as! AXUIElement
        let n = Node(cur)
        let name = n.name.trimmingCharacters(in: .whitespacesAndNewlines)
        out.append("\(n.role.replacingOccurrences(of: "AX", with: ""))\(name.isEmpty ? "" : " \"\(name.prefix(80))\"")")
    }
    return out
}
func elementAt(_ p: CGPoint) -> [String: Any]? {
    var e: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &e) == .success, let e else { return nil }
    var out = describe(e)
    out["inside"] = around(e)
    return out
}
func focusedElement() -> [String: Any]? {
    guard let f = copyValue(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString), CFGetTypeID(f) == AXUIElementGetTypeID() else { return nil }
    var out = describe(f as! AXUIElement)
    out["inside"] = around(f as! AXUIElement)
    return out
}

func norm(_ s: String) -> String { s.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) }

// Press the element called `name` (exact name first, then one that contains it); with text, put
// the text in it instead. Pressing goes through AXPress, and through a click on its middle if the
// element has no press action.
func useElement(_ appName: String?, name: String, role: String?, text: String?) throws -> [String: Any] {
    let app = try targetApp(appName)
    let want = norm(name)
    var exact: [Found] = [], partial: [Found] = []
    walk(app) { f in
        let r = f.node.role
        if let role, !role.isEmpty, norm(r) != norm(role), norm(r) != "ax" + norm(role) { return true }
        if role == nil || role!.isEmpty, !actionable.contains(r) { return true }
        if text != nil, !takesText.contains(r) { return true }
        let n = norm(f.node.name), v = norm(f.node.text(kAXValueAttribute))
        if n == want || (n.isEmpty && v == want) { exact.append(f) }
        else if n.contains(want) { partial.append(f) }
        return exact.count < 20
    }
    let pool = exact.isEmpty ? partial : exact
    // on screen before off screen; then the shallowest
    let sorted = pool.sorted { (onScreen($0.frame) ? 0 : 1, $0.depth) < (onScreen($1.frame) ? 0 : 1, $1.depth) }
    guard let hit = sorted.first else {
        throw Fail(message: "nothing in \(app.localizedName ?? "the app") is called \"\(name)\"\(text != nil ? " that takes text" : "")")
    }
    let e = hit.node.element
    var out: [String: Any] = ["role": hit.node.role, "name": hit.node.name, "matches": pool.count]
    if let fr = hit.frame { out["x"] = Int(fr.midX); out["y"] = Int(fr.midY) }
    if let text {
        AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let set = AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, text as CFString)
        if set == .success, axText(e, kAXValueAttribute as CFString) == text {
            out["how"] = "set"
        } else {
            if let fr = hit.frame { click(CGPoint(x: fr.midX, y: fr.midY), button: .left, count: 1); pause(100) }
            pressKey(0, .maskCommand)  // select what is there, so the text replaces it
            pause(50)
            out["how"] = typeText(text)
        }
        return out
    }
    if AXUIElementPerformAction(e, kAXPressAction as CFString) == .success {
        out["how"] = "press"
    } else if let fr = hit.frame, onScreen(fr) {
        click(CGPoint(x: fr.midX, y: fr.midY), button: .left, count: 1)
        out["how"] = "click"
    } else {
        throw Fail(message: "\"\(name)\" can't be pressed and is not on screen")
    }
    return out
}

// ---------------------------------------------------------------- the house's own windows (Stage 18)
// The Terminals the house opens for its work get fixed places, are raised without taking the
// keyboard from whatever app is in front (no activate), and are closed when their run is over.
func appWindows(_ appName: String?) throws -> (NSRunningApplication, [AXUIElement]) {
    let app = try targetApp(appName ?? "com.apple.Terminal")
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    let wins = (copyValue(ax, kAXWindowsAttribute as CFString) as? [AXUIElement]) ?? []
    return (app, wins)
}
func windowFrame(_ w: AXUIElement) -> [String: Int] {
    var p = CGPoint.zero, z = CGSize.zero
    if let v = copyValue(w, kAXPositionAttribute as CFString) { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
    if let v = copyValue(w, kAXSizeAttribute as CFString) { AXValueGetValue(v as! AXValue, .cgSize, &z) }
    return ["x": Int(p.x), "y": Int(p.y), "width": Int(z.width), "height": Int(z.height)]
}
func listWindows(_ appName: String?) throws -> [String: Any] {
    let (_, wins) = try appWindows(appName)
    return ["windows": wins.map { ["title": axText($0, kAXTitleAttribute as CFString), "document": axText($0, kAXDocumentAttribute as CFString), "frame": windowFrame($0)] }, "front": frontmost()]
}
func findWindow(_ appName: String?, _ title: String) throws -> AXUIElement {
    let (_, wins) = try appWindows(appName)
    // by its title, or by its document (a Terminal window opened from a .command file names it)
    guard let w = wins.first(where: { axText($0, kAXTitleAttribute as CFString).localizedCaseInsensitiveContains(title) })
        ?? wins.first(where: { axText($0, kAXDocumentAttribute as CFString).removingPercentEncoding?.localizedCaseInsensitiveContains(title) == true }) else {
        throw Fail(message: "no window with \"\(title)\" in its title")
    }
    return w
}
func placeWindow(_ req: [String: Any]) throws -> [String: Any] {
    guard let title = req["title"] as? String, !title.isEmpty else { throw Fail(message: "needs title") }
    let w = try findWindow(req["app"] as? String, title)
    if let x = num(req, "x"), let y = num(req, "y") {
        var p = CGPoint(x: x, y: y)
        if let v = AXValueCreate(.cgPoint, &p) { AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, v) }
    }
    if let wd = num(req, "width"), let ht = num(req, "height") {
        var z = CGSize(width: wd, height: ht)
        if let v = AXValueCreate(.cgSize, &z) { AXUIElementSetAttributeValue(w, kAXSizeAttribute as CFString, v) }
    }
    if req["raise"] as? Bool != false { AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
    return ["frame": windowFrame(w), "front": frontmost()]
}
// The whole text a window shows (a Terminal's scrollback), for checking it against a log.
func windowText(_ req: [String: Any]) throws -> [String: Any] {
    guard let title = req["title"] as? String, !title.isEmpty else { throw Fail(message: "needs title") }
    let w = try findWindow(req["app"] as? String, title)
    var queue: [(AXUIElement, Int)] = [(w, 0)]
    var seen = 0
    while !queue.isEmpty, seen < 500 {
        let (e, d) = queue.removeFirst()
        seen += 1
        if axText(e, kAXRoleAttribute as CFString) == "AXTextArea" {
            let t = axText(e, kAXValueAttribute as CFString)
            let n = Int(num(req, "last") ?? 30000)
            return ["text": String(t.suffix(n)), "length": t.count, "front": frontmost()]
        }
        if d < 10 { for k in (copyValue(e, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? [] { queue.append((k, d + 1)) } }
    }
    throw Fail(message: "no text in that window")
}
func closeWindow(_ req: [String: Any]) throws -> [String: Any] {
    var w: AXUIElement
    if let i = num(req, "index") {
        // by its place in the windows list (the house tidies duplicates this way)
        let (_, wins) = try appWindows(req["app"] as? String)
        guard Int(i) >= 0, Int(i) < wins.count else { throw Fail(message: "no window \(Int(i))") }
        w = wins[Int(i)]
    } else {
        guard let title = req["title"] as? String, !title.isEmpty else { throw Fail(message: "needs title or index") }
        w = try findWindow(req["app"] as? String, title)
    }
    guard let b = copyValue(w, kAXCloseButtonAttribute as CFString) else { throw Fail(message: "the window has no close button") }
    AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString)
    return ["front": frontmost()]
}

// A menu item of an app, by its path ("File", "Close Tab"), pressed without bringing the app
// forward: the house closes the Safari tabs it opened for a research run this way.
func pressMenu(_ req: [String: Any]) throws -> [String: Any] {
    guard let path = req["path"] as? [String], !path.isEmpty else { throw Fail(message: "needs path") }
    let app = try targetApp(req["app"] as? String)
    var el: AXUIElement = AXUIElementCreateApplication(app.processIdentifier)
    guard let bar = copyValue(el, kAXMenuBarAttribute as CFString) else { throw Fail(message: "no menu bar") }
    el = bar as! AXUIElement
    for (i, name) in path.enumerated() {
        var kids = (copyValue(el, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? []
        // under a menu bar item or menu item, the items are inside its AXMenu
        if i > 0, kids.count == 1, axText(kids[0], kAXRoleAttribute as CFString) == "AXMenu" {
            kids = (copyValue(kids[0], kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? []
        }
        guard let next = kids.first(where: { norm(axText($0, kAXTitleAttribute as CFString)) == norm(name) }) else {
            throw Fail(message: "no menu item \"\(name)\"")
        }
        el = next
    }
    // a background app's menus are validated only when shown, so "enabled" may be stale: press anyway
    let r = AXUIElementPerformAction(el, kAXPressAction as CFString)
    return ["pressed": r == .success, "code": Int(r.rawValue), "front": frontmost()]
}

// The address in a browser's main window (Safari's smart search field) and its selected tab.
func browserAddress(_ req: [String: Any]) throws -> [String: Any] {
    let app = try targetApp(req["app"] as? String ?? "com.apple.Safari")
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    guard let w = copyValue(ax, kAXMainWindowAttribute as CFString) else { return ["url": "", "front": frontmost()] }
    var url = ""
    var queue: [(AXUIElement, Int)] = [(w as! AXUIElement, 0)]
    var seen = 0
    while !queue.isEmpty, seen < 800, url.isEmpty {
        let (e, d) = queue.removeFirst()
        seen += 1
        let role = axText(e, kAXRoleAttribute as CFString)
        if role == "AXTextField", axText(e, kAXDescriptionAttribute as CFString).localizedCaseInsensitiveContains("search") {
            url = axText(e, kAXValueAttribute as CFString)
            break
        }
        if d < 12 { for k in (copyValue(e, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? [] { queue.append((k, d + 1)) } }
    }
    return ["url": url, "window": axText(w as! AXUIElement, kAXTitleAttribute as CFString), "front": frontmost()]
}

// Close the selected tab of a browser's main window if it shows `url` (the tab the house opened),
// with the tab's own close button, so the app is never brought forward.
func closeTab(_ req: [String: Any]) throws -> [String: Any] {
    let app = try targetApp(req["app"] as? String ?? "com.apple.Safari")
    let want = (req["url"] as? String ?? "").lowercased()
    let now = (try browserAddress(req)["url"] as? String ?? "").lowercased()
    func bare(_ u: String) -> String { u.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "").replacingOccurrences(of: "www.", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
    guard !want.isEmpty, bare(now).hasPrefix(String(bare(want).prefix(40))) || bare(want).hasPrefix(String(bare(now).prefix(40))) else {
        return ["closed": false, "why": "its tab is not the one in front (\(now))", "front": frontmost()]
    }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    guard let w = copyValue(ax, kAXMainWindowAttribute as CFString) else { return ["closed": false, "why": "no window"] }
    var queue: [(AXUIElement, Int)] = [(w as! AXUIElement, 0)]
    var seen = 0
    var tab: AXUIElement? = nil
    while !queue.isEmpty, seen < 1500 {
        let (e, d) = queue.removeFirst()
        seen += 1
        if axText(e, kAXRoleAttribute as CFString) == "AXRadioButton", axText(e, kAXValueAttribute as CFString) == "1",
           axText(e, kAXSubroleAttribute as CFString) == "AXTabButton" || true {
            // the selected tab in the tab bar (the radio buttons there are the tabs)
            var p = CGPoint.zero
            if let v = copyValue(e, kAXPositionAttribute as CFString) { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
            if p.y > 80 && p.y < 140 { tab = e; break }
        }
        if d < 14 { for k in (copyValue(e, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? [] { queue.append((k, d + 1)) } }
    }
    guard let t = tab else { return ["closed": false, "why": "no selected tab found"] }
    let kids = (copyValue(t, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? []
    let info = kids.map { "\(axText($0, kAXRoleAttribute as CFString)):\(axText($0, kAXDescriptionAttribute as CFString)):\(axText($0, kAXSubroleAttribute as CFString))" }
    if let b = kids.first(where: { axText($0, kAXRoleAttribute as CFString) == "AXButton" }) {
        let r = AXUIElementPerformAction(b, kAXPressAction as CFString)
        return ["closed": r == .success, "kids": info, "front": frontmost()]
    }
    var names: CFArray?
    AXUIElementCopyActionNames(t, &names)
    // Safari's tab carries its own "close tab" action
    if let a = ((names as? [String]) ?? []).first(where: { $0.lowercased().contains("close tab") }) {
        let r = AXUIElementPerformAction(t, a as CFString)
        return ["closed": r == .success, "front": frontmost()]
    }
    return ["closed": false, "why": "the tab has no close button", "kids": info, "actions": (names as? [String]) ?? [], "front": frontmost()]
}

// ---------------------------------------------------------------- requests

func num(_ p: [String: Any], _ k: String) -> Double? {
    if let v = p[k] as? NSNumber { return v.doubleValue }
    if let v = p[k] as? String { return Double(v) }
    return nil
}
func point(_ p: [String: Any], _ xk: String = "x", _ yk: String = "y") throws -> CGPoint {
    guard let x = num(p, xk), let y = num(p, yk) else { throw Fail(message: "needs \(xk) and \(yk)") }
    let pt = CGPoint(x: x, y: y)
    guard mainBounds().insetBy(dx: -1, dy: -1).contains(pt) else {
        throw Fail(message: "(\(Int(x)), \(Int(y))) is off the screen, which is \(Int(mainBounds().width))x\(Int(mainBounds().height))")
    }
    return pt
}

let actions: Set<String> = ["click", "drag", "scroll", "type", "key", "use", "move"]

func handle(_ req: [String: Any]) throws -> [String: Any] {
    let cmd = req["cmd"] as? String ?? ""
    if actions.contains(cmd), screenLocked() { throw Fail(message: "the screen is locked; nothing was done") }
    // pi's (or a watch's) own use: put back the app it last saw before acting, then note the use
    var gaveBack: String? = nil
    let house = req["house"] as? Bool == true
    if actions.contains(cmd), !house { gaveBack = giveBackScreen() }
    defer { if !house, actions.contains(cmd) || cmd == "shot" || cmd == "tree" || cmd == "where" { noteUse(cmd, req) } }
    if let g = gaveBack { log("gave the screen back to \(g) before \(cmd)") }
    switch cmd {
    case "info":
        let b = mainBounds()
        return ["screen": ["width": Int(b.width), "height": Int(b.height)], "front": frontmost(),
                "screenRecording": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(),
                "locked": screenLocked(), "pid": Int(getpid())]
    case "shot":
        let app = req["app"] as? String
        let (img, frame, title) = try capture(app: app)
        let maxW = Int(num(req, "maxWidth") ?? 1600)
        let q = num(req, "quality") ?? 0.75
        var out: [String: Any] = ["jpeg": jpeg(img, maxWidth: maxW, quality: q).base64EncodedString(),
                                  "width": img.width, "height": img.height,
                                  "frame": ["x": Int(frame.minX), "y": Int(frame.minY), "width": Int(frame.width), "height": Int(frame.height)],
                                  "thumb": thumb(img), "front": frontmost()]
        if !title.isEmpty { out["window"] = title }
        if req["ocr"] as? Bool == true { out["text"] = try ocr(img, origin: frame.origin) }
        if let s = num(req, "small") { out["small"] = jpeg(img, maxWidth: Int(s), quality: 0.6).base64EncodedString() }
        return out
    case "move":
        move(try point(req))
    case "click":
        let b: CGMouseButton = (req["button"] as? String) == "right" ? .right : (req["button"] as? String) == "middle" ? .center : .left
        click(try point(req), button: b, count: Int(num(req, "count") ?? 1))
    case "drag":
        drag(try point(req, "x", "y"), try point(req, "toX", "toY"), ms: Int(num(req, "ms") ?? 400))
    case "scroll":
        let b = mainBounds()
        let p = (num(req, "x") != nil) ? try point(req) : CGPoint(x: b.midX, y: b.midY)
        scroll(at: p, dy: Int(num(req, "down") ?? 0), dx: Int(num(req, "right") ?? 0))
    case "type":
        guard let t = req["text"] as? String else { throw Fail(message: "needs text") }
        return ["how": typeText(t), "front": frontmost()]
    case "key":
        guard let k = req["keys"] as? String else { throw Fail(message: "needs keys") }
        for combo in k.split(separator: " ") { try pressCombo(String(combo)); pause(40) }
    case "where":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        var out: [String: Any] = ["front": frontmost()]
        if let a = frontApp(), let u = webURL(a) { out["url"] = u }
        if let x = num(req, "x"), let y = num(req, "y"), let at = elementAt(CGPoint(x: x, y: y)) { out["at"] = at }
        if let f = focusedElement() { out["focused"] = f }
        return out
    case "tree":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try readTree(req["app"] as? String, limit: Int(num(req, "limit") ?? 150))
    case "use":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        guard let name = req["name"] as? String, !name.isEmpty else { throw Fail(message: "needs name") }
        var out = try useElement(req["app"] as? String, name: name, role: req["role"] as? String, text: req["text"] as? String)
        out["front"] = frontmost()
        return out
    case "show":
        return try showApp(req)
    case "idle":
        return ["idleMs": Int(Date().timeIntervalSince(lastUse) * 1000), "front": frontmost()]
    case "menu":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try pressMenu(req)
    case "text":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try windowText(req)
    case "closeTab":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try closeTab(req)
    case "address":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try browserAddress(req)
    case "windows":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try listWindows(req["app"] as? String)
    case "place":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try placeWindow(req)
    case "close":
        guard AXIsProcessTrusted() else { throw Fail(message: "the helper has no Accessibility permission yet") }
        return try closeWindow(req)
    default:
        throw Fail(message: "unknown command \"\(cmd)\"")
    }
    return ["front": frontmost()]
}

// ---------------------------------------------------------------- the socket

func serve(path: String) {
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8CString)
    withUnsafeMutableBytes(of: &addr.sun_path) { buf in
        for (i, b) in bytes.prefix(buf.count - 1).enumerated() { buf[i] = UInt8(bitPattern: b) }
    }
    let ok = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard ok == 0 else { log("bind \(path) failed: \(errno)"); exit(1) }
    chmod(path, 0o600)  // only this user
    listen(fd, 8)
    log("listening on \(path)")
    while true {
        let c = accept(fd, nil, nil)
        if c < 0 { continue }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(c, &buf, buf.count)
            if n <= 0 { break }
            data.append(buf, count: n)
            if buf[n - 1] == 10 { break }
        }
        var reply: [String: Any]
        let t0 = Date()
        var cmd = "?"
        do {
            guard let req = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Fail(message: "not JSON") }
            cmd = req["cmd"] as? String ?? "?"
            reply = try handle(req)
            reply["ok"] = true
        } catch let f as Fail {
            reply = ["ok": false, "error": f.message]
        } catch {
            reply = ["ok": false, "error": "\(error.localizedDescription)"]
        }
        let ms = Int(Date().timeIntervalSince(t0) * 1000)
        log("\(cmd) \(reply["ok"] as? Bool == true ? "ok" : "failed: \(reply["error"] ?? "")") \(ms) ms")
        var out = (try? JSONSerialization.data(withJSONObject: reply)) ?? Data("{\"ok\":false}".utf8)
        out.append(10)
        out.withUnsafeBytes { p in
            var off = 0
            while off < out.count {
                let n = write(c, p.baseAddress! + off, out.count - off)
                if n <= 0 { break }
                off += n
            }
        }
        close(c)
    }
}

// ---------------------------------------------------------------- start

let home = FileManager.default.homeDirectoryForCurrentUser.path
let sock = ProcessInfo.processInfo.environment["GLASS_HOUSE_SCREEN_SOCKET"] ?? "\(home)/House/screen.sock"
@main
struct ScreenApp {
    static func main() {
        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        // ask once; macOS shows its own prompts, which are Anoop's to answer
        if !CGPreflightScreenCaptureAccess() { log("asking for Screen Recording"); _ = CGRequestScreenCaptureAccess() }
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        if !AXIsProcessTrustedWithOptions(opts) { log("asking for Accessibility") }
        log("started; screen recording \(CGPreflightScreenCaptureAccess()), accessibility \(AXIsProcessTrusted())")
        Thread.detachNewThread { serve(path: sock) }
        // its screen as live video for the viewers (Stream.swift, Stage 23)
        Thread.detachNewThread { serveStream() }
        // the main run loop keeps NSWorkspace's view of apps current
        app.run()
    }
}
