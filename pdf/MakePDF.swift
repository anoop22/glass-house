// Make PDF (Stage 19, RV-1): turns a report the house laid out as a web page into a PDF, on its
// screen, the way a person would open it and print it. A window in the work column shows the page
// as WebKit lays it out, the print runs with its progress showing, and the finished PDF is shown
// in the same window for a few seconds before it closes. Links stay links: WebKit prints them as
// link annotations, and the result is checked (pages and links counted) before it is reported.
//
//   MakePDF <in.html> <out.pdf> [--hidden] [--hold seconds] [--title words]
//
// It writes <out.pdf>.json with {ok, pages, links, error} for the house, and exits.
// --hidden puts the window off the screen (the Mac, tests, GLASS_HOUSE_VISIBLE=0).
//
// A figure (Stage 15, DR-13): when <out> ends in .png it draws instead of printing. The page (a
// diagram or chart pi wrote as SVG) is laid out at its own size, kept as a picture, and the picture
// is shown in the window for a moment, so the drawing is made where he can see it.
import AppKit
import PDFKit
import WebKit

let DEBUG = ProcessInfo.processInfo.environment["GLASS_HOUSE_DEBUG"] != nil
func log(_ s: String) { if DEBUG { FileHandle.standardError.write("[makepdf] \(s)\n".data(using: .utf8)!) } }

var args = Array(CommandLine.arguments.dropFirst())
func flag(_ name: String) -> Bool {
    guard let i = args.firstIndex(of: name) else { return false }
    args.remove(at: i)
    return true
}
func option(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    let v = args[i + 1]
    args.removeSubrange(i...(i + 1))
    return v
}
let hidden = flag("--hidden")
let hold = Double(option("--hold") ?? "6") ?? 6
let title = option("--title")
guard args.count == 2 else {
    FileHandle.standardError.write("usage: MakePDF <in.html> <out.pdf> [--hidden] [--hold s] [--title words]\n".data(using: .utf8)!)
    exit(2)
}
let input = URL(fileURLWithPath: args[0]).standardizedFileURL
let output = URL(fileURLWithPath: args[1]).standardizedFileURL
let drawing = output.pathExtension.lowercased() == "png"

func finish(_ r: [String: Any]) -> Never {
    if let d = try? JSONSerialization.data(withJSONObject: r) {
        try? d.write(to: URL(fileURLWithPath: output.path + ".json"))
        FileHandle.standardOutput.write(d)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    }
    exit((r["ok"] as? Bool) == true ? 0 : 1)
}

