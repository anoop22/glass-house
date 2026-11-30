import AppKit
import UniformTypeIdentifiers

/// "Glass House" in the Mac's Share menu (Stage 20, SL-2): the shared link, a note field, Save.
/// The link goes to the keeper (on this Mac, 127.0.0.1:4871, or through the Mac Studio's door),
/// which keeps it at once and hands it to the house's Library, even while the house is busy.
final class ShareViewController: NSViewController {
    private var url: URL?
    private var sharedText: String?
    private let titleLabel = NSTextField(labelWithString: "Glass House")
    private let linkLabel = NSTextField(labelWithString: "")
    private let note = NSTextField(string: "")
    private let status = NSTextField(labelWithString: "Saved to its Library, read on its screen.")
    private let save = NSButton(title: "Save", target: nil, action: nil)

    override func loadView() {
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 170))
        titleLabel.font = .boldSystemFont(ofSize: 14)
        linkLabel.lineBreakMode = .byTruncatingMiddle
        linkLabel.textColor = .secondaryLabelColor
        note.placeholderString = "Add a note (optional)"
        status.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 11)
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelTapped))
        cancel.keyEquivalent = "\u{1b}"
        save.target = self
        save.action = #selector(saveTapped)
        save.keyEquivalent = "\r"
        save.isEnabled = false
        let buttons = NSStackView(views: [status, NSView(), cancel, save])
        let stack = NSStackView(views: [titleLabel, linkLabel, note, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        stack.translatesAutoresizingMaskIntoConstraints = false
        v.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: v.leadingAnchor), stack.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            stack.topAnchor.constraint(equalTo: v.topAnchor), stack.bottomAnchor.constraint(equalTo: v.bottomAnchor),
            note.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
            buttons.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
            linkLabel.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32),
        ])
        view = v
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        Task { @MainActor in
            let found = await Self.sharedLink(items)
            url = found?.url
            sharedText = found?.text
            linkLabel.stringValue = found?.url.absoluteString ?? "There's no web link in what was shared."
            if let t = items.compactMap({ $0.attributedContentText?.string }).first(where: { !$0.isEmpty }) { titleLabel.stringValue = t }
            save.isEnabled = found != nil
        }
    }

    @objc private func cancelTapped() {
        extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }

    @objc private func saveTapped() {
        guard let url else { return }
        save.isEnabled = false
        status.stringValue = "Sending…"
        // Stage 23: with its computer on the Mac Studio, the link goes to that keeper's door with the
        // pairing token, both put in the extension by build.sh (door.json); else to this Mac's keeper
        let door = Bundle.main.url(forResource: "door", withExtension: "json")
            .flatMap { try? Data(contentsOf: $0) }
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] }
        let base = door?["url"].flatMap { URL(string: $0.hasSuffix("/") ? $0 : $0 + "/") }
        var req = URLRequest(url: base?.appendingPathComponent("api/library/share") ?? URL(string: "http://127.0.0.1:4871/api/library/share")!,
                             timeoutInterval: 10)
        if base != nil, let t = door?["token"] { req.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["url": url.absoluteString, "from": "Mac"]
        let typed = note.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty { body["note"] = typed }
        if titleLabel.stringValue != "Glass House" { body["title"] = titleLabel.stringValue }
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        Task { @MainActor in
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    extensionContext?.completeRequest(returningItems: nil)
                } else {
                    let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                    status.stringValue = json?["error"] as? String ?? "The keeper said no."
                    save.isEnabled = true
                }
            } catch {
                status.stringValue = base == nil ? "Glass House isn't running on this Mac (open it once)." : "Can't reach the Mac Studio just now."
                save.isEnabled = true
            }
        }
    }

    static func sharedLink(_ items: [NSExtensionItem]) async -> (url: URL, text: String?)? {
        let providers = items.flatMap { $0.attachments ?? [] }
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if let item = try? await p.loadItem(forTypeIdentifier: UTType.url.identifier) {
                let u = (item as? URL) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                if let u, u.scheme?.hasPrefix("http") == true { return (u, nil) }
            }
        }
        for p in providers where p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            if let t = try? await p.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String,
               let d = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue),
               let u = d.firstMatch(in: t, range: NSRange(t.startIndex..., in: t))?.url, u.scheme?.hasPrefix("http") == true {
                return (u, t)
            }
        }
        return nil
    }
}
