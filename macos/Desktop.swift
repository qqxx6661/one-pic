import AppKit
import WebKit
import LocalAuthentication
import Darwin

@main @MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private let child = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var partial = Data()
    private var base: URL?
    private var window: NSWindow!
    private var web: WKWebView!
    private var roots = [Root]()
    private var grants = [String:URL]()
    private var pending: Root?
    private var quitting = false
    private var lockFD: Int32 = -1
    private let key = "onepic.desktop.bookmarks"
    private let state = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("One Pic",isDirectory:true)

    static func main() {
        let app = NSApplication.shared
        let host = Desktop()
        app.setActivationPolicy(.regular)
        app.delegate = host
        withExtendedLifetime(host) { app.run() }
    }
    private func menu() {
        let menu = NSMenu()
        let app = NSMenu(title:"One Pic")
        menu.addItem(withTitle:"", action:nil, keyEquivalent:"").submenu = app
        app.addItem(withTitle:"获取管理员恢复码…",action:#selector(recover),keyEquivalent:"").target = self
        app.addItem(.separator())
        app.addItem(withTitle:"退出 One Pic",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit = NSMenu(title:"编辑")
        menu.addItem(withTitle:"",action:nil,keyEquivalent:"").submenu = edit
        for (label, name, key) in [("全选","selectAll:","a"),("拷贝","copy:","c"),("剪切","cut:","x"),("粘贴","paste:","v"),("撤销","undo:","z")] {
            edit.addItem(withTitle:label,action:NSSelectorFromString(name),keyEquivalent:key)
        }
        let windows = NSMenu(title:"窗口")
        menu.addItem(withTitle:"",action:nil,keyEquivalent:"").submenu = windows
        windows.addItem(withTitle:"关闭",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        NSApp.mainMenu = menu
    }
    @objc private func recover() {
        guard base != nil else { return }
        Task {
            let context = LAContext()
            if (try? await context.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:"为本机 One Pic 图库生成一次性管理员恢复码")) == true {
                send(["event":"recovery"])
            }
        }
    }
    private func fail(_ message: String) {
        if quitting { return }
        quitting = true
        #if MAC_SMOKE
        print("Desktop error",message)
        exit(2)
        #else
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
        #endif
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            try FileManager.default.createDirectory(at:state,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            lockFD = Darwin.open(state.appendingPathComponent("desktop.lock").path,O_RDWR|O_CREAT|O_NOFOLLOW|O_CLOEXEC,0o600)
            guard lockFD >= 0, flock(lockFD,LOCK_EX|LOCK_NB) == 0 else { fail("本机图库已在使用中，请退出其他 One Pic 窗口。"); return }
            menu()
            let frame = NSScreen.main?.visibleFrame.size ?? NSSize(width:1200,height:800)
            window = NSWindow(contentRect:NSRect(x:0,y:0,width:min(1220,frame.width*0.94),height:min(850,frame.height*0.9)),
                              styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
            window.title = "One Pic"
            window.isReleasedWhenClosed = false
            window.delegate = self
            window.contentMinSize = NSSize(width:680,height:480)
            let label = NSTextField(labelWithString:"正在打开本机图库…")
            label.alignment = .center
            label.translatesAutoresizingMaskIntoConstraints = false
            let view = window.contentView!
            view.addSubview(label)
            NSLayoutConstraint.activate([label.centerXAnchor.constraint(equalTo:view.centerXAnchor),label.centerYAnchor.constraint(equalTo:view.centerYAnchor)])
            window.center()
            window.makeKeyAndOrderFront(nil)
            NSApp.activate()
            let defaults = UserDefaults.standard
            if let data = defaults.data(forKey:key) ?? defaults.data(forKey:"onepic.bookmarks") {
                roots = try PropertyListDecoder().decode([Root].self,from:data)
            }
            var active = [[String:Any]](), offline = [String]()
            for root in roots {
                do {
                    let (url,_) = try root.restore()
                    grants[root.id] = url
                    active.append(try config(root,url))
                } catch { offline.append(root.name) }
            }
            let bin = Bundle.main.executableURL!.deletingLastPathComponent()
            let resources = Bundle.main.resourceURL!
            child.executableURL = bin.appendingPathComponent("node")
            child.currentDirectoryURL = state
            child.standardInput = input
            child.standardOutput = output
            child.arguments = ["--no-warnings",resources.appendingPathComponent("runtime/desktop.mjs").path]
            child.environment = ["PATH":bin.path+":/usr/bin:/bin","HOME":NSHomeDirectory(),"TMPDIR":NSTemporaryDirectory(),"SQLITE_TMPDIR":state.path,"LANG":"en_US.UTF-8","UV_THREADPOOL_SIZE":"3"]
            output.fileHandleForReading.readabilityHandler = { [weak self] file in
                let data = file.availableData
                if data.isEmpty { file.readabilityHandler = nil; return }
                DispatchQueue.main.async { self?.received(data) }
            }
            child.terminationHandler = { [weak self] process in
                DispatchQueue.main.async { self?.fail("本机图库服务意外退出（\(process.terminationStatus)）。请确认安装包完整并重新打开。") }
            }
            try child.run()
            Task {
                var payload:[String:Any] = ["state":state.path,"roots":active,"offline":offline]
                if defaults.data(forKey:"onepic.bookmarks") != nil && !defaults.bool(forKey:"onepic.mac.imported") {
                    payload["legacy"] = await Legacy().read()
                }
                send(payload)
            }
        } catch { fail("无法启动本机图库。请检查应用和数据目录权限。") }
    }
    private func config(_ root:Root, _ url:URL) throws -> [String:Any] {
        // Implicit security-scoped bookmark for the sandboxed child, never the browser.
        let grant = try url.bookmarkData(options:[],includingResourceValuesForKeys:nil,relativeTo:nil)
        return ["id":root.id,"name":root.name,"path":url.path,"bookmark":grant.base64EncodedString(),
                "writable":root.writeGrant == true,"preferWrite":root.writeGrant == true]
    }
    private func send(_ data:[String:Any]) {
        guard child.isRunning, var message = try? JSONSerialization.data(withJSONObject:data) else { return }
        message.append(10)
        try? input.fileHandleForWriting.write(contentsOf:message)
    }
    private func received(_ chunk:Data) {
        partial.append(chunk)
        while let end = partial.firstIndex(of:10) {
            let data = Data(partial[..<end])
            partial.removeSubrange(...end)
            guard let obj = try? JSONSerialization.jsonObject(with:data) as? [String:Any],let event = obj["event"] as? String else { continue }
            switch event {
            case "imported": UserDefaults.standard.set(true,forKey:"onepic.mac.imported")
            case "ready":
                guard base == nil, let port = obj["port"] as? Int, let secret = obj["secret"] as? String,
                      let url = URL(string:"http://127.0.0.1:\(port)/") else { return }
                base = url
                Task { await display(url,secret) }
            case "add","models": Task { await choose(models:event == "models") }
            case "remember","forget":
                guard let id = obj["id"] as? String else { break }
                if event == "remember", let root = pending, root.id == id {
                    roots.removeAll { $0.identity == root.identity }
                    roots.append(root)
                    pending = nil
                } else if event == "forget" {
                    roots.removeAll { $0.id == id }
                    grants.removeValue(forKey:id)?.stopAccessingSecurityScopedResource()
                }
                if let data = try? PropertyListEncoder().encode(roots) { UserDefaults.standard.set(data,forKey:key) }
            case "recovery":
                guard let code = obj["code"] as? String else { break }
                let alert = NSAlert()
                alert.messageText = "管理员恢复码 · 10 分钟内有效"
                let field = NSTextField(labelWithString:code)
                field.isSelectable = true
                field.frame.size = NSSize(width:320,height:24)
                alert.accessoryView = field
                alert.beginSheetModal(for:window)
            default: break
            }
        }
    }
    private func choose(models:Bool) async {
        var reply:[String:Any] = ["event":"selection"]
        defer { send(reply) }
        do {
            let url:URL
            var preferWrite = true
            #if MAC_SMOKE
            url = models ? Bundle.main.resourceURL!.appendingPathComponent("Models",isDirectory:true) : state.deletingLastPathComponent().appendingPathComponent("Fixture",isDirectory:true)
            if !FileManager.default.fileExists(atPath:url.path) {
                try FileManager.default.copyItem(at:Bundle.main.resourceURL!.appendingPathComponent("Fixture"),to:url)
            }
            #else
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = false
            panel.resolvesAliases = false
            panel.prompt = models ? "安装模型" : "添加到图库"
            panel.message = models ? "选择解压后的 One Pic 模型文件夹。只复制已验证的三个模型文件。" : "包含子文件夹。读写时删除会将原件移到图库回收站，磁盘不可写时自动只读。"
            let toggle = NSButton(checkboxWithTitle:"允许读写，可在图库文件夹中切换",target:nil,action:nil)
            toggle.state = .on
            toggle.sizeToFit()
            if !models { panel.accessoryView = toggle; panel.isAccessoryViewDisclosed = true }
            guard await panel.beginSheetModal(for:window) == .OK, let selected = panel.url else { return }
            url = selected
            preferWrite = toggle.state == .on
            #endif
            let identity = try Root.check(url)
            guard !Catalog.overlaps(url,state) else { throw LibraryError.invalid }
            let write = !models && FileManager.default.isWritableFile(atPath:url.path)
            let bookmark = try url.bookmarkData(options:write ? [.withSecurityScope] : [.withSecurityScope,.securityScopeAllowOnlyReadAccess],includingResourceValuesForKeys:nil,relativeTo:nil)
            let previous = roots.first { $0.identity == identity }
            if previous != nil { preferWrite = false }
            let root = Root(id:previous?.id ?? UUID().uuidString,name:url.lastPathComponent,bookmark:bookmark,identity:identity,writeGrant:write)
            if !models { pending = root }
            var folder = try config(root,url)
            folder["preferWrite"] = preferWrite
            reply["folder"] = folder
        } catch { reply["error"] = true }
    }
    // The temporary WebKit store has a new origin at every launch. Keep only
    // presentation preferences, never cookies, credentials or gallery content.
    private let appearanceKey = "onepic.desktop.appearance"
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "appearance", message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.host == "127.0.0.1",
              message.frameInfo.securityOrigin.port == base?.port,
              let body = message.body as? [String:String], let key = body["key"],
              let value = body["serialized"], value.utf8.count <= 256 else { return }
        switch key {
        case "theme": guard ["\"auto\"","\"light\"","\"dark\""].contains(value) else { return }
        case "disk-collapsed","disk-small": guard value == "true" || value == "false" else { return }
        case "disk-flags":
            guard let flags = try? JSONDecoder().decode([String:Bool].self,from:Data(value.utf8)),
                  Set(flags.keys) == Set(["scenes","vision","ocr","summary"]) else { return }
        default: return
        }
        var saved = UserDefaults.standard.dictionary(forKey:appearanceKey) as? [String:String] ?? [:]
        saved[key] = value
        UserDefaults.standard.set(saved,forKey:appearanceKey)
    }
    private func display(_ url:URL,_ secret:String) async {
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .nonPersistent()
        settings.userContentController.add(self,name:"appearance")
        if let saved = UserDefaults.standard.dictionary(forKey:appearanceKey) as? [String:String],
           let data = try? JSONEncoder().encode(saved), let json = String(data:data,encoding:.utf8) {
            let script = """
              if (location.origin === 'http://127.0.0.1:\(url.port!)') {
                for (const [key, value] of Object.entries(\(json))) {
                  if (localStorage.getItem('onepic:'+key) === null) localStorage.setItem('onepic:'+key, value)
                }
              }
              """
            settings.userContentController.addUserScript(WKUserScript(source:script,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":"onepicDesktop=\(secret); Path=/; HttpOnly; SameSite=Strict"],for:url)
        guard let cookie = cookies.first else { fail("无法建立本机连接。"); return }
        await settings.websiteDataStore.httpCookieStore.setCookie(cookie)
        web = WKWebView(frame:.zero,configuration:settings)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        web.load(URLRequest(url:url))
        #if MAC_SMOKE
        await desktopCheck(web)
        #endif
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping @MainActor @Sendable (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, url.scheme == "http",url.host == "127.0.0.1",url.port == base?.port,action.targetFrame?.isMainFrame == true else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload && url.path.hasPrefix("/api/file/") { decisionHandler(.download); return }
        decisionHandler(url.path == "/" ? .allow : .cancel)
    }
    func webView(_ webView:WKWebView,navigationAction:WKNavigationAction,didBecome download:WKDownload){download.delegate = self}
    func download(_ download:WKDownload,decideDestinationUsing response:URLResponse,suggestedFilename:String,completionHandler:@escaping @MainActor @Sendable (URL?)->Void){
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func webView(_ webView:WKWebView,runJavaScriptConfirmPanelWithMessage message:String,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping @MainActor @Sendable (Bool)->Void){
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle:"确认")
        alert.addButton(withTitle:"取消")
        alert.beginSheetModal(for:window){result in completionHandler(result == .alertFirstButtonReturn)}
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
    func applicationWillTerminate(_ notification:Notification) {
        quitting = true
        try? input.fileHandleForWriting.close()
        if child.isRunning { child.terminate() }
        for url in grants.values { url.stopAccessingSecurityScopedResource() }
    }
}
