// Flisk Code: a native macOS window around the local flisk-code server (loopback, one-time launch link).
import AppKit
import WebKit

// BAKED_REPO_DIR is replaced by build.sh (dev builds run `bun bin/flisk-code.ts` from this checkout).
let bakedRepoDir = "__BAKED_REPO_DIR__"
let defaults = UserDefaults.standard

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
  var window: NSWindow!
  var web: WKWebView!
  var server: Process?
  var approvals: URL?
  var approvalWeb: WKWebView?
  var approvalTimer: Timer?
  var approvalsItem: NSMenuItem!
  let nativeMark = WKUserScript(source: "document.documentElement.classList.add('native')", injectionTime: .atDocumentStart, forMainFrameOnly: true)
  var generation = 0  // a restart bumps it so the old child's late output is ignored
  var lifeline: Pipe?
  var unsent = false  // the page holds queued messages that a reload or restart would drop (ADR-142)
  var linkPrompt: String?  // from a flisk-code:// link, waiting until the page can take it

  var project: String { defaults.string(forKey: "projectDir") ?? NSHomeDirectory() }

  func applicationDidFinishLaunching(_ n: Notification) {
    NSApp.appearance = NSAppearance(named: .darkAqua)
    buildMenu(); buildWindow()
    if defaults.string(forKey: "projectDir") == nil { chooseProject() } else { startServer() }
  }

  // MARK: links
  /// flisk-code://new?q=<prompt>. Any page or app can open such a link, so the text only fills the message box of a
  /// New Task: it is never sent, and nothing else is read from the link.
  func application(_ a: NSApplication, open urls: [URL]) {
    for u in urls where u.scheme == "flisk-code" {
      guard let c = URLComponents(url: u, resolvingAgainstBaseURL: false), c.host == "new",
            let q = c.queryItems?.first(where: { $0.name == "q" })?.value, !q.isEmpty else { continue }
      linkPrompt = String(q.prefix(40000))
    }
    window?.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    deliverLink()
  }

  // When the app is only starting, the page is not there yet: it says "prefillReady" once it is.
  func deliverLink() {
    guard let q = linkPrompt, let w = web, w.url?.host == "127.0.0.1" else { return }
    linkPrompt = nil
    w.callAsyncJavaScript("if (!window.fliskPrefill) return false; window.fliskPrefill(q); return true", arguments: ["q": q], in: nil, in: .page) { [weak self] r in
      if (try? r.get()) as? Bool != true, self?.linkPrompt == nil { self?.linkPrompt = q }
    }
  }

  // MARK: server
  func keyFile() -> String? {
    let fm = FileManager.default, home = NSHomeDirectory()
    if let custom = defaults.string(forKey: "keyFile"), !custom.isEmpty { return (custom as NSString).expandingTildeInPath }
    for name in [".flisk-code/key", ".flisk-code/openrouter-key"] where fm.fileExists(atPath: "\(home)/\(name)") { return "\(home)/\(name)" }
    return nil
  }

  func startServer() {
    stopServer()
    generation += 1
    let gen = generation
    approvals = nil; approvalsItem?.isEnabled = false
    closeApprovals()
    web.loadHTMLString(page("Starting Flisk Code…", ""), baseURL: nil)
    var args = ["--no-open", project]
    if let u = defaults.string(forKey: "baseURL"), !u.isEmpty { args += ["--base-url", u] }
    if let m = defaults.string(forKey: "model"), !m.isEmpty { args += ["--model", m] }
    if let k = keyFile() { args += ["--key-file", k] }
    // Off by default. The owner turns it on in the model picker; this default still turns it on at launch (ADR-125).
    if defaults.string(forKey: "aiLogin") == "claude" { args += ["--ai-login", "claude"] }
    // Also off by default: your own shell in the panel (ADR-127), and one of your MCP servers (ADR-128).
    if defaults.bool(forKey: "terminal") { args.append("--terminal") }
    // Off by default: a key file so the flisk-code MCP can drive tasks, Co-pilot only (ADR-153).
    if defaults.bool(forKey: "agentApi") { args.append("--agent-api") }
    // --mcp is refused without --ai-login claude (bin/args.ts), so it goes only with the login.
    if defaults.string(forKey: "aiLogin") == "claude", let m = defaults.string(forKey: "mcp"), !m.isEmpty { args += ["--mcp", m] }
    let home = NSHomeDirectory()
    var env = ProcessInfo.processInfo.environment
    // Apps start with a bare PATH; add where git, bun and the agent CLIs usually live.
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(home)/.local/bin:\(home)/.bun/bin:\(home)/.npm-global/bin:/usr/bin:/bin:" + (env["PATH"] ?? "")
    let p = Process()
    if let bundled = Bundle.main.url(forResource: "flisk-code", withExtension: nil) {
      p.executableURL = bundled; p.arguments = args
      // The finished app can offer a newer release (ADR-180): the server needs to know what is installed, and where.
      env["FLISK_APP_BUNDLE"] = Bundle.main.bundlePath
      env["FLISK_APP_VERSION"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    } else {
      p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      p.arguments = ["bun", "bin/flisk-code.ts"] + args
      p.currentDirectoryURL = URL(fileURLWithPath: bakedRepoDir)
    }
    env["FLISK_EXIT_ON_STDIN_EOF"] = "1"
    p.environment = env
    let life = Pipe(); p.standardInput = life; lifeline = life  // the child stops when this pipe closes, even if the app is force-quit
    let out = Pipe(); p.standardOutput = out; p.standardError = out
    var buffer = "", seen = ""
    // Keep what the server prints: ~/.flisk-code/server.log, the last run moved to server.log.1. Lines with the secret links (127.0.0.1) are left out.
    let logDir = home + "/.flisk-code", logPath = logDir + "/server.log", fm = FileManager.default
    try? fm.createDirectory(atPath: logDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try? fm.removeItem(atPath: logPath + ".1"); try? fm.moveItem(atPath: logPath, toPath: logPath + ".1")
    fm.createFile(atPath: logPath, contents: nil, attributes: [.posixPermissions: 0o600])
    let logFile = FileHandle(forWritingAtPath: logPath)
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let data = h.availableData
      if data.isEmpty { h.readabilityHandler = nil; try? logFile?.close(); return }
      let text = String(data: data, encoding: .utf8) ?? ""
      seen += text; if seen.count > 4000 { seen = String(seen.suffix(4000)) }
      buffer += text
      while let nl = buffer.firstIndex(of: "\n") {
        let line = String(buffer[buffer.startIndex..<nl]); buffer.removeSubrange(buffer.startIndex...nl)
        // The launch, approvals and terminal links carry secrets: they never go to the file.
        if !line.contains("127.0.0.1"), let d = (line + "\n").data(using: .utf8) { try? logFile?.write(contentsOf: d) }
        DispatchQueue.main.async { self?.handle(line: line, gen: gen) }
      }
    }
    p.terminationHandler = { [weak self] proc in
      DispatchQueue.main.async {
        guard let self, self.generation == gen else { return }
        self.unsent = false  // the page is gone with the server; nothing is left to protect
        self.web.loadHTMLString(self.page("Flisk Code stopped", "<pre class=e>\(self.esc(seen))</pre><p>Exit status \(proc.terminationStatus).</p><p><a href=\"flisk-restart:\" style=\"color:#93c5fd\">Restart the server</a></p>"), baseURL: nil)
      }
    }
    do { try p.run(); server = p } catch {
      web.loadHTMLString(page("Could not start Flisk Code", "<pre class=e>\(esc(error.localizedDescription))</pre><p>A dev build needs Bun on PATH.</p>"), baseURL: nil)
    }
  }

  /** The launch link opens in the chat webview. The approvals link never does (ADR-105): it gets a webview of its own. */
  func handle(line: String, gen: Int) {
    guard gen == generation else { return }
    if let r = line.range(of: #"http://127\.0\.0\.1:\d+/index\.html#\S+"#, options: .regularExpression), web.url?.host != "127.0.0.1" {
      if let u = URL(string: String(line[r])) { web.load(URLRequest(url: u)) }
    } else if line == "relaunch: update" {
      // The server rebuilt from a newer main and nothing is working. Never drops waiting messages: the server asks again on its next check.
      if !unsent { startServer() }
    } else if line == "relaunch: install" {
      if !unsent { installUpdate() }
    } else if line.hasPrefix("approvals: ") {
      let token = line.dropFirst("approvals: ".count).split(separator: " ").first.map(String.init) ?? ""
      if let u = URL(string: token), u.host == "127.0.0.1" { approvals = u; approvalsItem?.isEnabled = true; watchApprovals(u) }
    } else if line.hasPrefix("terminal: ") {
      let link = line.dropFirst("terminal: ".count).split(separator: " ").first.map(String.init) ?? ""
      if let u = URL(string: link), u.host == "127.0.0.1", let port = u.port, let secret = u.fragment, secret.allSatisfy(\.isHexDigit) { connectTerminal(port: port, secret: secret) }
    }
  }

  /// Puts the release that the server downloaded and checked in the place of this app, then starts it (ADR-180). The new
  /// copy is next to this one before this one goes to the Trash, so a full disk or a refused write changes nothing.
  func installUpdate() {
    let fm = FileManager.default, here = Bundle.main.bundleURL
    let new = URL(fileURLWithPath: NSHomeDirectory() + "/.flisk-code/update/Flisk Code.app")
    guard Bundle.main.url(forResource: "flisk-code", withExtension: nil) != nil, fm.fileExists(atPath: new.path) else { return }
    generation += 1; stopServer()
    let side = here.deletingLastPathComponent().appendingPathComponent(".Flisk Code.new.app")
    do {
      try? fm.removeItem(at: side)
      try fm.copyItem(at: new, to: side)
      var trashed: NSURL?
      try fm.trashItem(at: here, resultingItemURL: &trashed)
      do { try fm.moveItem(at: side, to: here) } catch {
        if let old = trashed as URL? { try? fm.moveItem(at: old, to: here) }
        throw error
      }
    } catch {
      try? fm.removeItem(at: side)
      try? fm.removeItem(at: new)
      let alert = NSAlert()
      alert.messageText = "The update was not installed"
      alert.informativeText = "\(error.localizedDescription) This version keeps working."
      alert.runModal()
      startServer()
      return
    }
    try? fm.removeItem(at: new.deletingLastPathComponent())
    let next = Process()
    next.executableURL = URL(fileURLWithPath: "/bin/sh")
    next.arguments = ["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec open \"$2\"", "sh", String(ProcessInfo.processInfo.processIdentifier), here.path]
    try? next.run()
    NSApp.terminate(nil)
  }

  /** Hands the terminal's secret to its own origin only, so the panel connects without a pasted link. */
  func connectTerminal(port: Int, secret: String) {
    let scripts = web.configuration.userContentController
    scripts.removeAllUserScripts()
    scripts.addUserScript(nativeMark)
    scripts.addUserScript(WKUserScript(source: "if (location.origin === 'http://127.0.0.1:\(port)') localStorage.setItem('flisk-terminal', '\(secret)')", injectionTime: .atDocumentStart, forMainFrameOnly: false))
  }

  // MARK: approvals
  // The card sits at the bottom centre, above the message box, but is a separate native view with its own webview and storage, on top of the
  // chat. The chat page has no handle on it, cannot draw over it and cannot click it (ADR-105).
  func openApprovalsView(_ link: URL) {
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    cfg.userContentController.addUserScript(WKUserScript(source: "document.documentElement.classList.add('embedded')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 640, height: 200), configuration: cfg)
    view.navigationDelegate = self
    view.wantsLayer = true
    view.layer?.cornerRadius = 16
    view.layer?.borderWidth = 1
    view.layer?.borderColor = NSColor(white: 1, alpha: 0.14).cgColor
    view.layer?.masksToBounds = true
    view.isHidden = true
    view.load(URLRequest(url: link))
    window.contentView!.addSubview(view)
    approvalWeb = view
  }

  /** Shows the card while something is waiting, sized to its text. */
  func watchApprovals(_ link: URL) {
    guard let secret = link.fragment, var parts = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return }
    parts.fragment = nil; parts.path = "/pending"
    guard let pending = parts.url else { return }
    openApprovalsView(link)
    let gen = generation
    approvalTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
      var req = URLRequest(url: pending); req.setValue(secret, forHTTPHeaderField: "x-approval-nonce")
      URLSession.shared.dataTask(with: req) { data, _, _ in
        guard let data, let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let list = body["approvals"] as? [[String: Any]] else { return }
        DispatchQueue.main.async {
          guard let self, self.generation == gen else { return }
          if list.isEmpty { self.approvalWeb?.isHidden = true } else { self.placeApprovals() }
        }
      }.resume()
    }
  }

  // The frame comes only from the window size and the approvals page. Nothing is read from the chat page, which could
  // otherwise move a button under the pointer (ADR-105).
  func placeApprovals() {
    approvalWeb?.evaluateJavaScript("document.getElementById('list').childElementCount ? document.querySelector('main').offsetHeight : 0") { [weak self] height, _ in
      guard let self, let view = self.approvalWeb, let content = self.window.contentView, let h = height as? Double, h > 0 else { return }
      let size = content.bounds.size
      let width = min(680, size.width - 32)
      view.frame = NSRect(x: (size.width - width) / 2, y: 150, width: width, height: min(CGFloat(h), size.height - 222))
      // Only a number goes to the chat page: the room it keeps under the thread, so the card covers no row.
      self.web?.evaluateJavaScript("document.documentElement.style.setProperty('--fl-approval-room', '\(Int(view.frame.height) + 22)px')")
      view.isHidden = false
    }
  }

  func closeApprovals() {
    approvalTimer?.invalidate(); approvalTimer = nil
    approvalWeb?.removeFromSuperview(); approvalWeb = nil
  }

  func stopServer() {
    if let s = server, s.isRunning { s.terminate(); s.waitUntilExit() }
    server = nil
    try? lifeline?.fileHandleForWriting.close(); lifeline = nil
  }

  func applicationWillTerminate(_ n: Notification) { generation += 1; stopServer() }

  func esc(_ s: String) -> String { s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") }

  func page(_ title: String, _ body: String) -> String {
    """
    <html><body style="background:#0b0b12;color:#e5e7eb;font:15px -apple-system;padding:64px 48px;max-width:720px">
    <style>pre,code{background:#16161f;border-radius:6px;padding:2px 6px}pre{padding:12px;white-space:pre-wrap}.e{color:#fca5a5}</style>
    <h2>\(title)</h2>\(body)</body></html>
    """
  }

  // MARK: actions
  @objc func chooseProject() {
    guard mayDropQueue("Choose Folder") else { return }
    let panel = NSOpenPanel()
    panel.canChooseFiles = false; panel.canChooseDirectories = true; panel.allowsMultipleSelection = false
    panel.prompt = "Choose"; panel.message = "Choose the project folder for Flisk Code"
    NSApp.activate(ignoringOtherApps: true)
    if panel.runModal() == .OK, let u = panel.url { defaults.set(u.path, forKey: "projectDir") }
    if defaults.string(forKey: "projectDir") != nil { startServer() }
  }

  /** The card is usually on screen already, so its edge flashes: the click must never look dead. */
  @objc func openApprovals() {
    placeApprovals()
    guard let layer = approvalWeb?.layer else { return }
    let flash = CABasicAnimation(keyPath: "borderColor"), width = CABasicAnimation(keyPath: "borderWidth")
    flash.fromValue = NSColor.controlAccentColor.cgColor; width.fromValue = 4
    for a in [flash, width] { a.duration = 1.2; layer.add(a, forKey: a.keyPath) }
  }

  // The page may ask for the approval card to be shown (the page never learns the link), and says whether messages wait.
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    if message.name == "sidebar" { fitSwitcher(sidebarRight: CGFloat(message.body as? Double ?? 0)); return }
    if message.name == "chooseProject" { chooseProject(); return }
    if message.name == "prefillReady" { deliverLink(); return }
    if message.name == "unsent" { unsent = message.body as? Bool ?? false } else { openApprovals() }
  }

  // A web view shows no leave-page prompt, so the app asks before anything that drops the page's queue (ADR-142).
  func mayDropQueue(_ action: String) -> Bool {
    if !unsent { return true }
    let alert = NSAlert()
    alert.messageText = "Queued messages will be lost"
    alert.informativeText = "Messages waiting to be sent are kept only in this window."
    alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: action)
    NSApp.activate(ignoringOtherApps: true)
    guard alert.runModal() == .alertSecondButtonReturn else { return false }
    unsent = false
    return true
  }

  func applicationShouldTerminate(_ s: NSApplication) -> NSApplication.TerminateReply { mayDropQueue("Quit") ? .terminateNow : .terminateCancel }

  @objc func restart() { if mayDropQueue("Restart") { startServer() } }

  @objc func providerSettings() {
    let alert = NSAlert()
    alert.messageText = "Provider settings"
    alert.informativeText = "Leave a field empty for the default. The key file defaults to ~/.flisk-code/key, else ~/.flisk-code/openrouter-key."
    func field(_ label: String, _ key: String, _ y: CGFloat) -> NSTextField {
      let l = NSTextField(labelWithString: label); l.frame = NSRect(x: 0, y: y + 3, width: 80, height: 18)
      let f = NSTextField(frame: NSRect(x: 84, y: y, width: 300, height: 24)); f.stringValue = defaults.string(forKey: key) ?? ""
      f.placeholderString = key == "baseURL" ? "https://..." : key == "model" ? "model id" : "~/.flisk-code/key"
      container.addSubview(l); container.addSubview(f); return f
    }
    let container = NSView(frame: NSRect(x: 0, y: 0, width: 390, height: 92))
    let base = field("Base URL", "baseURL", 62), model = field("Model", "model", 32), key = field("Key file", "keyFile", 2)
    alert.accessoryView = container
    alert.addButton(withTitle: "Save and Restart"); alert.addButton(withTitle: "Cancel")
    NSApp.activate(ignoringOtherApps: true)
    guard alert.runModal() == .alertFirstButtonReturn, mayDropQueue("Restart") else { return }
    for (f, k) in [(base, "baseURL"), (model, "model"), (key, "keyFile")] {
      let v = f.stringValue.trimmingCharacters(in: .whitespaces)
      if v.isEmpty { defaults.removeObject(forKey: k) } else { defaults.set(v, forKey: k) }
    }
    startServer()
  }

  @objc func reload() { if web.url?.host == "127.0.0.1", mayDropQueue("Reload") { web.reload() } }
  @objc func showWindow() { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }

  // MARK: UI
  func buildWindow() {
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1333, height: 820),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.title = "Flisk Code"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.isMovableByWindowBackground = true
    window.minSize = NSSize(width: 720, height: 480)
    window.backgroundColor = NSColor(red: 0x0b/255, green: 0x0b/255, blue: 0x12/255, alpha: 1)
    window.isReleasedWhenClosed = false
    window.setFrameAutosaveName("FliskCodeMain3")
    let cfg = WKWebViewConfiguration()
    cfg.userContentController.addUserScript(nativeMark)
    cfg.userContentController.add(self, name: "openApprovals")
    cfg.userContentController.add(self, name: "chooseProject")
    cfg.userContentController.add(self, name: "unsent")
    cfg.userContentController.add(self, name: "sidebar")
    cfg.userContentController.add(self, name: "prefillReady")
    cfg.userContentController.addUserScript(WKUserScript(source: "new ResizeObserver(() => { const s = document.querySelector('.fl-sidehead'); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const r = s ? s.closest('nav,aside,[class*=SideNav]')?.getBoundingClientRect() : null; webkit.messageHandlers.sidebar.postMessage(r ? r.right * z : 0) }).observe(document.documentElement)", injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    web = WKWebView(frame: window.contentView!.bounds, configuration: cfg)
    web.autoresizingMask = [.width, .height]
    web.navigationDelegate = self; web.uiDelegate = self
    window.contentView!.addSubview(web)
    window.center(); window.makeKeyAndOrderFront(nil)
    for n in [NSWindow.didResizeNotification, NSWindow.didBecomeKeyNotification, NSWindow.didEndLiveResizeNotification] {
      NotificationCenter.default.addObserver(forName: n, object: window, queue: .main) { [weak self] _ in self?.placeTrafficLights() }
    }
    placeTrafficLights()
    buildSwitcher()
  }

  // MARK: app switcher (Code | Browser), the same pill as in Flisk Browser
  var switcher: NSView?
  var hints: [NSView] = [], labels: [NSView] = []
  let switcherX: CGFloat = 134  // right after the sidebar button; icons only it ends at x 216, inside the narrowest sidebar (220)

  func buildSwitcher() {
    func segment(_ name: String, _ label: String, _ key: String, _ selected: Bool, _ action: Selector) -> NSView {
      let b = NSButton(title: "", target: self, action: action)
      b.isBordered = false; b.wantsLayer = true; b.layer?.cornerRadius = 15
      b.layer?.backgroundColor = selected ? NSColor(white: 1, alpha: 0.14).cgColor : NSColor.clear.cgColor
      b.toolTip = "\(label) (⌘\(key))"
      let icon = NSImageView()
      if let url = Bundle.main.url(forResource: name, withExtension: "png"), let img = NSImage(contentsOf: url) { icon.image = img }
      icon.alphaValue = selected ? 1 : 0.6
      let t = NSTextField(labelWithString: label); t.font = .systemFont(ofSize: 13, weight: .medium)
      t.textColor = selected ? .white : NSColor(white: 1, alpha: 0.7)
      let k = NSTextField(labelWithString: "⌘\(key)"); k.font = .systemFont(ofSize: 11)
      k.textColor = NSColor(white: 1, alpha: 0.4)
      let stack = NSStackView(views: [icon, t, k]); stack.spacing = 7; stack.alignment = .centerY
      stack.edgeInsets = NSEdgeInsets(top: 0, left: 7, bottom: 0, right: 11)
      hints.append(k); labels.append(t)
      stack.translatesAutoresizingMaskIntoConstraints = false; icon.translatesAutoresizingMaskIntoConstraints = false
      stack.setClippingResistancePriority(.required, for: .horizontal)
      b.addSubview(stack)
      NSLayoutConstraint.activate([icon.widthAnchor.constraint(equalToConstant: 20), icon.heightAnchor.constraint(equalToConstant: 20),
        stack.leadingAnchor.constraint(equalTo: b.leadingAnchor), stack.trailingAnchor.constraint(equalTo: b.trailingAnchor),
        stack.topAnchor.constraint(equalTo: b.topAnchor), stack.bottomAnchor.constraint(equalTo: b.bottomAnchor)])
      return b
    }
    let pill = NSStackView(views: [segment("code", "Code", "1", true, #selector(focusCode)), segment("browser", "Browser", "2", false, #selector(openBrowser))])
    pill.spacing = 2; pill.edgeInsets = NSEdgeInsets(top: 3, left: 3, bottom: 3, right: 3)
    pill.wantsLayer = true; pill.layer?.cornerRadius = 18
    pill.layer?.backgroundColor = NSColor(white: 1, alpha: 0.05).cgColor
    pill.translatesAutoresizingMaskIntoConstraints = false
    for v in pill.arrangedSubviews { v.heightAnchor.constraint(equalToConstant: 30).isActive = true }
    let host = window.contentView!
    host.addSubview(pill, positioned: .above, relativeTo: web)
    NSLayoutConstraint.activate([pill.leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: switcherX), pill.topAnchor.constraint(equalTo: host.topAnchor, constant: 8)])
    switcher = pill
    fitSwitcher(sidebarRight: 0)  // icons only until the page says how much room there is
  }

  /// The page reports where the sidebar ends. If the pill does not fit before it: shortcut hints go first, then labels (icons only).
  func fitSwitcher(sidebarRight: CGFloat) {
    guard let pill = switcher else { return }
    let room = sidebarRight - switcherX - 8
    for (hide, group) in [(false, [] as [NSView]), (true, hints), (true, labels)] {
      group.forEach { $0.isHidden = hide }
      pill.layoutSubtreeIfNeeded()
      if pill.fittingSize.width <= room { break }
    }
  }

  @objc func focusCode() { showWindow() }

  /// Activates Flisk Browser (running, else launched); when it is not installed, a small message with the releases link.
  @objc func openBrowser() {
    let id = "si.flisk.browser", ws = NSWorkspace.shared
    if let running = NSRunningApplication.runningApplications(withBundleIdentifier: id).first { running.activate(options: [.activateAllWindows]); return }
    if let url = ws.urlForApplication(withBundleIdentifier: id) { ws.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()); return }
    let alert = NSAlert()
    alert.messageText = "Flisk Browser is not installed"
    alert.informativeText = "Get it from https://github.com/flisk-sh/browser/releases"
    alert.addButton(withTitle: "Open releases"); alert.addButton(withTitle: "Close")
    alert.beginSheetModal(for: window) { r in if r == .alertFirstButtonReturn { ws.open(URL(string: "https://github.com/flisk-sh/browser/releases")!) } }
  }

  // Put the traffic lights inside the web header's pill (left 8, top 4, height 44; dots 14pt, 20pt apart from x 22).
  func placeTrafficLights() {
    let kinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    guard let first = window.standardWindowButton(.closeButton), let bar = first.superview?.superview else { return }
    let h: CGFloat = 52  // pill centre sits 26pt below the top, the middle of the page's 52px header
    bar.frame = NSRect(x: 0, y: window.frame.height - h, width: bar.superview?.frame.width ?? window.frame.width, height: h)
    for (i, kind) in kinds.enumerated() {
      guard let b = window.standardWindowButton(kind) else { continue }
      let x: CGFloat = 22 + CGFloat(i) * 20
      let y: CGFloat = h / 2 - b.frame.height / 2
      b.setFrameOrigin(NSPoint(x: x, y: y))
    }
  }

  func isExternal(_ u: URL?) -> Bool {
    guard let u = u, let s = u.scheme, s == "http" || s == "https" else { return false }
    return !(u.host == "127.0.0.1" || u.host == "localhost")
  }

  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if a.request.url?.scheme == "flisk-restart" { startServer(); return decisionHandler(.cancel) }
    if isExternal(a.request.url) && (a.navigationType == .linkActivated || a.targetFrame == nil) {
      NSWorkspace.shared.open(a.request.url!); return decisionHandler(.cancel)
    }
    decisionHandler(.allow)
  }

  // WebKit killed the page's process (out of memory, a hang): without this the window stays blank until the app is
  // quit. The session cookie survives, so a reload brings the page back; the server and its tasks never stopped.
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
    NSLog("flisk-code: web content process ended, reloading")
    w.reload()
  }

  // target=_blank / window.open: everything leaves the chat webview for the default browser.
  func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
    if let u = a.request.url { NSWorkspace.shared.open(u) }
    return nil
  }

  // Without this a web view ignores <input type=file>, so "Attach files" would do nothing.
  func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler done: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    done(panel.runModal() == .OK ? panel.urls : nil)
  }

  func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool { if !f { showWindow() }; return true }
  func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }

  func buildMenu() {
    let main = NSMenu()
    func sub(_ title: String, _ items: [NSMenuItem]) { let i = NSMenuItem(); let m = NSMenu(title: title); items.forEach(m.addItem); i.submenu = m; main.addItem(i) }
    func it(_ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem { let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = mods; return i }
    approvalsItem = it("Open approvals", #selector(openApprovals), "a", [.command, .shift]); approvalsItem.isEnabled = false
    sub("Flisk Code", [it("About Flisk Code", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), .separator(),
      it("Choose Project Folder…", #selector(chooseProject), "o"), it("Provider settings…", #selector(providerSettings), ","),
      approvalsItem, it("Restart", #selector(restart), ""), .separator(),
      it("Hide Flisk Code", #selector(NSApplication.hide(_:)), "h"), .separator(),
      it("Quit Flisk Code", #selector(NSApplication.terminate(_:)), "q")])
    sub("Edit", [it("Undo", Selector(("undo:")), "z"), it("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
      it("Cut", #selector(NSText.cut(_:)), "x"), it("Copy", #selector(NSText.copy(_:)), "c"),
      it("Paste", #selector(NSText.paste(_:)), "v"), it("Select All", #selector(NSText.selectAll(_:)), "a")])
    sub("View", [it("Reload", #selector(reload), "r"), .separator(), it("Flisk Code", #selector(focusCode), "1"), it("Flisk Browser", #selector(openBrowser), "2")])
    sub("Window", [it("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")])
    NSApp.windowsMenu = main.items.last!.submenu
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
