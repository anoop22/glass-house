// The live view as its computer's wallpaper (the Project Hub way: project-hub/wallpaper/main.swift).
// One borderless window holds the house's live view page (page/live.html), served from the house
// on this computer's private address.
//  - At rest it is the wallpaper: a quiet page just above the desktop picture and below the
//    desktop's folders and widgets, so they stay where they are and take their own clicks. Clicks
//    on the empty desktop go to Finder, as on any desktop.
//  - A small glass-house icon in the menu bar (no words) brings it forward as the whole picture,
//    above the app windows and below the figure, the Dock and the menu bar; clicking the icon
//    again, or Escape, sends it back.
// The app keeps no state: what it shows is the page, and the page is the house's files.
import AppKit
import WebKit

let DEBUG = ProcessInfo.processInfo.environment["GLASS_HOUSE_LIVE_DEBUG"] != nil

func log(_ message: String) {
  let line = "[\(ISO8601DateFormatter().string(from: Date()))] \(message)\n"
  FileHandle.standardError.write(line.data(using: .utf8)!)
}

/// Same rule as the house's resolveHost("private"): the first non-loopback private IPv4.
func privateAddress() -> String? {
  var ifs: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&ifs) == 0, let first = ifs else { return nil }
  defer { freeifaddrs(ifs) }
  for p in sequence(first: first, next: { $0.pointee.ifa_next }) {
    let i = p.pointee
    guard let sa = i.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET),
      (i.ifa_flags & UInt32(IFF_LOOPBACK)) == 0, (i.ifa_flags & UInt32(IFF_UP)) != 0
    else { continue }
    var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST)
    let a = String(cString: host)
    let o = a.split(separator: ".").compactMap { Int($0) }
    if o.count == 4 && (o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && (16...31).contains(o[1]))) {
      return a
    }
  }
  return nil
}

func pageURL(full: Bool) -> URL? {
  let env = ProcessInfo.processInfo.environment
  if let u = env["GLASS_HOUSE_LIVE_URL"] { return URL(string: u + (full ? "" : "?wall")) }
  guard let host = privateAddress() else { return nil }
  let port = env["GLASS_HOUSE_PORT"] ?? "4870"
  return URL(string: "http://\(host):\(port)/live.html" + (full ? "" : "?wall"))
}

final class WallWindow: NSWindow {
  // borderless windows refuse the keyboard; the full view wants Escape and scrolling
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
  var onEscape: (() -> Void)?
  override func cancelOperation(_ sender: Any?) { onEscape?() }
  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53 { onEscape?() } else { super.keyDown(with: event) }
  }
}

// The longest-runs widget (Stage 21, TT-3, Anoop: "a live widget in the glasshouse VM"): the
// house's runs.html in a small panel on the desktop, like a macOS desktop widget: above the
// wallpaper and the folders, below every app window, so it never covers its work. It takes clicks
// without bringing this app forward (a click opens that conversation in the chat). The full view
// has the same rows in a card of its own (page/live.js), so the widget stays on the desktop then.
final class WidgetWeb: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

func widgetURL() -> URL? {
  guard let page = pageURL(full: true) else { return nil }
  return URL(string: "runs.html", relativeTo: page)?.absoluteURL
}

