// The Mac app's own viewer for what the house sends (Stage 19, RV-2/RV-4/RV-5). The chat page
// hands over a file's address (window.webkit.messageHandlers.open); the app fetches it through the
// keeper's relay into its cache and shows it in a window of its own:
//   a report (PDF) in PDFKit, with its links opening in the browser;
//   a video or a sound in AVKit's player, with sound, scrubbing and full screen;
//   a picture, or anything else, in QuickLook.
// The page is told how it went (window.glassHouseOpened), so a file that can't be fetched is said
// plainly instead of opening empty.

import AVKit
import AppKit
import PDFKit
import Quartz
import WebKit

final class FileViewer: NSObject, WKScriptMessageHandler, NSWindowDelegate {
    private var window: NSWindow?
    private var player: AVPlayer?
    private let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("com.glasshouse.app/files")

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let path = body["path"] as? String,
              let given = body["name"] as? String, let page = message.webView,
              let url = URL(string: path, relativeTo: page.url)?.absoluteURL
        else { return }
        let name = (given as NSString).lastPathComponent
        let kind = body["kind"] as? String ?? "file"
        debug("viewer: fetching \(name) (\(kind))")
        URLSession.shared.downloadTask(with: authorized(url, timeout: 120)) { [weak self] tmp, resp, err in
            guard let self else { return }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            var file: URL?
            var problem = err?.localizedDescription
            if let tmp, status == 200 {
                // one folder per opening, the last one's left for the next to clear
                try? FileManager.default.removeItem(at: self.cache)
                let dir = self.cache.appendingPathComponent(UUID().uuidString)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(name)
                do {
                    try FileManager.default.moveItem(at: tmp, to: dest)
                    file = dest
                } catch { problem = error.localizedDescription }
            } else if problem == nil {
                problem = status == 404 ? "it is no longer there" : "the house answered \(status)"
            }
            DispatchQueue.main.async {
                if let file {
                    self.show(file, kind: kind)
                    self.tell(page, ok: true, name: name)
                } else {
                    debug("viewer: \(name) not fetched: \(problem ?? "?")")
                    self.tell(page, ok: false, name: name, error: problem)
                }
            }
        }.resume()
    }

    private func tell(_ page: WKWebView, ok: Bool, name: String, error: String? = nil) {
        var r: [String: Any] = ["ok": ok, "name": name]
        if let error { r["error"] = error }
        guard let data = try? JSONSerialization.data(withJSONObject: r), let json = String(data: data, encoding: .utf8) else { return }
        page.evaluateJavaScript("window.glassHouseOpened && window.glassHouseOpened(\(json))") { _, _ in }
    }

    private func show(_ file: URL, kind: String) {
        player?.pause()
        player = nil
        let screen = (NSApp.mainWindow ?? NSApp.windows.first)?.screen ?? NSScreen.main
        let room = screen?.visibleFrame.insetBy(dx: 40, dy: 40) ?? NSRect(x: 0, y: 0, width: 1200, height: 900)
        var size = NSSize(width: 820, height: room.height)
        let view: NSView
        switch kind {
        case "pdf":
            let pdf = PDFView()
            pdf.document = PDFDocument(url: file)
            pdf.autoScales = true
            pdf.displayMode = .singlePageContinuous
            pdf.backgroundColor = NSColor(white: 0.93, alpha: 1)
            view = pdf
            debug("viewer: pdf, \(pdf.document?.pageCount ?? 0) pages")
        case "video", "audio":
            let p = AVPlayer(url: file)
            let v = AVPlayerView()
            v.player = p
            v.controlsStyle = kind == "audio" ? .inline : .floating
            v.showsFullScreenToggleButton = true
            player = p
            view = v
            let track = AVURLAsset(url: file).tracks(withMediaType: .video).first
            let natural = track.map { $0.naturalSize.applying($0.preferredTransform) }
            if kind == "video", let n = natural, n.width != 0 {
                let w = min(abs(n.width), room.width, 1280)
                size = NSSize(width: w, height: w * abs(n.height) / abs(n.width))
            } else {
                size = NSSize(width: 560, height: 120)
            }
            p.play()
            debug("viewer: playing \(file.lastPathComponent), audio tracks \(AVURLAsset(url: file).tracks(withMediaType: .audio).count)")
        default:
            let q = QLPreviewView(frame: .zero, style: .normal)!
            q.previewItem = file as NSURL
            q.autostarts = true
            view = q
            if kind == "image", let img = NSImage(contentsOf: file), img.size.width > 0 {
                let scale = min(1, room.width / img.size.width, room.height / img.size.height)
                size = NSSize(width: max(320, img.size.width * scale), height: max(240, img.size.height * scale))
            }
        }
        size.height = min(size.height, room.height)
        let w = window ?? {
            let w = NSWindow(contentRect: .zero, styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
            w.isReleasedWhenClosed = false
            w.delegate = self
            w.collectionBehavior = [.fullScreenPrimary]
            window = w
            return w
        }()
        w.title = file.lastPathComponent
        w.contentView = view
        w.setContentSize(size)
        w.setFrameOrigin(NSPoint(x: room.midX - w.frame.width / 2, y: room.midY - w.frame.height / 2))
        w.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        player?.pause()
        player = nil
        (window?.contentView as? AVPlayerView)?.player = nil
    }
}
