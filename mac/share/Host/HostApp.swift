import AppKit

/// Only a home for the share extension: started, it says what it is for and quits.
@main
enum HostApp {
    static func main() {
        let app = NSApplication.shared
        let a = NSAlert()
        a.messageText = "Glass House Share"
        a.informativeText = "This app only carries \"Glass House\" in the Share menu: choose Share › Glass House in Safari or any app to save a link to its Library."
        a.runModal()
        app.terminate(nil)
    }
}
