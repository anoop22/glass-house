// Notices on the phone (SF-7). When it speaks first and Anoop isn't looking, the keeper on his Mac
// sends an Apple push (vm/apns.mjs). This file asks iOS for notices once (the prompt is his to
// answer), hands the Mac this phone's push token through the door, and opens the conversation a
// tapped notice belongs to.
import SwiftUI
import UIKit
import UserNotifications

extension Notification.Name {
    static let openConversation = Notification.Name("GlassHouseOpenConversation")
}

final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// What a tapped notice opens, as the page's query: ("mail", id) for a message in its
    /// mailbox, or ("open", file) for a conversation. Kept until the chat is up.
    static var pending: URLQueryItem?

    func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    /// Asked once paired: iOS shows its prompt the first time only.
    static func ask() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
        }
    }

    func application(_ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        let hex = token.map { String(format: "%02x", $0) }.joined()
        Task { await Door.registerPush(token: hex) }
    }

    func application(_ app: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NSLog("Glass House: push registration failed: \(error.localizedDescription)")
    }

    // In front, he is looking already: the chat shows it; no banner over it.
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification) async -> UNNotificationPresentationOptions {
        []
    }

    // A tapped notice opens its message in the mailbox (or, with none, its conversation).
    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
        let info = r.notification.request.content.userInfo
        let item: URLQueryItem
        if let mail = info["mail"] as? String, !mail.isEmpty { item = URLQueryItem(name: "mail", value: mail) }
        else if let session = info["session"] as? String, !session.isEmpty { item = URLQueryItem(name: "open", value: session) }
        else { return }
        await MainActor.run {
            PushDelegate.pending = item
            NotificationCenter.default.post(name: .openConversation, object: nil)
        }
    }
}
