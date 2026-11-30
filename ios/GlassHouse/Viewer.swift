import AVFoundation
import QuickLook
import UIKit

/// The phone app's own viewer for what the house sends (Stage 19, RV-2/RV-4/RV-5). The chat page
/// hands over a file's address (window.webkit.messageHandlers.open); the app fetches it through the
/// door with its token (which never reaches the page) and shows it in QuickLook: a report (PDF)
/// with its links, a video or a sound in the system player (sound even with the ring switch off,
/// scrubbing, full screen), a picture to zoom. The page is told how it went, so a file that can't
/// be fetched is said plainly instead of opening empty.
@MainActor
final class Viewer: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    static let shared = Viewer()
    private var item: URL?
    private var category: AVAudioSession.Category?
    private let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("files")

    func open(_ body: [String: Any], from page: Pane) {
        guard let path = body["path"] as? String, let given = body["name"] as? String,
              let base = Door.base, let url = URL(string: path, relativeTo: base)?.absoluteURL
        else { return }
        let name = (given as NSString).lastPathComponent
        let kind = body["kind"] as? String ?? "file"
        benchLog("viewer: fetching \(name) (\(kind))")
        Task {
            var req = URLRequest(url: url, timeoutInterval: 180)
            if let token = Door.token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
            do {
                let (tmp, resp) = try await URLSession.shared.download(for: req)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                guard status == 200 else {
                    return tell(page, ok: false, name: name, error: status == 404 ? "it is no longer there" : "the house answered \(status)")
                }
                try? FileManager.default.removeItem(at: cache)
                let dir = cache.appendingPathComponent(UUID().uuidString)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let dest = dir.appendingPathComponent(name)
                try FileManager.default.moveItem(at: tmp, to: dest)
                show(dest, kind: kind)
                tell(page, ok: true, name: name)
            } catch {
                tell(page, ok: false, name: name, error: error.localizedDescription)
            }
        }
    }

    private func show(_ file: URL, kind: String) {
        item = file
        if kind == "video" || kind == "audio" {
            // a video's sound plays even with the ring switch on silent, like the system's players
            let s = AVAudioSession.sharedInstance()
            if category == nil { category = s.category }
            try? s.setCategory(.playback, mode: .moviePlayback)
            try? s.setActive(true)
        }
        let ql = QLPreviewController()
        ql.dataSource = self
        ql.delegate = self
        // over the page, not instead of it: the page stays visible underneath, so it doesn't
        // reconnect and redraw (losing his place in Mail) or tell the house he left
        ql.modalPresentationStyle = .overFullScreen
        guard var top = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        top.present(ql, animated: true)
        benchLog("viewer: showing \(file.lastPathComponent)")
    }

    private func tell(_ page: Pane, ok: Bool, name: String, error: String? = nil) {
        var r: [String: Any] = ["ok": ok, "name": name]
        if let error { r["error"] = error }
        guard let data = try? JSONSerialization.data(withJSONObject: r), let json = String(data: data, encoding: .utf8) else { return }
        page.call("window.glassHouseOpened && window.glassHouseOpened(\(json))")
    }

    nonisolated func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

    nonisolated func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        MainActor.assumeIsolated { (item ?? URL(fileURLWithPath: "/dev/null")) as NSURL }
    }

    nonisolated func previewControllerDidDismiss(_ controller: QLPreviewController) {
        MainActor.assumeIsolated {
            if let c = category {
                // back to what the app had (the chat's mic and spoken replies set their own)
                try? AVAudioSession.sharedInstance().setCategory(c)
                category = nil
            }
        }
    }
}
