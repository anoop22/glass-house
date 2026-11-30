// The figure: a small glass being that stands on its computer's desktop and shows what the house is
// doing. It listens to the house's event stream (the same one the chat page reads) and nothing
// else, keeps no state of its own beyond what that stream says, and is drawn in code.
//
// Its window never takes focus or clicks; it is part of the VM's screen, so the Mac window and the
// phone see it with no work of their own.
//
//   Figure                      the app (started by launchd at login inside the VM)
//   Figure --replay < f.jsonl   reads stream messages (one JSON per line), prints the poses: a check
//                               of the event-to-pose rules on any machine, without a window
import AppKit
import Darwin
import SwiftUI

let DEBUG = ProcessInfo.processInfo.environment["GLASS_HOUSE_DEBUG"] == "1"

private let stamp: ISO8601DateFormatter = {
  let f = ISO8601DateFormatter()
  f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return f
}()

func log(_ s: String) {
  print("\(stamp.string(from: Date())) \(s)")
  fflush(stdout)
}

// MARK: - What the stream says it is doing

enum Pose: String {
  case rest, thinking, typing, working, waving
}

/// Turns the house's events into a pose. A wave is a moment laid over the pose underneath.
final class Mood: ObservableObject {
  private(set) var base: Pose = .rest
  private(set) var waveUntil = Date.distantPast
  // within the run being watched: has reply text come yet
  private var answered = false
  var onChange: ((Pose) -> Void)?
  @Published private(set) var shown: Pose = .rest

  var pose: Pose { waveUntil > Date() ? .waving : base }

  func wave(_ seconds: Double) {
    waveUntil = max(waveUntil, Date().addingTimeInterval(seconds))
    changed()
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds + 0.05) { [weak self] in self?.changed() }
  }

  /// A page joining gets the run so far; the figure takes its pose from it, without waving for
  /// what already happened. (The house sends one after every run too, so a wave is kept.)
  func snapshot(_ s: [String: Any]) {
    base = .rest
    answered = false
    if let run = s["run"] as? [String: Any], let events = run["events"] as? [[String: Any]] {
      for e in events { apply(e, live: false) }
    }
    changed()
  }

  /// The house went away: rest until it is back.
  func lost() {
    base = .rest
    waveUntil = .distantPast
    changed()
  }

  func apply(_ ev: [String: Any], live: Bool = true) {
    switch ev["type"] as? String ?? "" {
    case "agent_start", "house_prompt":
      if base == .rest { answered = false }
      base = .thinking
    case "message_update":
      switch (ev["assistantMessageEvent"] as? [String: Any])?["type"] as? String ?? "" {
      case "thinking_start", "thinking_delta":
        base = .thinking
      case "text_start", "text_delta":
        // the wave comes when the answer is done (agent_settled): models write a short reply in
        // about a second, and a wave at its start would hide the writing entirely
        answered = true
        base = .typing
      case "toolcall_start", "toolcall_delta":
        base = .working
      default:
        return
      }
    case "tool_execution_start":
      base = .working
    case "tool_execution_end":
      base = .thinking  // the model is next
    case "agent_settled":
      base = .rest
      if answered && live && (ev["aborted"] as? Bool) != true { wave(3.0) }
    case "house_pi_exited":
      base = .rest
    default:
      return
    }
    if live { changed() }
  }

  private func changed() {
    let p = pose
    if p != shown {
      shown = p
      // frames drawn since the last change, and whether macOS thinks the window can be seen: a
      // figure that stops drawing (seen 23 Nov after minutes idle) shows here as 0 frames
      let visible = NSApp?.windows.first.map { $0.occlusionState.contains(.visible) } ?? false
      log("pose \(p.rawValue) (\(framesDrawn) frames since last, window visible: \(visible))")
      framesDrawn = 0
      onChange?(p)
    }
  }
}

var framesDrawn = 0

// MARK: - The house's stream