final class Maker: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let paper = NSSize(width: 612, height: 792) // US Letter

    func applicationDidFinishLaunching(_ n: Notification) {
        // the work column on the right of its screen (house/workwin.mjs), or off the screen
        let vis = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1024, height: 740)
        let x = vis.minX + min(500, vis.width / 2)
        var frame = NSRect(x: x, y: vis.minY + 40, width: vis.maxX - x, height: vis.height - 40)
        if hidden { frame.origin = NSPoint(x: -10000, y: -10000) }
        window = NSWindow(contentRect: frame, styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        window.title = drawing ? "Drawing: \(title ?? "a figure")" : "Making the PDF: \(title ?? input.deletingPathExtension().lastPathComponent)"
        window.isReleasedWhenClosed = false
        // laid out at the paper's width, so what shows is what prints
        web = WKWebView(frame: NSRect(origin: .zero, size: NSSize(width: drawing ? 900 : paper.width, height: frame.height)))
        web.navigationDelegate = self
        let holder = NSView(frame: NSRect(origin: .zero, size: frame.size))
        web.autoresizingMask = [.height]
        holder.addSubview(web)
        window.contentView = holder
        if hidden { window.orderBack(nil) } else { window.orderFrontRegardless() }
        web.loadFileURL(input, allowingReadAccessTo: input.deletingLastPathComponent())
        DispatchQueue.main.asyncAfter(deadline: .now() + 90) { finish(["ok": false, "error": "timed out laying out the page"]) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(["ok": false, "error": error.localizedDescription])
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        log("laid out; printing")
        // a moment for images and fonts, and for a person watching to see the page
        DispatchQueue.main.asyncAfter(deadline: .now() + (hidden ? 0.5 : 2.5)) { drawing ? self.draw() : self.print() }
    }

    func print() {
        try? FileManager.default.removeItem(at: output)
        let info = NSPrintInfo(dictionary: [:])
        info.paperSize = paper
        info.topMargin = 40
        info.bottomMargin = 40
        info.leftMargin = 0
        info.rightMargin = 0
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = output
        let op = web.printOperation(with: info)
        op.showsPrintPanel = false
        op.showsProgressPanel = !hidden
        // WebKit prints blank pages unless its print view has a size
        op.view?.frame = NSRect(origin: .zero, size: NSSize(width: paper.width, height: paper.height))
        op.runModal(for: window, delegate: self, didRun: #selector(printed(_:success:contextInfo:)), contextInfo: nil)
    }

    // A figure: the page at its own size, kept as a PNG (twice the points, for print), then shown.
    func draw() {
        web.evaluateJavaScript("(() => { const e = document.getElementById('figure') || document.body; const r = e.getBoundingClientRect(); return [Math.ceil(r.right), Math.ceil(r.bottom)]; })()") { v, _ in
            let wh = (v as? [Double]) ?? [900, 600]
            let size = NSSize(width: min(wh[0], 2400), height: min(max(wh[1], 50), 3000))
            self.web.setFrameSize(size)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                let conf = WKSnapshotConfiguration()
                conf.rect = NSRect(origin: .zero, size: size)
                conf.snapshotWidth = NSNumber(value: Double(size.width) * 2)
                self.web.takeSnapshot(with: conf) { image, error in
                    guard let image = image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                          let png = rep.representation(using: .png, properties: [:]) else {
                        finish(["ok": false, "error": error?.localizedDescription ?? "the drawing was not kept"])
                    }
                    do { try png.write(to: output) } catch { finish(["ok": false, "error": error.localizedDescription]) }
                    log("drew \(Int(size.width))x\(Int(size.height))")
                    let result: [String: Any] = ["ok": true, "pages": 1, "links": 0, "width": Int(size.width), "height": Int(size.height), "bytes": png.count]
                    if hidden { finish(result) }
                    self.window.title = "Drawn: \(output.lastPathComponent)"
                    let view = NSImageView(frame: self.window.contentView!.bounds)
                    view.autoresizingMask = [.width, .height]
                    view.imageScaling = .scaleProportionallyUpOrDown
                    view.image = NSImage(data: png)
                    self.window.contentView = view
                    self.window.orderFrontRegardless()
                    DispatchQueue.main.asyncAfter(deadline: .now() + hold) { finish(result) }
                }
            }
        }
    }

    @objc func printed(_ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) {
        guard success, let doc = PDFDocument(url: output), doc.pageCount > 0 else {
            finish(["ok": false, "error": "the print did not make a PDF"])
        }
        var links = 0
        for i in 0..<doc.pageCount {
            links += doc.page(at: i)?.annotations.filter { $0.url != nil || $0.action is PDFActionURL }.count ?? 0
        }
        log("made \(doc.pageCount) pages, \(links) links")
        let result: [String: Any] = ["ok": true, "pages": doc.pageCount, "links": links, "bytes": (try? FileManager.default.attributesOfItem(atPath: output.path)[.size] as? Int) ?? 0]
        if hidden { finish(result) }
        // the finished PDF, shown where the page was
        window.title = "PDF made: \(output.lastPathComponent) · \(doc.pageCount) pages"
        let view = PDFView(frame: window.contentView!.bounds)
        view.autoresizingMask = [.width, .height]
        view.document = doc
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        window.contentView = view
        window.orderFrontRegardless()
        // a slow scroll through it, so the pages are seen
        let steps = max(1, Int(hold * 2))
        for s in 1...steps {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(s) * hold / Double(steps)) {
                let page = min(doc.pageCount - 1, s * doc.pageCount / steps)
                if let p = doc.page(at: page) { view.go(to: p) }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + hold + 0.5) { finish(result) }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let maker = Maker()
app.delegate = maker
app.run()
