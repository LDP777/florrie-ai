import UIKit
import Capacitor
import AuthenticationServices

// Kept in this target's existing source file so registration does not depend
// on a generated Capacitor plugin list or a package-install side effect.
@objc(FlorrieAppleAuth)
final class FlorrieAppleAuth: CAPPlugin, CAPBridgedPlugin {
    let identifier = "FlorrieAppleAuth"
    let jsName = "FlorrieAppleAuth"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "checkCredential", returnType: CAPPluginReturnPromise)]
    private var observer: NSObjectProtocol?

    override func load() {
        observer = NotificationCenter.default.addObserver(
            forName: ASAuthorizationAppleIDProvider.credentialRevokedNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            // The notification has no user ID. JavaScript rechecks the current
            // Apple session rather than signing out an unrelated account.
            self?.notifyListeners("credentialsChanged", data: [:])
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    @objc func checkCredential(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), !userId.isEmpty, userId.count <= 256 else {
            call.reject("Apple account is unavailable.")
            return
        }
        ASAuthorizationAppleIDProvider().getCredentialState(forUserID: userId) { state, error in
            DispatchQueue.main.async {
                guard error == nil else {
                    call.reject("Apple credential status is unavailable.")
                    return
                }
                let value: String
                switch state {
                case .authorized: value = "authorized"
                case .revoked: value = "revoked"
                case .notFound: value = "not_found"
                case .transferred: value = "transferred"
                @unknown default: value = "unknown"
                }
                call.resolve(["state": value])
            }
        }
    }
}

final class FlorrieBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(FlorrieAppleAuth())
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let appWindow = UIWindow(windowScene: windowScene)
        window = appWindow
        // Plugins that still consult UIApplicationDelegate.window must see the
        // same scene-owned window, rather than creating a second window.
        (UIApplication.shared.delegate as? AppDelegate)?.window = appWindow
        appWindow.rootViewController = FlorrieBridgeViewController()

        // Register cold-start link delivery before the bridge first appears.
        // Capacitor waits for its plugins to load before forwarding those links.
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        appWindow.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        if let appDelegate = UIApplication.shared.delegate as? AppDelegate,
           appDelegate.window === window {
            appDelegate.window = nil
        }
        window = nil
    }
}
