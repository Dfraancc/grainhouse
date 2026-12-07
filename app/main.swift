// Grainhouse: native macOS shell around the web grading engine (index.html in Resources).
import AppKit
import WebKit
import UniformTypeIdentifiers

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    var window: NSWindow!
    var web: WKWebView!
    let selfTest = CommandLine.arguments.contains("--selftest")
    // --resolve <dir>: opened by the Grainhouse OFX node; frame.bin and grade.json in, result.lut and result.json out.
    let resolveDir: URL? = {
        let a = CommandLine.arguments
        guard let i = a.firstIndex(of: "--resolve"), i + 1 < a.count else { return nil }
        return URL(fileURLWithPath: a[i + 1], isDirectory: true)
    }()

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        let cfg = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        ucc.add(self, name: "save")
        ucc.add(self, name: "selftest")
        ucc.addScriptMessageHandler(self, contentWorld: .page, name: "lut")
        if resolveDir != nil { ucc.addScriptMessageHandler(self, contentWorld: .page, name: "resolve") }
        cfg.userContentController = ucc
        web = WKWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.isInspectable = true

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Grainhouse"
        window.appearance = NSAppearance(named: .darkAqua)
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(red: 0.075, green: 0.075, blue: 0.08, alpha: 1)
        window.minSize = NSSize(width: 1100, height: 700)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("GrainhouseMain")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        guard let page = Bundle.main.url(forResource: "index", withExtension: "html") else {
            fatalError("index.html missing from app bundle")
        }
        var comps = URLComponents(url: page, resolvingAgainstBaseURL: false)!
        comps.query = selfTest ? "app&selftest" : resolveDir == nil ? "app"
            : CommandLine.arguments.contains("--autoapply") ? "app&resolve&autoapply" : "app&resolve"
        if resolveDir != nil { window.title = "Grainhouse · DaVinci Resolve node" }
        web.loadFileURL(comps.url!, allowingReadAccessTo: page.deletingLastPathComponent())
        if let dir = resolveDir { startHeartbeat(dir) }
    }

    // The node waits for this editor. app.pid lets it kill a hung editor; "alive" is rewritten every 2 s only while
    // both the app and the page answer, so a stuck main thread or web process lets it go stale and the node gives up.
    func startHeartbeat(_ dir: URL) {
        try? String(getpid()).write(to: dir.appendingPathComponent("app.pid"), atomically: true, encoding: .utf8)
        let alive = dir.appendingPathComponent("alive")
        let beat = { try? Data().write(to: alive) }
        beat()
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            self?.web.evaluateJavaScript("1") { _, err in if err == nil { beat() } }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    // <input type=file> needs an open panel on macOS.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }

    // JS bridge: save files through a native save panel; report self-test results.
    func userContentController(_ ucc: WKUserContentController, didReceive msg: WKScriptMessage) {
        guard let body = msg.body as? [String: Any] else { return }
        if msg.name == "selftest" {
            let ok = body["ok"] as? Bool ?? false
            print(body["text"] as? String ?? "")
            if selfTest { exit(ok ? 0 : 1) }
            return
        }
        guard let name = body["name"] as? String, let b64 = body["data"] as? String,
              let data = Data(base64Encoded: b64) else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { r in
            guard r == .OK, let url = panel.url else { return }
            do { try data.write(to: url) }
            catch { NSAlert(error: error).beginSheetModal(for: self.window) }
        }
    }

    // Bundled LUT library: returns the text of Resources/luts/<relative path> (WebKit blocks fetch on file:// URLs).
    // .cube files are stored raw-deflated as <path>.z, a quarter of the size.
    func userContentController(_ ucc: WKUserContentController, didReceive msg: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if msg.name == "resolve", let dir = resolveDir { return resolveMessage(msg.body, dir, replyHandler) }
        guard let rel = msg.body as? String, !rel.hasPrefix("/"), !rel.contains(".."),
              let base = Bundle.main.resourceURL?.appendingPathComponent("luts"),
              let file = try? Data(contentsOf: base.appendingPathComponent(rel.hasSuffix(".cube") ? rel + ".z" : rel)),
              let raw = rel.hasSuffix(".cube") ? try? (file as NSData).decompressed(using: .zlib) as Data : file,
              let text = String(data: raw, encoding: .utf8)
        else { return replyHandler(nil, "LUT not found") }
        replyHandler(text, nil)
    }

    func resolveMessage(_ body: Any, _ dir: URL, _ reply: @escaping (Any?, String?) -> Void) {
        guard let b = body as? [String: Any], let op = b["op"] as? String else { return reply(nil, "bad message") }
        switch op {
        case "frame":
            guard let d = try? Data(contentsOf: dir.appendingPathComponent("frame.bin")) else { return reply(nil, "No frame from Resolve") }
            reply(d.base64EncodedString(), nil)
        case "grade":
            reply((try? String(contentsOf: dir.appendingPathComponent("grade.json"), encoding: .utf8)) ?? "", nil)
        case "apply":
            guard let lut = b["lut"] as? String, let grade = b["grade"] as? String else { return reply(nil, "bad apply") }
            do {
                if let probe = b["probe"] as? String { try probe.write(to: dir.appendingPathComponent("probe.json"), atomically: true, encoding: .utf8) }
                try grade.write(to: dir.appendingPathComponent("result.json"), atomically: true, encoding: .utf8)
                try lut.write(to: dir.appendingPathComponent("result.lut"), atomically: true, encoding: .utf8) // written last: the node checks for it
            } catch { return reply(nil, error.localizedDescription) }
            reply(true, nil)
            DispatchQueue.main.async { NSApp.terminate(nil) }
        case "cancel":
            reply(true, nil)
            DispatchQueue.main.async { NSApp.terminate(nil) }
        default: reply(nil, "unknown op")
        }
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Grainhouse", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Grainhouse", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quit Grainhouse", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        // Edit menu without Undo/Redo: Cmd+Z goes to the page, which keeps its own grade history.
        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        winItem.submenu = win
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
