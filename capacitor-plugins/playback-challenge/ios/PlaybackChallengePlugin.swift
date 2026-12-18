/**
 * Capacitor iOS counterpart to android PlaybackChallengePlugin.java.
 *
 * Setup (after `npx cap add ios`):
 * 1. Add this file to the App target in Xcode.
 * 2. Register: in AppDelegate.swift bridge?.registerPluginInstance(PlaybackChallengePlugin())
 *    or use CAP_PLUGIN macro per Capacitor 8 docs.
 * 3. npx cap sync ios
 */
import Foundation
import Capacitor
import WebKit

@objc(PlaybackChallengePlugin)
public class PlaybackChallengePlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandler {
    public let identifier = "PlaybackChallengePlugin"
    public let jsName = "PlaybackChallenge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "requestToken", returnType: CAPPluginReturnPromise)
    ]

    private var pendingCall: CAPPluginCall?
    private var dialog: UIViewController?
    private var webView: WKWebView?
    private var timeoutWorkItem: DispatchWorkItem?

    @objc func requestToken(_ call: CAPPluginCall) {
        if pendingCall != nil {
            call.reject("Challenge already in progress")
            return
        }
        pendingCall = call
        DispatchQueue.main.async { [weak self] in
            self?.presentChallenge()
        }
        let work = DispatchWorkItem { [weak self] in
            self?.finishError("challenge timed out")
        }
        timeoutWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 90, execute: work)
    }

    private func presentChallenge() {
        guard let html = loadChallengeHtml() else {
            finishError("challenge page missing from app bundle")
            return
        }
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        controller.add(self, name: "playbackChallenge")
        config.userContentController = controller
        config.preferences.javaScriptEnabled = true

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.loadHTMLString(html, baseURL: URL(string: "https://monochrome.st/")!)
        webView = wv

        let vc = UIViewController()
        vc.view.backgroundColor = UIColor.black.withAlphaComponent(0.6)
        let container = UIView()
        container.backgroundColor = UIColor.secondarySystemBackground
        container.layer.cornerRadius = 12
        container.translatesAutoresizingMaskIntoConstraints = false
        wv.translatesAutoresizingMaskIntoConstraints = false
        vc.view.addSubview(container)
        container.addSubview(wv)
        NSLayoutConstraint.activate([
            container.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor, constant: 16),
            container.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor, constant: -16),
            container.bottomAnchor.constraint(equalTo: vc.view.safeAreaLayoutGuide.bottomAnchor, constant: -110),
            container.heightAnchor.constraint(equalToConstant: 120),
            wv.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 8),
            wv.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -8),
            wv.topAnchor.constraint(equalTo: container.topAnchor, constant: 8),
            wv.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -8),
        ])
        dialog = vc
        bridge?.viewController?.present(vc, animated: true)
    }

    private func loadChallengeHtml() -> String? {
        if let url = Bundle.main.url(forResource: "challenge", withExtension: "html") {
            return try? String(contentsOf: url, encoding: .utf8)
        }
        if let url = Bundle.main.url(forResource: "challenge", withExtension: "html", subdirectory: "public") {
            return try? String(contentsOf: url, encoding: .utf8)
        }
        return nil
    }

    public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "playbackChallenge", let json = message.body as? String else { return }
        handleBridge(json)
    }

    private func handleBridge(_ json: String) {
        guard let data = json.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["type"] as? String == "monochrome-challenge",
              let state = obj["state"] as? String else { return }
        if state == "done", let token = obj["token"] as? String, !token.isEmpty {
            finishToken(token)
        } else if state == "error" {
            finishError("challenge error")
        }
    }

    private func finishToken(_ token: String) {
        timeoutWorkItem?.cancel()
        let call = pendingCall
        pendingCall = nil
        dismiss()
        call?.resolve(["token": token])
    }

    private func finishError(_ message: String) {
        timeoutWorkItem?.cancel()
        let call = pendingCall
        pendingCall = nil
        dismiss()
        call?.reject(message)
    }

    private func dismiss() {
        dialog?.dismiss(animated: true)
        dialog = nil
        webView = nil
    }
}