final class Widget: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  let panel: NSPanel
  let web: WidgetWeb
  var retry: Timer?
  // just above the desktop's folders, far below ordinary windows
  static let restLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopIconWindow)) + 1)
  static let width: CGFloat = 316

  override init() {
    let config = WKWebViewConfiguration()
    web = WidgetWeb(frame: .zero, configuration: config)
    panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: Widget.width, height: 230), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    // the page says how tall its card is, so the panel is never bigger than what it shows
    config.userContentController.add(self, name: "size")
    config.userContentController.addUserScript(WKUserScript(source: """
      new ResizeObserver(() => webkit.messageHandlers.size.postMessage(document.body.offsetHeight || 0))
        .observe(document.body);
      """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    panel.isReleasedWhenClosed = false
    panel.hasShadow = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hidesOnDeactivate = false
    panel.level = Widget.restLevel
    web.navigationDelegate = self
    web.setValue(false, forKey: "drawsBackground")
    web.autoresizingMask = [.width, .height]
    panel.contentView = web
    place()
    panel.orderFront(nil)
    load()
    Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.place() }
  }

  // Top left, beside the desktop's own widgets (Calendar, Weather...): macOS draws those above
  // this panel, so it goes to their right; with none there, in line with the wallpaper's words
  // (56 px in). The page keeps 14 px round the card for its shadow. Looked again now and then,
  // since widgets can be added or moved.
  var height: CGFloat = 230
  func place(height h: CGFloat? = nil) {
    if let h { height = h }
    let screen = NSScreen.main ?? NSScreen.screens[0]
    let vis = screen.visibleFrame
    var cardX = vis.minX + 56
    let me = Int(getpid())
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    for w in list {
      guard let owner = w[kCGWindowOwnerName as String] as? String, owner.contains("Notification Center") || owner.contains("Widget"),
        (w[kCGWindowOwnerPID as String] as? Int) != me,
        let b = w[kCGWindowBounds as String] as? [String: Any],
        let x = (b["X"] as? NSNumber)?.doubleValue, let y = (b["Y"] as? NSNumber)?.doubleValue,
        let wd = (b["Width"] as? NSNumber)?.doubleValue, let ht = (b["Height"] as? NSNumber)?.doubleValue,
        wd < screen.frame.width / 2, x < screen.frame.width / 2, y < screen.frame.height / 2, ht < screen.frame.height * 0.8
      else { continue }
      cardX = max(cardX, CGFloat(x + wd) + 16)
    }
    let frame = NSRect(x: cardX - 14, y: vis.maxY - 26 - height, width: Widget.width, height: height)
    if frame != panel.frame {
      panel.setFrame(frame, display: true)
      if DEBUG || h == nil { log("scorecard widget at \(Int(frame.minX)),\(Int(screen.frame.height - frame.maxY)) \(Int(frame.width))x\(Int(frame.height))") }
    }
  }

  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
    if let h = m.body as? Double, h > 0, abs(CGFloat(h) - height) > 0.5 { place(height: CGFloat(h)) }
  }

  func load() {
    retry?.invalidate()
    guard let url = widgetURL() else { return again() }
    web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
  }
  func again() {
    retry?.invalidate()
    retry = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in self?.load() }
  }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { again() }
  func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { again() }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { again() }
  func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    if let h = r.response as? HTTPURLResponse, h.statusCode != 200 {
      decisionHandler(.cancel)
      return again()
    }
    decisionHandler(.allow)
  }
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(a.request.url?.host == widgetURL()?.host ? .allow : .cancel)
  }

}

final class Live: NSObject, NSApplicationDelegate, WKNavigationDelegate {
  var wall: WallWindow!
  var widget: Widget!
  let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
  var item: NSStatusItem!
  var full = false
  var retry: Timer?
  var awake: NSObjectProtocol?
  // the app that was in front when the full view came forward gets the keyboard back after it
  var before: NSRunningApplication?

