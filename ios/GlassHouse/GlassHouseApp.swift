// Glass House on the phone: a thin shell around the same two pages the Mac app shows, its
// computer's screen and the chat, both from the Mac's door over Tailscale. Upright, the computer
// sits small at the top and the chat below; turned sideways they sit side by side as on the Mac.
// The shell itself only pairs, holds the token, and arranges the two pages.
import AVFAudio
import SwiftUI
import WebKit

@main
struct GlassHouseApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var push
    var body: some Scene {
        WindowGroup { Root().preferredColorScheme(.light) }
    }
}

struct Root: View {
    @State private var paired = Door.token != nil

    var body: some View {
        if paired {
            House { paired = false }
        } else {
            Pairing { paired = true }
        }
    }
}

let navy = Color(red: 0.114, green: 0.208, blue: 0.341)

// MARK: - the house: its computer and the chat

struct House: View {
    let unpaired: () -> Void
    @StateObject private var screen = Pane()
    @StateObject private var chat = Pane()
    @State private var problem: String?
    @State private var aspect: CGFloat = 4 / 3
    // Stage 12: the chat page lays out Chat · Mail · Log and says where the live strip of its
    // computer's screen goes (only on Chat, never while typing or under a sheet); this lays the
    // screen there. A tap on it opens it full size, live and touchable; a swipe down closes it.
    @State private var strip: CGRect?
    @State private var lastStrip = CGRect(x: 0, y: 0, width: 1, height: 1)
    @State private var busy = false
    @State private var full = false
    @State private var drag: CGFloat = 0
    @State private var told = ""
    @Environment(\.scenePhase) private var phase

    var body: some View {
        GeometryReader { g in
            let wide = g.size.width > g.size.height
            let chatWidth = min(440, g.size.width * 0.42)
            ZStack(alignment: .topLeading) {
                Color.white.ignoresSafeArea()
                if wide {
                    PaneView(pane: chat).frame(width: chatWidth, height: g.size.height).offset(x: g.size.width - chatWidth)
                } else {
                    PaneView(pane: chat).frame(width: g.size.width, height: g.size.height)
                }
                if full {
                    Color(white: 0.965).ignoresSafeArea()
                        .overlay(alignment: .top) {
                            Capsule().fill(Color(white: 0.78)).frame(width: 38, height: 5).padding(.top, 8)
                        }
                        .contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 8)
                            .onChanged { drag = max(0, $0.translation.height) }
                            .onEnded { v in
                                if v.translation.height > 80 || v.predictedEndTranslation.height > 220 { close() } else { withAnimation(.spring(duration: 0.3)) { drag = 0 } }
                            })
                        .offset(y: drag)
                }
                let f = screenFrame(g.size, wide: wide, chatWidth: chatWidth)
                let shown = full || wide || strip != nil
                PaneView(pane: screen)
                    .frame(width: f.width, height: f.height)
                    .clipShape(RoundedRectangle(cornerRadius: full ? 8 : 12, style: .continuous))
                    .overlay(alignment: .bottomTrailing) {
                        // a working dot while it is busy; nothing at rest
                        if busy && !full {
                            Circle().fill(Color(red: 0.25, green: 0.72, blue: 0.45))
                                .frame(width: 9, height: 9)
                                .overlay(Circle().stroke(.white, lineWidth: 2))
                                .padding(8)
                                .accessibilityLabel("Working")
                        }
                    }
                    .offset(x: f.minX, y: f.minY + (full ? drag : 0))
                    .opacity(shown ? 1 : 0)
                    .allowsHitTesting(full)
                if !full && shown {
                    // the small screen is watched, not used: a tap opens it full size
                    Color.clear.contentShape(Rectangle())
                        .frame(width: f.width, height: f.height)
                        .offset(x: f.minX, y: f.minY)
                        .onTapGesture { openFull() }
                        .accessibilityLabel("Its screen")
                        .accessibilityAddTraits(.isButton)
                }
                // the Mac away: over pages that have loaded, one line at the top (they keep what they
                // have and say so themselves); with nothing loaded yet, the whole screen says why
                if let problem {
                    if chat.loaded { Away(text: problem) } else { Trouble(text: problem) }
                }
            }
            .onAppear { tell(wide: wide) }
            .onChange(of: wide) { _, now in tell(wide: now) }
            .onChange(of: aspect) { _, _ in tell(wide: wide) }
        }
        .task { await open() }
        .task(id: problem) {
            // while the Mac can't be reached, keep looking, and pick up again by itself
            guard problem != nil else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                if Task.isCancelled { return }
                await check()
            }
        }
        .onChange(of: phase) { _, now in
            benchLog("phase \(now)")
            // the pages catch up by themselves when shown again; this only notices a lost door
            if now == .active { Task { await check() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: .openConversation)) { _ in
            // a notice tapped while the app was already open: the chat opens what it is about
            if full { close() }
            if chat.url != nil { chat.load(chatURL()) }
        }
    }

    /// Where the screen sits: full size (fitted, below the grabber), beside the chat when the phone
    /// is turned, or in the strip the page laid out.
    private func screenFrame(_ size: CGSize, wide: Bool, chatWidth: CGFloat) -> CGRect {
        func fit(_ box: CGRect) -> CGRect {
            var w = box.width, h = w / aspect
            if h > box.height { h = box.height; w = h * aspect }
            return CGRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
        }
        if full { return fit(CGRect(x: 0, y: 24, width: size.width, height: size.height - 48)) }
        if wide { return fit(CGRect(x: 10, y: 10, width: size.width - chatWidth - 20, height: size.height - 20)) }
        return strip ?? lastStrip
    }

    private func openFull() {
        withAnimation(.spring(duration: 0.35)) { full = true; drag = 0 }
        screen.call("window.glassHouseScreen && glassHouseScreen.touch(true)")
    }

    private func close() {
        screen.call("window.glassHouseScreen && glassHouseScreen.touch(false)")
        withAnimation(.spring(duration: 0.35)) { full = false; drag = 0 }
    }

    /// The page hears the shell's shape: turned sideways (no strip, the screen is beside it) and the
    /// screen's proportions (the strip keeps them).
    private func tell(wide: Bool) {
        let js = "window.glassHouseShell && glassHouseShell({wide: \(wide), aspect: \(Double(aspect))})"
        told = js
        chat.call(js)
    }

    @MainActor
    private func open() async {
        await Door.giveCookie(to: WKWebsiteDataStore.default().httpCookieStore)
        screen.onState = { state in
            if let w = state["width"] as? Double, let h = state["height"] as? Double, w > 0, h > 0 { aspect = w / h }
            // the chat is open from the start and never emptied when the house goes (SP17-4): the
            // page keeps what it has, says plainly the house is away and reconnects by itself
            if state["house"] is String, chat.url == nil { chat.load(chatURL()) }
        }
        chat.onShell = { said in
            busy = said["busy"] as? Bool ?? false
            if let r = said["strip"] as? [String: Any], let x = r["x"] as? Double, let y = r["y"] as? Double,
               let w = r["w"] as? Double, let h = r["h"] as? Double {
                strip = CGRect(x: x, y: y, width: w, height: h)
                lastStrip = strip!
            } else {
                strip = nil
            }
            // a page loaded again has not heard the shell's shape yet
            if said["fresh"] as? Bool == true, !told.isEmpty { chat.call(told) }
        }
        screen.onFailed = { Task { await check() } }
        chat.onFailed = { Task { await check() } }
        // both pages at once (SP17-2): the chat shows what it last had while the door answers
        screen.load(Door.base?.appendingPathComponent("screen/"))
        chat.load(chatURL())
        await check()
        askForMicOnce()
        PushDelegate.ask()
    }

    /// The chat, opening what a tapped notice is about (the page reads ?mail= or ?open=).
    private func chatURL() -> URL? {
        guard let base = Door.base else { return nil }
        guard let item = PushDelegate.pending else { return base }
        PushDelegate.pending = nil
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)
        c?.queryItems = [item]
        return c?.url ?? base
    }

    @MainActor
    private func check() async {
        switch await Door.check() {
        case .open:
            if problem != nil {
                problem = nil
                // a page that loaded keeps its own connection and catches up by itself; only one
                // that never loaded is asked for again
                for pane in [screen, chat] {
                    if pane.loaded { pane.call("window.glassHouseResync && window.glassHouseResync()") } else { pane.reload() }
                }
            }
        case .notPaired:
            Door.keep(nil)
            unpaired()
        case .unreachable(let why):
            benchLog("door unreachable: \(why)")
            problem = why
        }
    }

    // For talking to it later (Stage 5): iOS asks once now; nothing here turns the mic on.
    private func askForMicOnce() {
        if AVAudioApplication.shared.recordPermission == .undetermined {
            AVAudioApplication.requestRecordPermission { _ in }
        }
    }
}

