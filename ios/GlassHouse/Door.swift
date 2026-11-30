import Foundation
import Security
import WebKit

/// The Mac's door (vm/door.mjs, served to the tailnet by `tailscale serve`) and the pairing
/// token that opens it. The token is kept in the keychain, sent as a cookie by the web views and
/// as a header by the checks here; it is never shown.
enum Door {
    // The keeper's door on your tailnet: set it in the app, or change it here
    static let defaultAddress = "https://your-mac.your-tailnet.ts.net:4873"
    static let cookieName = "glasshouse"

    static var address: String {
        get {
            let kept = UserDefaults.standard.string(forKey: "address")
            if kept == nil { return defaultAddress }
            return kept!
        }
        set { UserDefaults.standard.set(newValue, forKey: "address") }
    }

    static var base: URL? {
        URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    // MARK: the token, in the keychain

    private static let account = "pairing-token"
    private static let service = "com.anoop.glasshouse"
    /// Shared with the share extension (Stage 20), so a link shared from another app reaches the
    /// door with the same token. Tokens kept before this are moved into it on first read.
    static let sharedGroup = "YOUR_TEAM_ID.com.anoop.glasshouse.shared"

    private static func read(group: String?) -> String? {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true]
        if let group { q[kSecAttrAccessGroup as String] = group }
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static var token: String? {
        if let t = read(group: sharedGroup) { return t }
        // kept before the share extension: move it where both can read it
        guard let old = read(group: nil) else { return nil }
        keep(old)
        return old
    }

    static func keep(_ token: String?) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account]
        // every copy, in any group this app can reach
        SecItemDelete(q as CFDictionary)
        guard let token else { return }
        var add = q
        add[kSecValueData as String] = Data(token.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecAttrAccessGroup as String] = sharedGroup
        SecItemAdd(add as CFDictionary, nil)
    }

    // MARK: talking to the door

    enum Answer: Equatable {
        case open(computer: String)
        case notPaired
        case unreachable(String)
    }

    /// This phone's push token, for the keeper to send notices to (vm/apns.mjs). A Debug build's
    /// token is for Apple's sandbox.
    static func registerPush(token push: String) async {
        guard let base, let token else { return }
        var req = URLRequest(url: base.appendingPathComponent("push/register"), timeoutInterval: 10)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        #if DEBUG
        let env = "development"
        #else
        let env = "production"
        #endif
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["token": push, "env": env, "name": "Glass House on iPhone"])
        _ = try? await URLSession.shared.data(for: req)
    }

    /// Is the door there, and does it take our token?
    static func check() async -> Answer {
        guard let base, let token else { return .notPaired }
        var req = URLRequest(url: base.appendingPathComponent("door"), timeoutInterval: 8)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if status == 401 { return .notPaired }
            guard status == 200,
                  let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  json["glassHouseDoor"] as? Bool == true
            else { return .unreachable("Something else answered at \(base.host ?? "that address") (\(status)).") }
            return .open(computer: json["computer"] as? String ?? "unknown")
        } catch {
            return .unreachable(explain(error))
        }
    }

    /// Trades the code shown on the Mac for the token. Returns an error to show, or nil.
    static func pair(code: String) async -> String? {
        guard let base else { return "That address isn't a web address." }
        var req = URLRequest(url: base.appendingPathComponent("pair"), timeoutInterval: 10)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code])
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            if (resp as? HTTPURLResponse)?.statusCode == 200, let token = json?["token"] as? String {
                keep(token)
                return nil
            }
            return json?["error"] as? String ?? "The Mac did not take that code."
        } catch {
            return explain(error)
        }
    }

    /// Puts the token in the web views' cookie store, for pages, streams and the screen's socket.
    @MainActor
    static func giveCookie(to store: WKHTTPCookieStore) async {
        guard let base, let host = base.host, let token else { return }
        let cookie = HTTPCookie(properties: [
            .name: cookieName, .value: token, .domain: host, .path: "/", .secure: "TRUE",
            .expires: Date().addingTimeInterval(60 * 60 * 24 * 365),
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
        ])
        if let cookie { await store.setCookie(cookie) }
    }

    private static func explain(_ error: Error) -> String {
        switch (error as NSError).code {
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
            return "Can't find the Mac. Is Tailscale on, on this phone?"
        case NSURLErrorTimedOut, NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost:
            return "The Mac doesn't answer. Is it awake, with Glass House running?"
        case NSURLErrorNotConnectedToInternet:
            return "This phone is offline."
        default:
            return error.localizedDescription
        }
    }
}