/// Server-sent events from the house, read as they come. Reconnects quietly; rests meanwhile.
final class HouseStream: NSObject, URLSessionDataDelegate {
  let mood: Mood
  private var session: URLSession!
  private var task: URLSessionDataTask?
  private var buffer = Data()
  private var lastSub = ""  // deltas are logged once per streak, not one line each
  private var connected = false

  init(mood: Mood) {
    self.mood = mood
    super.init()
    let cfg = URLSessionConfiguration.ephemeral
    // the house sends nothing while idle: an idle timeout would only cause needless reconnects
    cfg.timeoutIntervalForRequest = 7 * 24 * 3600
    cfg.timeoutIntervalForResource = 365 * 24 * 3600
    cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
    session = URLSession(configuration: cfg, delegate: self, delegateQueue: .main)
  }

  /// The house listens only on this computer's own private address (GLASS_HOUSE_HOST=private).
  static func houseURL() -> URL? {
    let env = ProcessInfo.processInfo.environment
    if let u = env["GLASS_HOUSE_FIGURE_URL"] { return URL(string: u) }
    let port = env["GLASS_HOUSE_PORT"] ?? "4870"
    guard let host = privateAddress() else { return nil }
    return URL(string: "http://\(host):\(port)/api/stream")
  }

  // Same rule as the house's resolveHost("private"): the first non-loopback private IPv4.
  static func privateAddress() -> String? {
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

  func start() {
    guard let url = HouseStream.houseURL() else { return retry("no private address yet") }
    if DEBUG { log("connecting \(url)") }
    buffer.removeAll()
    task = session.dataTask(with: URLRequest(url: url))
    task?.resume()
  }

  private func retry(_ why: String) {
    if connected { log("house lost: \(why)") }
    connected = false
    mood.lost()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.start() }
  }

  func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    let code = (response as? HTTPURLResponse)?.statusCode ?? 0
    if code == 200 {
      connected = true
      log("house stream open \(response.url?.absoluteString ?? "")")
    } else if DEBUG {
      log("house answered \(code)")
    }
    completionHandler(code == 200 ? .allow : .cancel)
  }

  func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    buffer.append(data)
    let sep = Data("\n\n".utf8)
    while let r = buffer.range(of: sep) {
      let chunk = buffer.subdata(in: buffer.startIndex..<r.lowerBound)
      buffer.removeSubrange(buffer.startIndex..<r.upperBound)
      guard let text = String(data: chunk, encoding: .utf8) else { continue }
      let body = text.split(separator: "\n").filter { $0.hasPrefix("data: ") }.map { $0.dropFirst(6) }.joined(separator: "\n")
      if let obj = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] { handle(obj) }
    }
  }

  func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    retry(error?.localizedDescription ?? "stream ended")
  }

  func handle(_ msg: [String: Any]) {
    switch msg["kind"] as? String {
    case "snapshot":
      let run = msg["run"] as? [String: Any]
      log("snapshot\(run != nil ? " (a run in progress, \((run?["events"] as? [Any])?.count ?? 0) events)" : "")")
      mood.snapshot(msg)
    case "pi":
      guard let ev = msg["ev"] as? [String: Any] else { return }
      let type = ev["type"] as? String ?? "?"
      let sub = (ev["assistantMessageEvent"] as? [String: Any])?["type"] as? String
      let name = sub.map { "\(type) \($0)" } ?? (ev["toolName"] as? String).map { "\(type) \($0)" } ?? type
      if sub?.hasSuffix("_delta") == true {
        if name != lastSub { log("event \(name) …") }
      } else {
        log("event \(name)")
      }
      lastSub = name
      mood.apply(ev)
    default:
      break
    }
  }
}

// MARK: - Drawing

private let navy = Color(red: 0.13, green: 0.20, blue: 0.36)
private let glassTop = Color(red: 0.97, green: 0.98, blue: 1.0)
private let glassBottom = Color(red: 0.70, green: 0.79, blue: 0.91)
private let blush = Color(red: 0.98, green: 0.62, blue: 0.66)

