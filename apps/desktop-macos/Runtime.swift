import AppKit
import CryptoKit

let fm = FileManager.default
let home = fm.homeDirectoryForCurrentUser
let defaultPath =
  "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Library/TeX/texbin"

enum RuntimeResolver {
  static let managers = [
    ".local/share/mise/installs/node", ".nvm/versions/node", ".volta/tools/image/node",
    ".asdf/installs/nodejs",
  ]
  static var candidates: [String] {
    #if ACCEPTANCE
      var paths = [String]()
    #else
      var paths = [UserDefaults.standard.string(forKey: "verifiedNode") ?? ""]
    #endif
    paths += (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map {
      String($0) + "/node"
    }
    paths += ["/opt/homebrew/bin/node", "/usr/local/bin/node"]
    for name in managers {
      let dir = home.appendingPathComponent(name).path
      let versions = (try? fm.contentsOfDirectory(atPath: dir)) ?? []
      paths += versions.sorted { $0.localizedStandardCompare($1) == .orderedDescending }.map {
        dir + "/" + $0 + "/bin/node"
      }
    }
    return paths
  }
  static func clean(_ node: URL) -> [String: String] {
    [
      "HOME": home.path, "USER": NSUserName(), "LANG": "en_US.UTF-8",
      "TMPDIR": fm.temporaryDirectory.path,
      "PATH": node.deletingLastPathComponent().path + ":" + defaultPath,
    ]
  }
  static func trusted(_ path: String) -> URL? {
    guard path.hasPrefix("/"), fm.isExecutableFile(atPath: path) else { return nil }
    let url = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
    let p = url.path
    let standard =
      p == "/usr/local/bin/node"
      || p.range(
        of: #"^/(opt/homebrew|usr/local)/(Cellar/node(@\d+)?/[^/]+/|opt/node(@\d+)?/)?bin/node$"#,
        options: .regularExpression) != nil
    let managed = managers.contains { dir in
      let prefix = home.appendingPathComponent(dir).path + "/"
      return p.hasPrefix(prefix)
        && p.dropFirst(prefix.count).range(
          of: #"^v?\d+\.\d+\.\d+/bin/node$"#, options: .regularExpression) != nil
    }
    guard standard || managed else { return nil }
    var item = url
    while item.path != "/" {
      guard let attr = try? fm.attributesOfItem(atPath: item.path),
        let owner = attr[.ownerAccountID] as? NSNumber, [0, getuid()].contains(owner.uint32Value),
        let mode = attr[.posixPermissions] as? NSNumber, mode.intValue & 2 == 0,
        mode.intValue & 16 == 0
          || (item != url && (attr[.groupOwnerAccountID] as? NSNumber)?.intValue == 80),
        !fm.fileExists(atPath: item.path + "/.paper-workbench"),
        item.path == "/opt/homebrew" || !fm.fileExists(atPath: item.path + "/.git")
      else { return nil }
      item.deleteLastPathComponent()
    }
    guard let f = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? f.close() }
    guard let magic = try? f.read(upToCount: 4),
      [Data([207, 250, 237, 254]), Data([202, 254, 186, 190]), Data([202, 254, 186, 191])].contains(
        magic)
    else { return nil }
    return url
  }
  static func verify(_ path: String) -> URL? {
    guard let node = trusted(path) else { return nil }
    let task = Process()
    let pipe = Pipe()
    task.executableURL = node
    task.arguments = ["-p", "process.arch+' '+process.versions.node.split('.')[0]"]
    task.environment = clean(node)
    task.currentDirectoryURL = URL(fileURLWithPath: "/")
    task.standardOutput = pipe
    task.standardInput = FileHandle.nullDevice
    task.standardError = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    task.terminationHandler = { _ in done.signal() }
    do { try task.run() } catch { return nil }
    guard done.wait(timeout: .now() + 3) == .success else {
      if task.isRunning { kill(task.processIdentifier, SIGKILL) }
      return nil
    }
    guard task.terminationStatus == 0, let data = try? pipe.fileHandleForReading.readToEnd(),
      let text = String(data: data, encoding: .utf8),
      ["arm64 24\n", "arm64 26\n"].contains(text)
    else { return nil }
    return node
  }
  static func resolve() -> URL? {
    var seen = Set<String>()
    for path in candidates where seen.insert(path).inserted {
      if let node = verify(path) { return node }
    }
    return nil
  }
}

final class Backend {
  let task = Process()
  private let input = Pipe(), output = Pipe()
  private var waiting = [String: (Any?) -> Void]()
  private let secret = SymmetricKey(size: .bits256)
  private(set) var port = 0
  var origin: String { "http://127.0.0.1:\(port)" }
  var alive: Bool { task.isRunning && port > 0 }
  var died: (() -> Void)?
  func proof(_ message: String) -> String {
    HMAC<SHA256>.authenticationCode(for: Data(message.utf8), using: secret).map {
      String(format: "%02x", $0)
    }.joined()
  }
  func launch(_ node: URL, resources: URL, data: URL, cache: URL, ready: @escaping () -> Void)
    throws
  {
    var env = RuntimeResolver.clean(node)
    env["PAPER_DATA_DIR"] = data.path
    env["PAPER_CACHE_DIR"] = cache.path
    env["PAPER_WEB_DIR"] = resources.appendingPathComponent("web").path
    env["PAPER_EXAMPLES_DIR"] = resources.appendingPathComponent("examples").path
    task.environment = env
    task.executableURL = node
    task.arguments = [resources.appendingPathComponent("server/main.mjs").path, "--desktop"]
    task.currentDirectoryURL = URL(fileURLWithPath: "/")
    task.standardInput = input
    task.standardOutput = output
    task.standardError = FileHandle.nullDevice
    task.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.port = 0
        let replies = self.waiting.values
        self.waiting.removeAll()
        self.died?()
        for reply in replies { reply(nil) }
      }
    }
    try task.run()
    let reader = output.fileHandleForReading
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var buffer = Data()
      while true {
        let chunk = reader.availableData
        if chunk.isEmpty { break }
        buffer.append(chunk)
        if buffer.count > 65536 { break }
        while let index = buffer.firstIndex(of: 10) {
          let line = buffer.prefix(upTo: index)
          buffer.removeSubrange(...index)
          guard let answer = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
            let id = answer["id"] as? String
          else { continue }
          DispatchQueue.main.async { [weak self] in
            self?.waiting.removeValue(forKey: id)?(answer["value"])
          }
        }
      }
    }
    let key = secret.withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
    request(["op": "start", "key": key]) { [weak self] result in
      guard let self, self.task.isRunning else { return }
      guard let result = result as? [String: Any], let port = result["port"] as? Int,
        (1...65535).contains(port),
        result["proof"] as? String == self.proof("ready:\(port)")
      else {
        self.task.terminate()
        return
      }
      self.port = port
      ready()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
      if let self, self.task.isRunning, self.port == 0 { self.task.terminate() }
    }
  }
  func request(_ message: [String: String], _ completion: @escaping (Any?) -> Void) {
    guard task.isRunning else {
      completion(nil)
      return
    }
    let id = UUID().uuidString
    var object = message
    object["id"] = id
    waiting[id] = completion
    do {
      var line = try JSONSerialization.data(withJSONObject: object)
      line.append(10)
      try input.fileHandleForWriting.write(contentsOf: line)
    } catch { waiting.removeValue(forKey: id)?(nil) }
  }
  func shutdown() {
    guard task.isRunning else { return }
    request(["op": "shutdown"]) { _ in }
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
      if let self, self.task.isRunning { kill(self.task.processIdentifier, SIGKILL) }
    }
  }
}
