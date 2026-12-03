import AppKit
import Carbon
import Foundation
import CoreServices
import AuthenticationServices

// Registration is a separate, credential-free invocation. Merely creating or
// opening a bundle does not prove Safari can resolve its URL scheme.
if CommandLine.arguments.contains("--register-handler") {
    let app = Bundle.main.bundleURL.standardizedFileURL
    // A prior helper may still have the old executable loaded. Stop only this
    // exact local bundle before relaunching, so a rebuild actually takes effect.
    let previous = NSRunningApplication.runningApplications(withBundleIdentifier: "local.uaamoodlemcp.authcallback")
        .filter { $0.bundleURL?.standardizedFileURL == app && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
    for process in previous { process.terminate() }
    let deadline = Date().addingTimeInterval(5)
    while previous.contains(where: { !$0.isTerminated }) && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    guard previous.allSatisfy({ $0.isTerminated }) else { exit(78) }
    guard app.pathExtension == "app",
          Bundle.main.bundleIdentifier == "local.uaamoodlemcp.authcallback",
          LSRegisterURL(app as CFURL, true) == noErr,
          LSSetDefaultHandlerForURLScheme("uaamcp" as CFString,
              "local.uaamoodlemcp.authcallback" as CFString) == noErr,
          let registered = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "uaamcp://probe")!),
          registered.standardizedFileURL.resolvingSymlinksInPath() == app.resolvingSymlinksInPath()
    else { exit(78) }
    exit(0)
}

// Own-scheme receiver only. The token stays in memory and is sent to the active
// loopback helper; it is never written to disk, copied to the clipboard or logged.
private struct LoopbackConfig: Decodable {
    let endpoint: String
    let expiresAt: TimeInterval
    let launchUrl: String?
}

private final class CallbackDelegate: NSObject, NSApplicationDelegate, URLSessionTaskDelegate, ASWebAuthenticationPresentationContextProviding {
    private var processing = false
    private var authentication: ASWebAuthenticationSession?
    private let anchor = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 240),
                                  styleMask: [.titled], backing: .buffered, defer: false)

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        return anchor
    }

    private func startSignIn() {
        guard authentication == nil, let (config, _) = readConfig(),
              let raw = config.launchUrl,
              let components = URLComponents(string: raw),
              components.scheme == "https", components.host == "aulavirtual.uaa.mx",
              components.port == nil, components.user == nil, components.password == nil,
              components.fragment == nil, components.path == "/admin/tool/mobile/launch.php",
              let items = components.queryItems, items.count == 3,
              items.first(where: { $0.name == "service" })?.value == "moodle_mobile_app",
              items.first(where: { $0.name == "urlscheme" })?.value == "uaamcp",
              let passport = items.first(where: { $0.name == "passport" })?.value,
              passport.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let url = components.url
        else { finish(false); return }
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "uaamcp") { callback, _ in
            DispatchQueue.main.async {
                self.authentication = nil
                guard let callback = callback else { self.finish(false); return }
                self.forwardCallback(callback.absoluteString)
            }
        }
        authentication = session
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        anchor.center()
        NSApplication.shared.activate(ignoringOtherApps: true)
        if !session.start() { authentication = nil; finish(false) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(receiveURL(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { _ in
            if !self.processing && self.readConfig() == nil {
                NSApplication.shared.terminate(nil)
            }
        }
    }

    private func readConfig() -> (LoopbackConfig, URL)? {
        guard let file = Bundle.main.url(forResource: "loopback", withExtension: "json"),
              let data = try? Data(contentsOf: file),
              let config = try? JSONDecoder().decode(LoopbackConfig.self, from: data),
              config.expiresAt > Date().timeIntervalSince1970,
              config.expiresAt <= Date().timeIntervalSince1970 + 901,
              let url = URL(string: config.endpoint),
              url.scheme == "http", url.host == "127.0.0.1",
              let port = url.port, port > 0, port <= 65535,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.range(of: "^/[a-f0-9]{64}$", options: .regularExpression) != nil
        else { return nil }
        return (config, url)
    }

    private func finish(_ success: Bool) {
        DispatchQueue.main.async {
            let alert = NSAlert()
            alert.messageText = success ? "Moodle authentication complete" : "Moodle authentication was not validated"
            alert.informativeText = success
                ? "Your token was validated by Moodle and saved encrypted on this computer. Return to the terminal for the next step."
                : "Start a fresh npm run auth attempt and use the same browser profile. Check university service permissions if the failure repeats."
            alert.addButton(withTitle: "OK")
            NSApplication.shared.activate(ignoringOtherApps: true)
            alert.runModal()
            NSApplication.shared.terminate(nil)
        }
    }

    @objc func receiveURL(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        guard !processing else { return }
        guard let callback = event.paramDescriptor(forKeyword: keyDirectObject)?.stringValue else { return }
        if callback == "uaamcp://login" { startSignIn(); return }
        if callback == "uaamcp://check" {
            let alert = NSAlert()
            alert.messageText = "Moodle callback app opened successfully"
            alert.informativeText = "macOS can open the local callback app. No Moodle login was attempted and no token was received. Close this message, then return to the local authentication page."
            alert.addButton(withTitle: "OK")
            NSApplication.shared.activate(ignoringOtherApps: true)
            alert.runModal()
            NSApplication.shared.terminate(nil)
            return
        }
        forwardCallback(callback)
    }

    private func forwardCallback(_ callback: String) {
        guard !processing else { return }
        guard
              callback.utf8.count <= 8192,
              callback.range(of: "^uaamcp://token=[A-Za-z0-9+/=]+$", options: .regularExpression) != nil,
              let (_, endpoint) = readConfig(),
              let body = try? JSONSerialization.data(withJSONObject: ["callback": callback])
        else { finish(false); return }
        processing = true
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 90
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("http://127.0.0.1:\(endpoint.port!)", forHTTPHeaderField: "Origin")
        request.httpBody = body
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        session.dataTask(with: request) { _, response, error in
            session.finishTasksAndInvalidate()
            self.finish(error == nil && (response as? HTTPURLResponse)?.statusCode == 200)
        }.resume()
    }
}

let application = NSApplication.shared
private let delegate = CallbackDelegate()
application.delegate = delegate
application.setActivationPolicy(.accessory)
application.run()