/// The Mac away while the pages are up: one quiet line at the top; what they show stays.
struct Away: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .background(.regularMaterial, in: Capsule())
            .padding(.top, 54)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, alignment: .top)
            .allowsHitTesting(false)
    }
}

struct Trouble: View {
    let text: String
    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            Text(text).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.white)
    }
}

// MARK: - pairing, once

struct Pairing: View {
    let done: () -> Void
    @State private var code = ""
    @State private var error: String?
    @State private var busy = false
    @State private var address = Door.address
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Spacer()
            Text("Glass House").font(.system(size: 30, weight: .semibold)).foregroundStyle(navy)
            Text("On the Mac, choose Computer › Pair a Phone, and type the code it shows.")
                .foregroundStyle(.secondary)
            TextField("", text: $code, prompt: Text("······"))
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
                .font(.system(size: 36, weight: .medium, design: .monospaced))
                .tracking(10)
                .foregroundStyle(navy)
                .focused($focused)
                .disabled(busy)
                .accessibilityLabel("Pairing code")
                .onChange(of: code) { _, now in
                    let digits = String(now.filter(\.isNumber).prefix(6))
                    if digits != now { code = digits }
                    if digits.count == 6 { Task { await pair(digits) } }
                }
            if busy { ProgressView() }
            if let error { Text(error).font(.callout).foregroundStyle(.red) }
            Spacer()
            TextField("Mac address", text: $address)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .accessibilityLabel("Mac address")
        }
        .padding(28)
        .onAppear { focused = true }
    }

    @MainActor
    private func pair(_ digits: String) async {
        busy = true
        error = nil
        Door.address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let problem = await Door.pair(code: digits)
        busy = false
        if let problem {
            error = problem
            code = ""
            focused = true
        } else {
            done()
        }
    }
}