/// Where each part is now. Every frame eases these toward the pose's targets, so a change of pose
/// is a movement, not a jump.
final class Motion {
  var leftArm = 12.0, rightArm = 12.0  // degrees out from hanging straight down
  var look = CGPoint.zero  // where the eyes look, -1...1
  var lean = 0.0
  var bubble = 0.0, keys = 0.0, gear = 0.0, smile = 0.0  // how present each prop is, 0...1
  var last = Date()

  func step(toward t: Targets, at now: Date, still: Bool) {
    let dt = min(0.1, now.timeIntervalSince(last))
    last = now
    let k = still ? 1 : 1 - exp(-dt * 7)
    func ease(_ v: inout Double, _ to: Double) { v += (to - v) * k }
    ease(&leftArm, t.leftArm)
    ease(&rightArm, t.rightArm)
    var lx = Double(look.x), ly = Double(look.y)
    ease(&lx, Double(t.look.x))
    ease(&ly, Double(t.look.y))
    look = CGPoint(x: lx, y: ly)
    ease(&lean, t.lean)
    ease(&bubble, t.bubble)
    ease(&keys, t.keys)
    ease(&gear, t.gear)
    ease(&smile, t.smile)
  }
}

struct Targets {
  var leftArm = 12.0, rightArm = 12.0
  var look = CGPoint.zero
  var lean = 0.0, bubble = 0.0, keys = 0.0, gear = 0.0, smile = 0.0
}

func targets(_ pose: Pose, _ t: Double, still: Bool) -> Targets {
  let s = still ? 0 : 1.0
  var x = Targets()
  switch pose {
  case .rest:
    x.leftArm = 10 + 2 * sin(t * 1.3) * s
    x.rightArm = 10 + 2 * sin(t * 1.3 + 1) * s
  case .waving:
    x.leftArm = 14
    x.rightArm = 145 + 22 * sin(t * 9) * s
    x.smile = 1
    x.lean = 2
  case .thinking:
    x.leftArm = 12
    x.rightArm = 16
    x.look = CGPoint(x: 0.6, y: -0.8)
    x.bubble = 1
    x.lean = -2
  case .typing:
    x.leftArm = -40 + 9 * sin(t * 14) * s
    x.rightArm = -40 + 9 * sin(t * 14 + 2.2) * s
    x.look = CGPoint(x: 0, y: 0.9)
    x.keys = 1
  case .working:
    x.leftArm = 14
    x.rightArm = 100
    x.look = CGPoint(x: 0.8, y: -0.3)
    x.gear = 1
    x.lean = 3
  }
  return x
}

struct FigureView: View {
  // observed, so a change of pose redraws at once even if the timeline has been slowed
  @ObservedObject var mood: Mood
  let motion = Motion()

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30)) { tl in
      Canvas { ctx, size in
        let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let now = tl.date
        let t = still ? 0 : now.timeIntervalSinceReferenceDate
        let pose = mood.pose
        framesDrawn += 1
        motion.step(toward: targets(pose, t, still: still), at: now, still: still)
        draw(&ctx, size, t: t, pose: pose, m: motion, still: still)
      }
    }
  }
}

private func capsule(_ c: CGPoint, w: Double, h: Double) -> Path {
  Path(roundedRect: CGRect(x: c.x - w / 2, y: c.y - h / 2, width: w, height: h), cornerRadius: w / 2)
}

private func glass(_ ctx: inout GraphicsContext, _ p: Path, _ r: CGRect, line: Double = 1.4) {
  ctx.fill(p, with: .linearGradient(Gradient(colors: [glassTop.opacity(0.92), glassBottom.opacity(0.78)]),
                                     startPoint: CGPoint(x: r.minX, y: r.minY), endPoint: CGPoint(x: r.maxX, y: r.maxY)))
  ctx.stroke(p, with: .color(navy.opacity(0.28)), lineWidth: line)
  ctx.stroke(p, with: .color(.white.opacity(0.7)), lineWidth: line * 0.6)
}

