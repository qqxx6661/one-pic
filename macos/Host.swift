import AppKit
import WebKit
import AVKit

// Only the bundled page has a message channel. Requests contain actions and opaque IDs.
@main @MainActor
final class Host: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    private var window: NSWindow?
    private let page = URL(string: "onepic-media://app/index.html")!
    private let images = ImageHandler()
    private lazy var folders = Folders(images: images)
    private var busy = false
    private var loaded = false
    private var movie: NSWindow?
    private let player = AVPlayerView()

    static func main() {
        let application = NSApplication.shared
        let host = Host()
        application.setActivationPolicy(.regular)
        application.delegate = host
        withExtendedLifetime(host) { application.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let source = Bundle.main.url(forResource: "OnePic", withExtension: "html"),
              let html = try? Data(contentsOf: source) else {
            NSApp.terminate(nil)
            return
        }
        images.page = (page, html)
        let menu = NSMenu()
        let appMenu = NSMenu(title: "One Pic")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "退出 One Pic", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "编辑")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        for (label, command, key) in [("全选", "selectAll:", "a"), ("拷贝", "copy:", "c"),
                                       ("剪切", "cut:", "x"), ("粘贴", "paste:", "v")] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(command), keyEquivalent: key)
        }
        let windows = NSMenu(title: "窗口")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = windows
        windows.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = menu

        let settings = WKWebViewConfiguration()
        settings.setURLSchemeHandler(images, forURLScheme: "onepic-media")
        settings.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "library")
        let webView = WKWebView(frame: .zero, configuration: settings)
        webView.navigationDelegate = self
        let frame = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1200, height: 800)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: min(1220, frame.width * 0.9), height: min(850, frame.height * 0.86)),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
        )
        self.window = window
        window.delegate = self
        window.title = "One Pic"
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 680, height: 480)
        window.contentView = webView
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        webView.load(URLRequest(url: page))
        #if MAC_SMOKE
        Task { await exerciseWindow(webView, player: player) }
        #endif
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        #if MAC_SMOKE
        print("Navigation", action.request.url?.absoluteString ?? "none", action.targetFrame?.isMainFrame ?? false)
        #endif
        guard action.targetFrame?.isMainFrame == true, action.request.url == page else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func applicationWillTerminate(_ notification: Notification) {
        player.player?.pause()
        folders.close()
    }

    #if MAC_SMOKE
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print("Provisional loading error", error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        print("Loading error", error)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        print("WebView ready", webView.frame)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        print("WebKit process terminated")
    }
    #endif

    private func choose(_ window: NSWindow) async -> URL? {
        #if MAC_SMOKE
        return Bundle.main.resourceURL!.appendingPathComponent("Fixture", isDirectory: true)
        #else
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = false
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = false
        panel.prompt = "添加到图库"
        panel.message = "只读浏览这个文件夹和子文件夹。不会上传、复制或修改原件。"
        let outcome = await panel.beginSheetModal(for: window)
        return outcome == .OK ? panel.url : nil
        #endif
    }

    private func play(_ id: String) throws {
        guard let asset = images.assets[id], asset.video, movie == nil else { throw LibraryError.invalid }
        let handle = try asset.openFile()
        defer { try? handle.close() }
        let view = player
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 880, height: 550),
                             styleMask: [.titled,.closable,.resizable], backing: .buffered, defer: false)
        panel.title = asset.file.lastPathComponent
        panel.isReleasedWhenClosed = false
        panel.contentView = view
        view.controlsStyle = .floating
        view.showsFullScreenToggleButton = true
        view.player = AVPlayer(playerItem: AVPlayerItem(asset: Images.localMovie(asset.file)))
        movie = panel
        panel.delegate = self
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        view.player?.play()
    }

    func windowWillClose(_ notification: Notification) {
        if notification.object as? NSWindow === movie {
            player.player?.pause()
            player.player = nil
            movie = nil
        } else if notification.object as? NSWindow === window {
            movie?.close()
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.webView?.url == page,
              let window, let body = message.body as? [String:String], let action = body["action"] else {
            replyHandler(nil, "无法执行请求。")
            return
        }
        guard !busy else { replyHandler(nil, LibraryError.busy.localizedDescription); return }
        busy = true
        Task { @MainActor in
            defer { busy = false }
            let id = body["id"] ?? ""
            do {
                switch action {
                case "load":
                    if !loaded { try await folders.load(); loaded = true }
                case "add", "authorize":
                    guard let url = await choose(window) else { replyHandler(nil,nil); return }
                    try await folders.attach(url, replacing: action == "add" ? nil : id)
                case "refresh": try await folders.refresh(id)
                case "remove":
                    movie?.close()
                    try folders.remove(id)
                case "play":
                    try play(id)
                    replyHandler(true,nil)
                    return
                default: throw LibraryError.invalid
                }
                replyHandler(folders.report(),nil)
            } catch {
                #if MAC_SMOKE
                print("Action error", action, error)
                #endif
                replyHandler(nil, (error as? LibraryError)?.errorDescription ?? "无法读取目录，请检查权限后重试。")
            }
        }
    }
}
