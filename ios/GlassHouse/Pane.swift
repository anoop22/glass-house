import SwiftUI
import WebKit

/// Stage 17: started with GLASS_HOUSE_BENCH=watch|drive (devicectl ... --environment-variables),
/// the app puts its measuring probe (tools/bench-probe.js) into both pages and prints what it
/// reports, and its own steps, with seconds since launch. Unset, nothing is added or printed.
let benchMode = ProcessInfo.processInfo.environment["GLASS_HOUSE_BENCH"]
private let launchedAt = Date()
func benchLog(_ line: String) {
    guard benchMode != nil else { return }
    fputs("[glass-house +\(String(format: "%.3f", Date().timeIntervalSince(launchedAt)))s] \(line)\n", stderr)
}

/// One web view onto a page behind the door: its computer's screen, or the chat. Both share the
/// default data store, so both carry the token cookie. Links to anywhere else open in Safari.
final class Pane: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let web: WKWebView
    private(set) var url: URL?
    /// The page has loaded since it was last asked for; it then keeps its own connection.
    private(set) var loaded = false
    private var retry: Task<Void, Never>?
    var onState: (([String: Any]) -> Void)?
    /// What the chat page says to the app (Stage 12): which view shows, whether it is working,
    /// what it is doing now, unread mail, and where the screen strip goes.
    var onShell: (([String: Any]) -> Void)?
    var onFailed: (() -> Void)?

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        // spoken replies play when they arrive, not only right after a tap
        config.mediaTypesRequiringUserActionForPlayback = []
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(WeakHandler(self), name: "computer")
        config.userContentController.add(WeakHandler(self), name: "shell")
        // reports, videos, sounds and pictures from Mail open in the system viewer (Stage 19)
        config.userContentController.add(WeakHandler(self), name: "open")
        if let mode = benchMode, let file = Bundle.main.path(forResource: "bench-probe", ofType: "js"),
           let js = try? String(contentsOfFile: file, encoding: .utf8) {
            config.userContentController.addUserScript(WKUserScript(source: "window.glassHouseBench = \"\(mode)\";\n" + js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            config.userContentController.add(WeakHandler(self), name: "bench")
        }
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.bounces = false
        // the pages lay themselves out inside the safe area (env(safe-area-inset-*))
        web.scrollView.contentInsetAdjustmentBehavior = .never
    }

    func load(_ url: URL?) {
        benchLog("load \(url?.path ?? "blank")")
        retry?.cancel()
        self.url = url
        loaded = false
        guard let url else {
            web.loadHTMLString("<body style='margin:0;background:transparent'></body>", baseURL: nil)
            return
        }
        web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
    }

    func reload() { load(url) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        benchLog("loaded \(webView.url?.path ?? "-")")
        if url != nil, webView.url?.host == url?.host { loaded = true }
    }

    /// Calls a function the page offers, if it is there.
    func call(_ js: String) { web.evaluateJavaScript(js) { _, _ in } }

    private func mine(_ u: URL?) -> Bool { u?.host == url?.host && u?.port == url?.port }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "bench" { return benchLog("bench \(url?.path ?? "") \(message.body)") }
        guard let body = message.body as? [String: Any] else { return }
        if message.name == "open" { return MainActor.assumeIsolated { Viewer.shared.open(body, from: self) } }
        if message.name == "shell" { onShell?(body) } else { onState?(body) }
    }

    // Not loaded: try again shortly while this is still the page wanted, and let the app check
    // whether the door itself is the problem.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        benchLog("load failed \(url?.path ?? "-"): \(error.localizedDescription)")
        if (error as NSError).code == NSURLErrorCancelled { return }
        onFailed?()
        let wanted = url
        retry = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled, self?.url == wanted { self?.load(wanted) }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // the door refusing a page means the token is no longer good: the app goes back to pairing
        let code = (response.response as? HTTPURLResponse)?.statusCode ?? 200
        if response.isForMainFrame, code == 401 { onFailed?() }
        // an error instead of the page (nothing to serve yet): not shown; try again shortly
        if response.isForMainFrame, code >= 500 {
            decisionHandler(.cancel)
            onFailed?()
            let wanted = url
            retry = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled, self?.url == wanted { self?.load(wanted) }
            }
            return
        }
        decisionHandler(.allow)
    }

    // iOS can kill a web view's process while the app is put away; load the page again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        benchLog("web content process ended \(url?.path ?? "-")")
        reload()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = action.request.url else { return decisionHandler(.cancel) }
        // a frame inside its own page loads there (the screen page hosts Glass's viewer, Stage 23);
        // only the pane's own page going somewhere else opens outside the app
        if mine(u) || u.scheme == "about" || action.targetFrame?.isMainFrame == false {
            decisionHandler(.allow)
        } else {
            UIApplication.shared.open(u)
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { UIApplication.shared.open(u) }
        return nil
    }

    // confirm() in the page
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        top()?.present(alert, animated: true) ?? completionHandler(false)
    }

    // The chat's mic (Stage 6): granted to pages behind the door only, so WebKit asks nothing
    // more; iOS asks once whether Glass House may use the microphone (answered on his phone).
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host == url?.host && type == .microphone ? .grant : .deny)
    }

    private func top() -> UIViewController? {
        var vc = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow?.rootViewController }.first
        while let next = vc?.presentedViewController { vc = next }
        return vc
    }
}

/// The content controller keeps its handlers alive; this keeps it from keeping the pane alive.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(c, didReceive: message)
    }
}

struct PaneView: UIViewRepresentable {
    let pane: Pane
    func makeUIView(context: Context) -> WKWebView { pane.web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