private func draw(_ ctx: inout GraphicsContext, _ size: CGSize, t: Double, pose: Pose, m: Motion, still: Bool) {
  let breathe = still ? 0 : sin(t * 1.6) * 1.2
  let bob = pose == .waving && !still ? abs(sin(t * 4.5)) * 2.5 : 0
  let ground = size.height - 10
  let bw = 62.0, bh = 84.0 + breathe
  let cx = 74.0
  let top = ground - 14 - bh - bob
  let bodyRect = CGRect(x: cx - bw / 2, y: top, width: bw, height: bh)

  // shadow on the desktop
  var sh = ctx
  sh.addFilter(.blur(radius: 4))
  sh.fill(Path(ellipseIn: CGRect(x: cx - 34, y: ground - 7, width: 68, height: 12)), with: .color(.black.opacity(0.22)))

  var c = ctx
  c.translateBy(x: cx, y: ground)
  c.rotate(by: .degrees(m.lean))
  c.translateBy(x: -cx, y: -ground)

  // legs
  for dx in [-13.0, 13.0] {
    let r = CGRect(x: cx + dx - 9, y: ground - 22 - bob, width: 18, height: 22)
    glass(&c, capsule(CGPoint(x: r.midX, y: r.midY), w: r.width, h: r.height), r)
  }

  // arms, pivoting at the shoulders; drawn behind the body when they hang, in front when raised
  let shoulderY = top + 40
  func arm(_ side: Double, _ angle: Double) -> (Path, CGRect) {
    let len = 34.0, w = 14.0
    let pivot = CGPoint(x: cx + side * (bw / 2 - 5), y: shoulderY)
    let r = CGRect(x: -w / 2, y: -3, width: w, height: len)
    let p = Path(roundedRect: r, cornerRadius: w / 2)
      .applying(CGAffineTransform(rotationAngle: CGFloat(-side * angle * .pi / 180)))
      .applying(CGAffineTransform(translationX: pivot.x, y: pivot.y))
    return (p, p.boundingRect)
  }
  let arms = [(-1.0, m.leftArm), (1.0, m.rightArm)].map { arm($0.0, $0.1) }
  for (i, a) in arms.enumerated() where [m.leftArm, m.rightArm][i] < 40 && [m.leftArm, m.rightArm][i] > -20 {
    glass(&c, a.0, a.1)
  }

  // body: one rounded glass shape, head and all
  let body = Path(roundedRect: bodyRect, cornerSize: CGSize(width: 30, height: 34))
  glass(&c, body, bodyRect, line: 1.6)
  // light on the glass
  var hl = c
  hl.addFilter(.blur(radius: 2.5))
  hl.fill(Path(ellipseIn: CGRect(x: bodyRect.minX + 9, y: top + 8, width: 16, height: 24)), with: .color(.white.opacity(0.75)))
  hl.fill(Path(ellipseIn: CGRect(x: bodyRect.minX + 12, y: top + 36, width: 6, height: 8)), with: .color(.white.opacity(0.5)))
  hl.fill(Path(ellipseIn: CGRect(x: bodyRect.minX + 8, y: bodyRect.maxY - 22, width: bw - 16, height: 16)), with: .color(navy.opacity(0.08)))

  // face
  let eyeY = top + 31
  let blink = !still && fmod(t, 4.3) < 0.13
  for dx in [-11.0, 11.0] {
    let e = CGPoint(x: cx + dx + m.look.x * 2.5, y: eyeY + m.look.y * 2.2)
    if pose == .waving && m.smile > 0.5 {
      var p = Path()
      p.addArc(center: CGPoint(x: e.x, y: e.y + 2), radius: 4, startAngle: .degrees(200), endAngle: .degrees(340), clockwise: false)
      c.stroke(p, with: .color(navy), style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
    } else if blink {
      var p = Path()
      p.move(to: CGPoint(x: e.x - 3.5, y: e.y))
      p.addLine(to: CGPoint(x: e.x + 3.5, y: e.y))
      c.stroke(p, with: .color(navy), style: StrokeStyle(lineWidth: 2, lineCap: .round))
    } else {
      c.fill(Path(ellipseIn: CGRect(x: e.x - 3.6, y: e.y - 4.6, width: 7.2, height: 9.2)), with: .color(navy))
      c.fill(Path(ellipseIn: CGRect(x: e.x - 1.6, y: e.y - 3.4, width: 2.4, height: 2.4)), with: .color(.white.opacity(0.9)))
    }
    c.fill(Path(ellipseIn: CGRect(x: cx + dx * 1.55 - 5, y: eyeY + 8, width: 10, height: 5)), with: .color(blush.opacity(0.35)))
  }
  var mouth = Path()
  let mw = 5 + 3 * m.smile
  if pose == .thinking {
    mouth.addEllipse(in: CGRect(x: cx + 2, y: eyeY + 11, width: 4, height: 4))
    c.stroke(mouth, with: .color(navy.opacity(0.85)), lineWidth: 1.6)
  } else {
    mouth.move(to: CGPoint(x: cx - mw, y: eyeY + 11))
    mouth.addQuadCurve(to: CGPoint(x: cx + mw, y: eyeY + 11), control: CGPoint(x: cx, y: eyeY + 15 + 4 * m.smile))
    c.stroke(mouth, with: .color(navy.opacity(0.9)), style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
  }

  // a glass keyboard in front, when writing
  if m.keys > 0.02 {
    var k = c
    k.opacity = m.keys
    let kr = CGRect(x: cx - 34, y: top + 62, width: 68, height: 12)
    glass(&k, Path(roundedRect: kr, cornerRadius: 4), kr)
    for i in 0..<7 {
      let lit = !still && Int(t * 10 + Double(i * 3)) % 7 == 0
      k.fill(Path(roundedRect: CGRect(x: kr.minX + 5 + Double(i) * 8.6, y: kr.minY + 3.5, width: 6, height: 5), cornerRadius: 1.2),
             with: .color(navy.opacity(lit ? 0.55 : 0.18)))
    }
  }

  // raised or forward arms in front of the body
  for (i, a) in arms.enumerated() where !([m.leftArm, m.rightArm][i] < 40 && [m.leftArm, m.rightArm][i] > -20) {
    glass(&c, a.0, a.1)
  }

  // a small gear turning by its raised hand, when tools run
  if m.gear > 0.02 {
    var g = c
    g.opacity = m.gear
    let gc = CGPoint(x: cx + 60, y: top + 14)
    g.translateBy(x: gc.x, y: gc.y)
    g.rotate(by: .radians(still ? 0 : t * 1.4))
    var gear = Path()
    for i in 0..<8 {
      let a = Double(i) * .pi / 4
      gear.addRoundedRect(in: CGRect(x: -3, y: -15, width: 6, height: 7), cornerSize: CGSize(width: 1.5, height: 1.5),
                          transform: CGAffineTransform(rotationAngle: CGFloat(a)))
    }
    gear.addEllipse(in: CGRect(x: -11, y: -11, width: 22, height: 22))
    glass(&g, gear, CGRect(x: -15, y: -15, width: 30, height: 30), line: 1.2)
    g.stroke(Path(ellipseIn: CGRect(x: -4, y: -4, width: 8, height: 8)), with: .color(navy.opacity(0.45)), lineWidth: 1.4)
  }

  // a thought bubble while thinking
  if m.bubble > 0.02 {
    var b = ctx
    b.opacity = m.bubble
    let rise = (1 - m.bubble) * 8
    for (i, r) in [3.0, 4.5].enumerated() {
      let p = CGPoint(x: cx + 30 + Double(i) * 9, y: top - 2 - Double(i) * 9 + rise)
      let rr = CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2)
      glass(&b, Path(ellipseIn: rr), rr, line: 1)
    }
    let cloud = CGRect(x: cx + 30, y: top - 50 + rise, width: 64, height: 34)
    // one outline around the puffs, not each puff's own
    var cp = Path(roundedRect: cloud.insetBy(dx: 8, dy: 8), cornerRadius: 8)
    for (dx, dy, r) in [(14.0, 20.0, 13.0), (30.0, 13.0, 15.0), (48.0, 19.0, 13.0), (24.0, 24.0, 11.0), (40.0, 24.0, 11.0)] {
      cp = cp.union(Path(ellipseIn: CGRect(x: cloud.minX + dx - r, y: cloud.minY + dy - r, width: r * 2, height: r * 2)))
    }
    b.fill(cp, with: .color(.white.opacity(0.9)))
    b.stroke(cp, with: .color(navy.opacity(0.18)), lineWidth: 1)
    for i in 0..<3 {
      let on = still ? 0.6 : 0.25 + 0.65 * max(0, sin(t * 4 - Double(i) * 0.9))
      let d = CGPoint(x: cloud.minX + 21 + Double(i) * 11, y: cloud.minY + 19)
      b.fill(Path(ellipseIn: CGRect(x: d.x - 2.6, y: d.y - 2.6, width: 5.2, height: 5.2)), with: .color(navy.opacity(on)))
    }
  }
}

// MARK: - The window

final class FigurePanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  let mood = Mood()
  var stream: HouseStream!
  var panel: FigurePanel!
  let size = NSSize(width: 170, height: 200)

  // Seen 23 Nov: after a minute or two idle, macOS's App Nap slowed this background app so far that
  // its drawing froze and a whole one-second run went by unseen. It is small and must keep up.
  var awake: NSObjectProtocol?

  func applicationDidFinishLaunching(_ n: Notification) {
    awake = ProcessInfo.processInfo.beginActivity(
      options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "the figure follows the house live")
    panel = FigurePanel(contentRect: NSRect(origin: .zero, size: size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.ignoresMouseEvents = true
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.contentView = NSHostingView(rootView: FigureView(mood: mood))
    place()
    panel.orderFrontRegardless()
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                           object: nil, queue: .main) { [weak self] _ in self?.place() }
    log("figure up, pid \(getpid()), window \(Int(panel.frame.minX)),\(Int(panel.frame.minY)) \(Int(size.width))x\(Int(size.height))")
    stream = HouseStream(mood: mood)
    stream.start()
  }

  // Bottom right of its desktop, just above the Dock and left of the column of folders on the right.
  func place() {
    guard let vf = NSScreen.main?.visibleFrame else { return }
    let folders = 130.0
    panel.setFrameOrigin(NSPoint(x: vf.maxX - size.width - folders, y: vf.minY + 2))
  }
}

// Each pose as a picture (twice the size, on a light and a dark ground), to look at the drawing
// without a window: Figure --draw DIR
@MainActor func drawPoses(into dir: String) {
  for pose in [Pose.rest, .thinking, .typing, .working, .waving] {
    for (ground, color) in [("light", Color(white: 0.93)), ("dark", Color(red: 0.35, green: 0.3, blue: 0.2))] {
      let m = Motion()
      let t = 2.0
      m.step(toward: targets(pose, t, still: true), at: Date(), still: true)
      let view = Canvas { ctx, size in draw(&ctx, size, t: t, pose: pose, m: m, still: false) }
        .frame(width: 170, height: 200).background(color)
      let r = ImageRenderer(content: view)
      r.scale = 2
      guard let img = r.cgImage else { continue }
      let rep = NSBitmapImageRep(cgImage: img)
      try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(dir)/\(pose.rawValue)-\(ground).png"))
    }
  }
}

// MARK: - Start

@main
struct Main {
  static func main() {
    if let i = CommandLine.arguments.firstIndex(of: "--draw"), i + 1 < CommandLine.arguments.count {
      drawPoses(into: CommandLine.arguments[i + 1])
      exit(0)
    }
    if CommandLine.arguments.contains("--replay") {
      // poses from stream messages on stdin; waves print as they start
      let mood = Mood()
      let s = HouseStream(mood: mood)
      while let line = readLine() {
        if let o = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] { s.handle(o) }
      }
      exit(0)
    }
    let app = NSApplication.shared
    let d = AppDelegate()
    app.delegate = d
    app.setActivationPolicy(.accessory)
    app.run()
  }
}