  // Just above the desktop picture, below the folders (desktop icon level) and the widgets.
  let restLevel = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) + 1)
  // Above ordinary app windows (0), below the figure (.floating), the Dock and the menu bar.
  let fullLevel = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue + 1)

  func applicationDidFinishLaunching(_ n: Notification) {
    // a wallpaper that naps shows an old picture; it is small, so it stays awake
    awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep], reason: "the live view stays current")
    let frame = (NSScreen.main ?? NSScreen.screens[0]).frame
    wall = WallWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    wall.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    wall.isReleasedWhenClosed = false
    wall.hasShadow = false
    wall.backgroundColor = NSColor(calibratedRed: 0.965, green: 0.961, blue: 0.945, alpha: 1)
    wall.onEscape = { [weak self] in if self?.full == true { self?.toggle() } }
    web.navigationDelegate = self
    web.autoresizingMask = [.width, .height]
    web.setValue(false, forKey: "drawsBackground")
    wall.contentView = web
    item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    item.button?.image = Self.glassHouse()
    item.button?.setAccessibilityLabel("Live view")
    item.button?.target = self
    item.button?.action = #selector(toggle)
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) {
      [weak self] _ in
      if let f = (NSScreen.main ?? NSScreen.screens.first)?.frame { self?.wall.setFrame(f, display: true) }
    }
    widget = Widget()
    rest()
    log("live view up, pid \(getpid()), \(Int(frame.width))x\(Int(frame.height)), page \(pageURL(full: false)?.absoluteString ?? "none yet")")
  }

  func load() {
    retry?.invalidate()
    guard let url = pageURL(full: full) else { return again("no private address yet") }
    web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
  }

  // the house may not be up yet at login: try again until it answers
  func again(_ why: String) {
    if DEBUG { log("waiting: \(why)") }
    retry?.invalidate()
    retry = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak self] _ in self?.load() }
  }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { again(e.localizedDescription) }
  func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { again(e.localizedDescription) }
  func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    // a house that answers with an error (starting, wrong host) is not the page: try again
    if let h = r.response as? HTTPURLResponse, h.statusCode != 200 {
      decisionHandler(.cancel)
      return again("status \(h.statusCode)")
    }
    decisionHandler(.allow)
  }
  // the page shows only the house; any other link is not followed here
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let u = a.request.url
    decisionHandler(u?.host == pageURL(full: full)?.host || u?.scheme == "about" ? .allow : .cancel)
  }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { again("page process ended") }

  func rest() {
    full = false
    wall.level = restLevel
    wall.ignoresMouseEvents = true
    wall.orderFront(nil)
    item.button?.appearsDisabled = false
    item.button?.highlight(false)
    load()
    if let app = before, !app.isTerminated { app.activate() }
    before = nil
  }

  func forward() {
    full = true
    let front = NSWorkspace.shared.frontmostApplication
    before = front?.processIdentifier == getpid() ? nil : front
    wall.level = fullLevel
    wall.ignoresMouseEvents = false
    load()
    NSApp.activate(ignoringOtherApps: true)
    wall.makeKeyAndOrderFront(nil)
    item.button?.highlight(true)
  }

  @objc func toggle() {
    if full { rest() } else { forward() }
    log(full ? "brought forward (full view)" : "sent back (wallpaper)")
  }

  /// A small glass house drawn in code: a roof, walls, and a window of four panes. A template image,
  /// so the menu bar colours it like its other icons.
  static func glassHouse() -> NSImage {
    let img = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
      NSColor.black.setStroke()
      let p = NSBezierPath()
      p.lineWidth = 1.4
      p.lineJoinStyle = .round
      p.lineCapStyle = .round
      p.move(to: NSPoint(x: 2.2, y: 8.6))
      p.line(to: NSPoint(x: 9, y: 15.2))
      p.line(to: NSPoint(x: 15.8, y: 8.6))
      p.stroke()
      let walls = NSBezierPath(roundedRect: NSRect(x: 4, y: 2.5, width: 10, height: 8.4), xRadius: 1.2, yRadius: 1.2)
      walls.lineWidth = 1.4
      walls.stroke()
      let panes = NSBezierPath()
      panes.lineWidth = 1.0
      panes.move(to: NSPoint(x: 9, y: 2.8))
      panes.line(to: NSPoint(x: 9, y: 10.6))
      panes.move(to: NSPoint(x: 4.3, y: 6.7))
      panes.line(to: NSPoint(x: 13.7, y: 6.7))
      panes.stroke()
      return true
    }
    img.isTemplate = true
    return img
  }
}

@main
struct Main {
  static let live = Live()
  static func main() {
    let app = NSApplication.shared
    app.delegate = live
    app.setActivationPolicy(.accessory)
    app.run()
  }
}
