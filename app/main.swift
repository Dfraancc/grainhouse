// Grainhouse: native macOS shell around the web grading engine (index.html in Resources).
import AppKit
import WebKit
import Vision
import UniformTypeIdentifiers

/// true when version a is newer than b ("v1.2.0" vs "1.1.9"; a "-beta" style suffix is ignored)
func semverGreater(_ a: String, _ b: String) -> Bool {
    func parts(_ v: String) -> [Int] {
        v.trimmingCharacters(in: CharacterSet(charactersIn: "vV ")).split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 }
    }
    let x = parts(a), y = parts(b)
    for i in 0..<max(x.count, y.count) {
        let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
        if p != q { return p > q }
    }
    return false
}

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

    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    let defaults = UserDefaults.standard
    var telemetryItem: NSMenuItem!

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        if selfTest {
            let ok = semverGreater("1.2.0", "1.1.9") && semverGreater("v1.10.0", "1.9.9") && semverGreater("2", "1.9.9")
                && !semverGreater("1.1.0", "1.1.0") && !semverGreater("1.0.9", "1.1.0") && semverGreater("1.1.1", "1.1")
            if !ok { print("FAIL semver compare"); exit(1) }
            print("semver compare ok")
        } else if resolveDir == nil { // never in the test or Resolve modes
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in autoChecks() }
        }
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
        if #available(macOS 13.3, *) { web.isInspectable = true }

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
        case "faces": // Vision face boxes on the scope frame the page sends (RGBA8, w x h, base64); "[]" on any failure, never an error
            guard let w = b["w"] as? Int, let h = b["h"] as? Int, let s64 = b["rgba"] as? String, let raw = Data(base64Encoded: s64), w > 0, h > 0, raw.count == w*h*4
            else { return reply("[]", nil) }
            DispatchQueue.global().async { let j = self.faceBoxes(raw, w, h); DispatchQueue.main.async { reply(j, nil) } }
        case "clip": // which clip the node is on (Resolve Studio scripting); "{}" when unavailable, never an error
            DispatchQueue.global().async { let j = self.clipInfo(); DispatchQueue.main.async { reply(j, nil) } }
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

    /// Face rectangles from Apple Vision, normalised [x, y, w, h] with a top-left origin (Vision's own is bottom-left).
    func faceBoxes(_ rgba: Data, _ w: Int, _ h: Int) -> String {
        guard let provider = CGDataProvider(data: rgba as CFData),
              let cg = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w*4,
                               space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                               provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
        else { return "[]" }
        let req = VNDetectFaceRectanglesRequest()
        guard (try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])) != nil else { return "[]" }
        let boxes = (req.results ?? []).map { o -> [Double] in let b = o.boundingBox; return [b.minX, 1 - b.maxY, b.width, b.height] }
        return (try? String(data: JSONSerialization.data(withJSONObject: boxes), encoding: .utf8)) ?? "[]"
    }

    /// Clip under the playhead through Resolve's own Python (external scripting is Studio only; the call is bounded to 4 s and
    /// any failure gives "{}"). The camera gamma is read from the file's Sony XML tail, the same way index.html does for opened files.
    func clipInfo() -> String {
        let py = ProcessInfo.processInfo.environment["GH_RESOLVE_PYTHON"] ?? "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Applications/ResolvePython"
        guard FileManager.default.isExecutableFile(atPath: py) else { return "{}" }
        let script = """
import sys, json, os
sys.path.append("/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Modules")
try:
    import DaVinciResolveScript as dvr
    m = dvr.scriptapp("Resolve").GetProjectManager().GetCurrentProject().GetCurrentTimeline().GetCurrentVideoItem().GetMediaPoolItem()
    print(json.dumps({k: m.GetClipProperty(k) for k in ("File Path", "Clip Name", "Input Color Space", "Input Gamma")}))
except Exception:
    print("{}")
"""
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: py); p.arguments = ["-c", script]; p.standardOutput = out; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return "{}" }
        DispatchQueue.global().asyncAfter(deadline: .now() + 4) { if p.isRunning { p.terminate() } }
        let data = out.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let path = o["File Path"] as? String, !path.isEmpty else { return "{}" }
        var res: [String: Any] = ["name": o["Clip Name"] as? String ?? (path as NSString).lastPathComponent]
        if let cs = o["Input Color Space"] as? String, cs != "Project", !cs.isEmpty { res["colorSpace"] = cs }
        if let f = FileHandle(forReadingAtPath: path) {
            defer { try? f.close() }
            let size = (try? f.seekToEnd()) ?? 0
            try? f.seek(toOffset: size > 16384 ? size - 16384 : 0)
            if let d = try? f.readToEnd(), let t = String(data: d, encoding: .isoLatin1),
               let r = t.range(of: "CaptureGammaEquation\"\\s+value=\"([^\"]+)\"", options: .regularExpression) {
                let seg = String(t[r]); if let q = seg.range(of: "value=\"") { res["gamma"] = String(seg[q.upperBound...].dropLast()) }
            }
        }
        return (try? String(data: JSONSerialization.data(withJSONObject: res), encoding: .utf8)) ?? "{}"
    }

    // MARK: updates and anonymous usage count
    let day: TimeInterval = 86400
    func due(_ key: String) -> Bool {
        let last = defaults.double(forKey: key)
        return Date().timeIntervalSince1970 - last > day
    }
    func autoChecks() {
        if due("lastUpdateCheck") { defaults.set(Date().timeIntervalSince1970, forKey: "lastUpdateCheck"); checkForUpdates(manual: false) }
        ping()
    }
    @objc func checkNow() { checkForUpdates(manual: true) }
    func checkForUpdates(manual: Bool) {
        var req = URLRequest(url: URL(string: "https://api.github.com/repos/Dfraancc/grainhouse/releases/latest")!, timeoutInterval: 5)
        req.setValue("Grainhouse/\(version)", forHTTPHeaderField: "User-Agent")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: req) { data, _, _ in
            let j = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let tag = (j?["tag_name"] as? String)?.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
            DispatchQueue.main.async { [self] in
                guard let j = j, let tag = tag else { // offline or no release: silent unless asked
                    if manual { info("Could not check for updates", "Check your connection and try again.") }
                    return
                }
                guard semverGreater(tag, version) else { if manual { info("You're up to date", "Grainhouse \(version) is the latest version.") }; return }
                if !manual && defaults.string(forKey: "skipVersion") == tag { return }
                let assets = j["assets"] as? [[String: Any]] ?? []
                let pkg = assets.first { ($0["name"] as? String)?.hasSuffix(".pkg") == true }?["browser_download_url"] as? String
                let url = URL(string: pkg ?? (j["html_url"] as? String) ?? "")
                let body = ((j["body"] as? String) ?? "").split(separator: "\n", omittingEmptySubsequences: true).prefix(6).joined(separator: "\n")
                let a = NSAlert()
                a.messageText = "Grainhouse \(tag) is available"
                a.informativeText = "You have \(version).\n\n" + body
                a.addButton(withTitle: "Download"); a.addButton(withTitle: "Later"); a.addButton(withTitle: "Skip this version")
                let done: (NSApplication.ModalResponse) -> Void = { [self] r in
                    if r == .alertFirstButtonReturn, let u = url { NSWorkspace.shared.open(u) }
                    if r == .alertThirdButtonReturn { defaults.set(tag, forKey: "skipVersion") }
                }
                if let w = window { a.beginSheetModal(for: w, completionHandler: done) } else { done(a.runModal()) }
            }
        }.resume()
    }
    func info(_ title: String, _ text: String) {
        let a = NSAlert(); a.messageText = title; a.informativeText = text
        if let w = window { a.beginSheetModal(for: w) } else { a.runModal() }
    }
    var telemetryOn: Bool { defaults.object(forKey: "telemetry") as? Bool ?? true }
    @objc func toggleTelemetry() { defaults.set(!telemetryOn, forKey: "telemetry"); telemetryItem.state = telemetryOn ? .on : .off }
    // once a day: {id, v, os, arch}. id is a random UUID made here, nothing else identifies the user.
    func ping() {
        guard telemetryOn, due("lastPing"),
              let s = Bundle.main.object(forInfoDictionaryKey: "GHTelemetryURL") as? String, let url = URL(string: s), !s.isEmpty else { return }
        if !defaults.bool(forKey: "telemetryNoticeShown") {
            defaults.set(true, forKey: "telemetryNoticeShown")
            info("Anonymous usage count", "Grainhouse sends a random ID, its version, macOS version and CPU type once a day. Turn it off in the Grainhouse menu.")
        }
        var id = defaults.string(forKey: "telemetryID") ?? ""
        if id.isEmpty { id = UUID().uuidString; defaults.set(id, forKey: "telemetryID") }
        let v = ProcessInfo.processInfo.operatingSystemVersion
        #if arch(arm64)
        let arch = "arm64"
        #else
        let arch = "x86_64"
        #endif
        var req = URLRequest(url: url, timeoutInterval: 5)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["id": id, "v": version, "os": "macOS \(v.majorVersion).\(v.minorVersion)", "arch": arch])
        URLSession.shared.dataTask(with: req) { [self] _, resp, _ in
            if (resp as? HTTPURLResponse)?.statusCode == 200 { defaults.set(Date().timeIntervalSince1970, forKey: "lastPing") }
        }.resume()
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Grainhouse", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Check for Updates…", action: #selector(checkNow), keyEquivalent: "").target = self
        telemetryItem = appMenu.addItem(withTitle: "Share anonymous usage count", action: #selector(toggleTelemetry), keyEquivalent: "")
        telemetryItem.target = self; telemetryItem.state = telemetryOn ? .on : .off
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
