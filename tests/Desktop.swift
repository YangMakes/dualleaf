import AppKit
import WebKit

// Built only into a temporary XCTest-style host. No debugging messages,
// scripts, credentials or test entry points are included in the product.
private var stage = 0
private var polls = 0
private var oldPID: Int32 = 0
#if FINDER_TEST
  private let testData = home.appendingPathComponent("Library/Caches/DualLeaf")
#else
  private let testData = URL(fileURLWithPath: ProcessInfo.processInfo.environment["TEST_DATA"]!)
#endif
private func record(_ text: String) {
  let value = text + "\n"
  #if FINDER_TEST
    let log = testData.appendingPathComponent("native-check.txt")
    var bytes = (try? Data(contentsOf: log)) ?? Data()
    bytes.append(Data(value.utf8))
    try! bytes.write(to: log, options: .atomic)
  #else
    FileHandle.standardOutput.write(Data(value.utf8))
  #endif
}
extension Studio {
  func test(_ web: WKWebView) {
    if polls == 0 {
      guard let server = backend else {
        fail("server")
        return
      }
      let origin = server.origin
      precondition(
        !Policy.matches(origin, main: false, scheme: "http", host: "127.0.0.1", port: server.port))
      precondition(
        !Policy.matches(origin, main: true, scheme: "http", host: "localhost", port: server.port))
      precondition(
        !Policy.matches(
          origin, main: true, scheme: "http", host: "127.0.0.1", port: server.port + 1))
      precondition(!Policy.accepts(["op": "pick", "scope": "project", "path": "/tmp"]))
      precondition(!Policy.accepts(["op": "shell"]))
      precondition(!Policy.accepts(["op": "https", "url": "file:///"]))
      precondition(!RuntimeResolver.clean(server.task.executableURL!).keys.contains("NODE_PATH"))
      precondition(!RuntimeResolver.clean(server.task.executableURL!).keys.contains("NODE_OPTIONS"))
      precondition(RuntimeResolver.verify(testData.appendingPathComponent("node").path) == nil)
      record("T100 rejected temporary executable and cleaned environment")
      if ProcessInfo.processInfo.environment["TEST_HOLD"] == "yes" {
        record("backend " + String(server.task.processIdentifier))
        return
      }
      let keys = NSApp.mainMenu!.items.flatMap { $0.submenu?.items ?? [] }.map { $0.keyEquivalent }
      precondition(["q", "w", "z", "x", "c", "v", "a", "o", "r"].allSatisfy { keys.contains($0) })
      web.window?.appearance = NSAppearance(named: .aqua)
      let smaller = NSMenuItem()
      smaller.tag = -1
      self.zoom(smaller)
      self.zoom(smaller)
      web.window?.setContentSize(NSSize(width: 1200, height: 680))
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      web.evaluateJavaScript(
        """
        document.querySelector('.subsection')?.closest('.row')?.scrollIntoView({block:'start'}); window.scrollBy(0,-57);

        JSON.stringify({exposed:!!window.webkit?.messageHandlers?.studio,aligned:Array.from(document.querySelectorAll('article .row:not(.legend)')).every(r=>{const [a,b]=r.querySelectorAll(':scope>div');return a&&b&&a.offsetWidth===b.offsetWidth&&a.offsetTop===b.offsetTop}),ready:document.querySelectorAll('.sample').length,live:document.documentElement.dataset.live,
         math:document.querySelectorAll('.katex').length,media:document.querySelectorAll('.media canvas').length,
         rows:document.querySelectorAll('article .row:not(.legend)').length,
         text:document.body?.innerText.slice(0,145)??'',error:document.querySelector('.error')?.innerText??''})
        """
      ) { value, err in
        polls += 1
        if polls % 12 == 1 {
          record("poll \(stage) " + (value as? String ?? err?.localizedDescription ?? "nil"))
        }
        if polls > 80 {
          self.fail("WK timeout")
          return
        }
        guard let data = (value as? String)?.data(using: .utf8),
          let v = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let pid = self.backend?.task.processIdentifier
        else {
          self.test(web)
          return
        }
        if stage == 0 && v["ready"] as? Int == 2 {
          guard v["exposed"] as? Bool == false else {
            self.fail("isolated handler exposed")
            return
          }
          record("T95 rejected frame, origin, unlisted commands, isolated content world")
          oldPID = pid
          record("T99 verified Node discovery and native handshake")
          stage = 1
          web.evaluateJavaScript("document.querySelector('.sample').click()")
        } else if stage == 1 && v["live"] as? String == "connected" && (v["rows"] as? Int ?? 0) > 10
          && (v["math"] as? Int ?? 0) > 0 && (v["media"] as? Int ?? 0) > 0
        {
          guard v["aligned"] as? Bool == true else {
            self.fail("alignment")
            return
          }
          stage = 2
          record("T106 real WK rows, KaTeX, worker PDF canvas, WebSocket")
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.capture(web) }
          return
        } else if stage == 3 && v["ready"] as? Int == 2 {
          guard oldPID == pid else {
            self.fail("service restarted")
            return
          }
          record("T103 reload kept original backend")
          stage = 4
          web.evaluateJavaScript("document.querySelectorAll('.sample')[1].click()")
        } else if stage == 4 && (v["text"] as? String ?? "").contains("DOCX")
          && v["live"] as? String == "connected"
        {
          record("T106 DOCX sample and reconnect")
          stage = 5
          #if FINDER_TEST
            guard let window = web.window else {
              self.fail("no window")
              return
            }
            window.performClose(nil)
            guard !window.isVisible, self.backend?.alive == true else {
              self.fail("close")
              return
            }
            _ = self.applicationShouldHandleReopen(NSApp, hasVisibleWindows: false)
            guard window.isVisible else {
              self.fail("reopen")
              return
            }
            record("T103 close/reopen preserved backend, terminating through NSApp")
            NSApp.terminate(nil)
          #else
            kill(pid, SIGKILL)
          #endif
          return
        }
        self.test(web)
      }
    }
  }
  func capture(_ web: WKWebView) {
    guard let frame = web.window?.contentView?.superview else {
      fail("missing frame")
      return
    }
    if let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) {
      frame.cacheDisplay(in: frame.bounds, to: rep)
      try? rep.representation(using: .png, properties: [:])?.write(
        to: testData.appendingPathComponent("window.png"))
    }
    web.takeSnapshot(with: nil) { image, error in
      guard let data = image?.tiffRepresentation,
        let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
      else {
        self.fail("snapshot")
        return
      }
      try! png.write(to: testData.appendingPathComponent("web.png"))
      self.navigation(web)
    }
  }
  func navigation(_ web: WKWebView) {
    let origin = web.url
    web.evaluateJavaScript(
      """
        window.open('https://example.invalid'); location.href='file:///';
      """)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      guard web.url == origin else {
        self.fail("navigation")
        return
      }
      web.evaluateJavaScript("location.href='https://example.invalid/'")
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
        guard web.url == origin else {
          self.fail("external")
          return
        }
        record("T96 navigation refused")
        stage = 3
        guard
          let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
            windowNumber: web.window!.windowNumber, context: nil, characters: "r",
            charactersIgnoringModifiers: "r", isARepeat: false, keyCode: 15),
          NSApp.mainMenu!.performKeyEquivalent(with: event)
        else {
          self.fail("shortcut")
          return
        }
        self.test(web)
      }
    }
  }
  func testFailure() {
    guard stage == 5, bridge == nil, backend == nil else {
      record("unexpected backend loss")
      exit(2)
    }
    record("T97 termination revoked bridge and removed old page")
    exit(0)
  }
  func fail(_ reason: String) {
    record("FAILED " + reason)
    backend?.shutdown()
    exit(2)
  }
}
