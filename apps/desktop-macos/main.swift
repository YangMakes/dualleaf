import AppKit
import WebKit

final class Studio: NSObject, NSApplicationDelegate {
  private let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 1440, height: 920),
    styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  var backend: Backend?
  var bridge: Bridge?
  var stopping = false
  func applicationDidFinishLaunching(_ notification: Notification) {
    if let id = Bundle.main.bundleIdentifier,
      let other = NSRunningApplication.runningApplications(withBundleIdentifier: id).first(where: {
        $0.processIdentifier != getpid() && !$0.isTerminated
      })
    {
      other.activate(options: [])
      NSApp.terminate(nil)
      return
    }
    menus()
    window.title = "DualLeaf"
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 940, height: 560)
    if let screen = NSScreen.main {
      let rect = screen.visibleFrame.insetBy(dx: 12, dy: 10)
      window.setFrame(
        NSRect(
          x: rect.minX, y: rect.minY, width: min(1440, rect.width), height: min(960, rect.height)),
        display: false)
    }
    window.center()
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    start()
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let backend, backend.task.isRunning else { return .terminateNow }
    if !stopping {
      stopping = true
      bridge?.freeze()
      window.orderOut(nil)
      backend.shutdown()
    }
    return .terminateLater
  }
  func start() {
    var found = RuntimeResolver.resolve()
    while found == nil {
      let alert = NSAlert()
      alert.messageText = "未找到兼容的 Node.js"
      alert.informativeText =
        "请安装 Apple Silicon 版 Node.js 24 或 26。支持 Homebrew、/usr/local/bin 和版本管理器安装目录，拒绝临时文件、项目脚本和 shim。"
      for text in ["重新检测", "选择 Node…", "退出"] { alert.addButton(withTitle: text) }
      switch alert.runModal() {
      case .alertFirstButtonReturn: found = RuntimeResolver.resolve()
      case .alertSecondButtonReturn:
        let panel = NSOpenPanel()
        panel.showsHiddenFiles = true
        if panel.runModal() == .OK, let url = panel.url { found = RuntimeResolver.verify(url.path) }
      default:
        NSApp.terminate(nil)
        return
      }
    }
    guard let node = found, let resources = Bundle.main.resourceURL else { return }
    #if !ACCEPTANCE
      UserDefaults.standard.set(node.path, forKey: "verifiedNode")
    #endif
    let child = Backend()
    backend = child
    child.died = { [weak self, weak child] in
      guard let self, self.backend === child else { return }
      self.bridge?.freeze()
      self.bridge = nil
      self.backend = nil
      if self.stopping { NSApp.reply(toApplicationShouldTerminate: true) } else { self.failure() }
    }
    let base = home.appendingPathComponent("Library")
    var data = base.appendingPathComponent("Application Support/DualLeaf")
    var cache = base.appendingPathComponent("Caches/DualLeaf")
    #if ACCEPTANCE && !FINDER_TEST
      data = URL(fileURLWithPath: ProcessInfo.processInfo.environment["TEST_DATA"]!)
      cache = data.appendingPathComponent("cache")
    #endif
    do {
      try child.launch(node, resources: resources, data: data, cache: cache) { [weak self] in
        guard let self, !self.stopping else { return }
        let bridge = Bridge(child)
        self.bridge = bridge
        let view = bridge.attach()
        let rect = self.window.frame
        self.window.contentView = view
        self.window.setFrame(rect, display: true)
        self.window.makeFirstResponder(view)
        bridge.load()
        #if ACCEPTANCE
          self.test(view)
        #endif
      }
    } catch {
      self.backend = nil
      failure()
    }
  }
  func failure() {
    #if ACCEPTANCE
      testFailure()
    #else
      let alert = NSAlert()
      alert.messageText = "本地服务已停止"
      alert.informativeText = "已关闭原页面与授权。重新启动后请打开原项目，核对是否有待恢复的提交。"
      alert.addButton(withTitle: "重新启动")
      alert.addButton(withTitle: "退出")
      if alert.runModal() == .alertFirstButtonReturn { start() } else { NSApp.terminate(nil) }
    #endif
  }
  func menus() {
    let bar = NSMenu()
    func submenu(_ title: String) -> NSMenu {
      let item = bar.addItem(withTitle: title, action: nil, keyEquivalent: "")
      let menu = NSMenu(title: title)
      item.submenu = menu
      return menu
    }
    let app = submenu("DualLeaf")
    app.addItem(
      withTitle: "关于 DualLeaf",
      action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    app.addItem(.separator())
    app.addItem(
      withTitle: "隐藏 DualLeaf", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "退出 DualLeaf", action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q")
    let file = submenu("文件")
    for (title, key, command) in [
      ("打开论文…", "o", "open"), ("在访达中显示", "", "reveal"), ("另存最近导出…", "", "export"),
      ("刷新", "r", "reload"),
    ] {
      let item = file.addItem(
        withTitle: title, action: #selector(menuAction(_:)), keyEquivalent: key)
      item.representedObject = command
      item.target = self
    }
    file.addItem(.separator())
    file.addItem(
      withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = submenu("编辑")
    for (text, key, action) in [
      ("撤销", "z", "undo:"), ("重做", "Z", "redo:"), ("剪切", "x", "cut:"), ("拷贝", "c", "copy:"),
      ("粘贴", "v", "paste:"), ("全选", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: text, action: Selector(action), keyEquivalent: key)
    }
    let view = submenu("显示")
    for (label, key, step) in [("放大", "=", 1), ("缩小", "-", -1), ("实际大小", "0", 0)] {
      let item = view.addItem(withTitle: label, action: #selector(zoom(_:)), keyEquivalent: key)
      item.tag = step
      item.target = self
    }
    let windows = submenu("窗口")
    windows.addItem(
      withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(withTitle: "显示写作台", action: #selector(show), keyEquivalent: "").target = self
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }
  @objc func zoom(_ item: NSMenuItem) {
    guard let web = bridge?.view else { return }
    web.pageZoom = item.tag == 0 ? 1 : min(2, max(0.75, web.pageZoom + CGFloat(item.tag) * 0.125))
  }
  @objc func show() { window.makeKeyAndOrderFront(nil) }
  @objc func menuAction(_ item: NSMenuItem) {
    guard let command = item.representedObject as? String, let bridge, bridge.backend.alive else {
      return
    }
    show()
    if command == "reload" {
      bridge.load()
      return
    }
    guard ["open", "reveal", "export"].contains(command) else { return }
    bridge.view?.evaluateJavaScript(
      "window.dispatchEvent(new CustomEvent('paper-menu',{detail:'\(command)'}))")
  }
}
signal(SIGPIPE, SIG_IGN)
let application = NSApplication.shared
let studio = Studio()
application.setActivationPolicy(.regular)
application.delegate = studio
application.run()
