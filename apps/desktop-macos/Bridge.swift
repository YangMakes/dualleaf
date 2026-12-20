import AppKit
import UniformTypeIdentifiers
import WebKit

struct Policy {
  static func source(_ origin: String, _ frame: WKFrameInfo) -> Bool {
    let s = frame.securityOrigin
    return matches(origin, main: frame.isMainFrame, scheme: s.protocol, host: s.host, port: s.port)
  }
  static func matches(_ origin: String, main: Bool, scheme: String, host: String, port: Int) -> Bool
  {
    return main && "\(scheme)://\(host):\(port)" == origin
  }
  static func accepts(_ body: [String: String]) -> Bool {
    let keys = Set(body.keys)
    switch body["op"] {
    case "session": return keys == ["op"]
    case "pick":
      return keys == ["op", "scope"]
        && ["project", "skills", "materials"].contains(body["scope"] ?? "")
    case "reveal", "export":
      return keys == ["op", "project"] && UUID(uuidString: body["project"] ?? "") != nil
    case "https":
      guard keys == ["op", "url"], let value = body["url"], value.count < 2048,
        let url = URL(string: value)
      else { return false }
      return url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil
    default: return false
    }
  }
}

// No page-world script has access to the WK message handler itself.
final class Bridge: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
  let backend: Backend
  let world = WKContentWorld.world(name: "PaperStudioHost")
  weak var view: WKWebView?
  private var challenge = "", verified = false, claimed = false
  private let script = """
    document.addEventListener('paper-request', async event => {
      if (typeof event.detail !== 'string' || event.detail.length>4096) return;
      const {id,...body}=JSON.parse(event.detail);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return;
      let detail='!error';
      try { detail=await window.webkit.messageHandlers.studio.postMessage(body) } catch {}
      document.dispatchEvent(new CustomEvent('paper-response-'+id,{detail}));
    });
    """
  init(_ backend: Backend) { self.backend = backend }
  func attach() -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    config.userContentController.addScriptMessageHandler(self, contentWorld: world, name: "studio")
    config.userContentController.addUserScript(
      WKUserScript(
        source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = false
    view = web
    return web
  }
  func load() {
    guard backend.alive, let web = view, let url = URL(string: backend.origin + "/") else { return }
    challenge = UUID().uuidString
    verified = false
    claimed = false
    var request = URLRequest(url: url)
    request.setValue(challenge, forHTTPHeaderField: "X-Paper-Navigation")
    web.load(request)
  }
  func freeze() {
    verified = false
    claimed = true
    challenge = ""
    view?.stopLoading()
    view?.configuration.userContentController.removeScriptMessageHandler(
      forName: "studio", contentWorld: world)
    view?.removeFromSuperview()
    view = nil
  }
  func webView(
    _ web: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler reply: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let allow =
      backend.alive && web === view && action.targetFrame?.isMainFrame == true
      && action.request.url?.absoluteString == backend.origin + "/" && !verified
      && !challenge.isEmpty
      && action.request.value(forHTTPHeaderField: "X-Paper-Navigation") == challenge
    reply(allow ? .allow : .cancel)
  }
  func webView(
    _ web: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler reply: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    guard backend.alive, web === view, response.isForMainFrame, !verified, !challenge.isEmpty,
      let http = response.response as? HTTPURLResponse, http.statusCode == 200,
      http.url?.absoluteString == backend.origin + "/",
      http.value(forHTTPHeaderField: "X-Paper-Proof") == backend.proof("page:" + challenge)
    else {
      reply(.cancel)
      return
    }
    verified = true
    reply(.allow)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if webView === view { load() } }
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? { nil }
  func userContentController(
    _ c: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler reply: @escaping (Any?, String?) -> Void
  ) {
    guard let web = view, web === message.webView, c === web.configuration.userContentController,
      backend.alive, verified,
      message.world === world, message.name == "studio",
      Policy.source(backend.origin, message.frameInfo),
      web.url?.absoluteString == backend.origin + "/", let body = message.body as? [String: String],
      Policy.accepts(body)
    else {
      reply(nil, "拒绝访问")
      return
    }
    let generation = challenge
    let active = { [weak self] in
      self?.challenge == generation && self?.backend.alive == true && self?.verified == true
    }
    let finish: (Any?) -> Void = { result in
      guard active(), let result = result as? String else {
        reply(nil, "授权失效")
        return
      }
      reply(result, nil)
    }
    switch body["op"] {
    case "session":
      guard !claimed else {
        reply(nil, "已领取")
        return
      }
      claimed = true
      backend.request(["op": "mint"], finish)
    case "pick":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.allowsMultipleSelection = false
      let scope = body["scope"]!
      panel.message =
        scope == "project"
        ? "允许写作台访问所选论文目录及其子目录" : (scope == "skills" ? "选择含 SKILL.md 的目录以预览纯文本" : "选择只读参考材料目录")
      panel.prompt = "选择文件夹"
      guard panel.runModal() == .OK, let url = panel.url, active() else {
        finish("")
        return
      }
      backend.request(["op": "choose", "scope": scope, "path": url.path], finish)
    case "reveal":
      backend.request(body) { value in
        guard active(), let path = value as? String else {
          finish(nil)
          return
        }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
        finish("")
      }
    case "export":
      backend.request(body) { [weak self] result in
        guard let self, active(), let name = result as? String else {
          finish(nil)
          return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.message = "将最近导出的文件另存到新位置，需使用未占用的文件名。"
        if let type = UTType(filenameExtension: (name as NSString).pathExtension) {
          panel.allowedContentTypes = [type]
        }
        guard panel.runModal() == .OK, let dest = panel.url, active() else {
          finish("")
          return
        }
        var command = body
        command["path"] = dest.path
        self.backend.request(command, finish)
      }
    case "https":
      let alert = NSAlert()
      alert.messageText = "允许在系统浏览器打开链接？"
      alert.informativeText = body["url"]!
      alert.addButton(withTitle: "取消")
      alert.addButton(withTitle: "打开")
      if alert.runModal() == .alertSecondButtonReturn, active() {
        NSWorkspace.shared.open(URL(string: body["url"]!)!)
      }
      finish("")
    default: finish(nil)
    }
  }
  private func dialog(_ message: String, _ frame: WKFrameInfo, _ web: WKWebView) -> NSAlert? {
    guard web === view, backend.alive, verified, Policy.source(backend.origin, frame) else {
      return nil
    }
    let alert = NSAlert()
    alert.messageText = "DualLeaf"
    alert.informativeText = message
    alert.addButton(withTitle: "确定")
    return alert
  }
  func webView(
    _ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler done: @escaping () -> Void
  ) {
    _ = dialog(message, frame, web)?.runModal()
    done()
  }
  func webView(
    _ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler done: @escaping (Bool) -> Void
  ) {
    let alert = dialog(message, frame, web)
    alert?.addButton(withTitle: "取消")
    done(alert?.runModal() == .alertFirstButtonReturn)
  }
  func webView(
    _ web: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
    initiatedByFrame frame: WKFrameInfo, completionHandler done: @escaping (String?) -> Void
  ) {
    guard let alert = dialog(prompt, frame, web) else {
      done(nil)
      return
    }
    alert.addButton(withTitle: "取消")
    let text = NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 26))
    text.stringValue = defaultText ?? ""
    alert.accessoryView = text
    alert.window.initialFirstResponder = text
    done(alert.runModal() == .alertFirstButtonReturn ? text.stringValue : nil)
  }
}
