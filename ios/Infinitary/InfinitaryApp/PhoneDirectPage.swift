import InfinitaryKit
import Network
import SwiftUI
import WebKit

/// What the phone's own copy of a task's page says back to the Browser view: where it is, and what it refused.
@MainActor @Observable final class PhoneDirectPageModel {
    var address: String?
    var title: String?
    var refusal: String?
    @ObservationIgnored weak var webView: WKWebView?

    /// A picture of the copy as it shows now, which Point at holds.
    func snapshot(_ done: @escaping (UIImage?) -> Void) {
        guard let webView else { done(nil); return }
        webView.takeSnapshot(with: nil) { image, _ in done(image) }
    }
}

/// INFI-93's part 2: the phone's own copy of a task's page (docs/ios.md, "A task's page on the phone"). It shares
/// nothing with the app: its website data lives in memory and goes with the view, it has no script message handler, no
/// user script and no bridge, it is never a card's web view, and it keeps no download. A link to an address the phone
/// would show only as pictures stays where it is.
struct PhoneDirectPage: UIViewRepresentable {
    let url: URL
    let model: PhoneDirectPageModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        if let proxy = Self.testProxy(ProcessInfo.processInfo.environment) {
            configuration.websiteDataStore.proxyConfigurations = [proxy]
        }
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsLinkPreview = false
        webView.isInspectable = false
        model.webView = webView
        webView.load(URLRequest(url: url))
        context.coordinator.loaded = url
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.loaded != url else { return }
        context.coordinator.loaded = url
        webView.load(URLRequest(url: url))
    }

    /// The isolated phone test's network for the copy: a proxy on the test computer that answers the made-up trusted
    /// address its journey opens, since a simulator's loopback is the computer's and every other route needs a real
    /// network. A build for a device has none.
    static func testProxy(_ environment: [String: String]) -> ProxyConfiguration? {
        #if targetEnvironment(simulator)
        guard environment["INFINITARY_ISOLATED_PHONE_TEST"] == "1", let spec = environment["INFINITARY_TEST_WEB_PROXY"],
              let colon = spec.lastIndex(of: ":"), let port = NWEndpoint.Port(String(spec[spec.index(after: colon)...])) else { return nil }
        return ProxyConfiguration(httpCONNECTProxy: .hostPort(host: NWEndpoint.Host(String(spec[..<colon])), port: port))
        #else
        return nil
        #endif
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let model: PhoneDirectPageModel
        var loaded: URL?
        init(model: PhoneDirectPageModel) { self.model = model }

        /// The copy may move to another address the rule opens on this phone; anything else stays on the computer.
        private func allowed(_ url: URL?) -> Bool {
            guard let url else { return false }
            if ["about", "data", "blob"].contains(url.scheme?.lowercased() ?? "") { return true }
            if case .direct = PhoneBrowserSource.of(url.absoluteString, trusted: PhoneTrustedOrigins.saved(in: .standard),
                                                   tailnetReachable: false) { return true }
            return false
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if action.shouldPerformDownload {
                model.refusal = PhoneMessages.phoneBrowserDownloadRefused()
                decisionHandler(.cancel); return
            }
            let mainFrame = action.targetFrame?.isMainFrame ?? true
            guard allowed(action.request.url) else {
                if mainFrame { model.refusal = PhoneMessages.phoneBrowserLeftTrusted(site: action.request.url?.host() ?? "") }
                decisionHandler(.cancel); return
            }
            if mainFrame { model.refusal = nil }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
            let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
            if !response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") {
                model.refusal = PhoneMessages.phoneBrowserDownloadRefused()
                decisionHandler(.cancel); return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            model.address = webView.url?.absoluteString
            model.title = webView.title
        }

        /// A page's new window opens in the copy itself, under the same rule.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if allowed(action.request.url) { webView.load(action.request) }
            return nil
        }
    }
}
