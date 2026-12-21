import AVFoundation
import UIKit
import ExpoModulesCore
import Foundation

/// Error a JavaScript handler reported (its text is already localized), or no answer in time.
public enum IntentBridgeError: Error {
  case message(String)
  case timeout
}

/// Hands App Intents (Siri, Shortcuts, Control Center, Spotlight) to the JavaScript side and waits for the answer.
///
/// The intents live in the app target (`targets/widget/_shared`); they call `IntentBridge.shared.call`. React Native
/// starts with the scene, so after a launch in the background nothing answers until the app comes forward: requests
/// wait in `queued` until JavaScript calls `ready()`.
public final class IntentBridge: @unchecked Sendable {
  public static let shared = IntentBridge()

  private let lock = NSLock()
  private var ready = false
  private var emit: (([String: Any]) -> Void)?
  private var queued: [[String: Any]] = []
  private var waiting: [String: CheckedContinuation<Data, Error>] = [:]

  /// JavaScript is running and listening.
  public var isReady: Bool {
    lock.lock()
    defer { lock.unlock() }
    return ready
  }

  /// Runs `action` in JavaScript and returns its result as JSON.
  public func call(_ action: String, _ args: [String: Any] = [:], timeout: TimeInterval = 25) async throws -> Data {
    let id = UUID().uuidString
    return try await withCheckedThrowingContinuation { continuation in
      let request: [String: Any] = ["id": id, "action": action, "args": args]
      lock.lock()
      waiting[id] = continuation
      let send = ready ? emit : nil
      if send == nil { queued.append(request) }
      lock.unlock()
      send?(request)
      DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { [weak self] in
        self?.finish(id, .failure(IntentBridgeError.timeout))
      }
    }
  }

  func attach(_ send: @escaping ([String: Any]) -> Void) {
    lock.lock()
    emit = send
    ready = false
    lock.unlock()
  }

  func detach() {
    lock.lock()
    emit = nil
    ready = false
    lock.unlock()
  }

  func markReady() {
    lock.lock()
    ready = true
    let pending = queued
    queued = []
    let send = emit
    lock.unlock()
    pending.forEach { send?($0) }
  }

  func respond(_ id: String, json: String?, error: String?) {
    if let error {
      finish(id, .failure(IntentBridgeError.message(error)))
    } else {
      finish(id, .success(Data((json ?? "null").utf8)))
    }
  }

  private func finish(_ id: String, _ result: Result<Data, Error>) {
    lock.lock()
    let continuation = waiting.removeValue(forKey: id)
    if continuation != nil { queued.removeAll { ($0["id"] as? String) == id } }
    lock.unlock()
    if continuation != nil {
      switch result {
      case .success: PlaybackLog.shared.write("intent answered")
      case .failure(let error): PlaybackLog.shared.write(error is IntentBridgeError ? "intent failed or timed out" : "intent error")
      }
    }
    continuation?.resume(with: result)
  }
}

/// JavaScript side of `IntentBridge` (`src/lib/shortcuts.ts`).
public class ShortcutsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Shortcuts")

    Events("onRequest")
    Function("trace") { (event: String) in PlaybackLog.shared.write(event) }
    AsyncFunction("readLog") { () -> String in PlaybackLog.shared.read() }
    AsyncFunction("clearLog") { PlaybackLog.shared.clear() }

    OnCreate {
      IntentBridge.shared.attach { [weak self] request in
        self?.sendEvent("onRequest", request)
      }
    }

    OnDestroy {
      IntentBridge.shared.detach()
    }

    /// The listener is set: queued requests go out now.
    Function("ready") {
      PlaybackLog.shared.write("JS ready")
      IntentBridge.shared.markReady()
    }

    Function("respond") { (id: String, json: String?, error: String?) in
      IntentBridge.shared.respond(id, json: json, error: error)
    }

    /// `shortcuts.json` changed: the app target refreshes Siri's parameter phrases and the Spotlight index.
    /// The host class lives in the app target, which this pod cannot import, so it is looked up by name.
    Function("catalogChanged") {
      let selector = NSSelectorFromString("catalogChanged")
      if let host = NSClassFromString("SonalisIntentsHost") as? NSObject.Type, host.responds(to: selector) {
        _ = host.perform(selector)
      }
    }
  }
}

/// Only technical events. Never persist URLs, titles, user input, or tokens.
public final class PlaybackLog: @unchecked Sendable {
  public static let shared = PlaybackLog()
  private let queue = DispatchQueue(label: "sonalis.diagnostics", qos: .utility)
  private let file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("playback.log")
  private var previous: URL { file.appendingPathExtension("previous") }
  private let format = ISO8601DateFormatter()
  private var observers: [NSObjectProtocol] = []

  private init() {
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let events: [(Notification.Name, String)] = [
      (UIApplication.didEnterBackgroundNotification, "background"),
      (UIApplication.didBecomeActiveNotification, "active"),
      (UIApplication.willResignActiveNotification, "inactive"),
      (UIApplication.protectedDataWillBecomeUnavailableNotification, "locked"),
      (UIApplication.protectedDataDidBecomeAvailableNotification, "unlocked"),
      (AVAudioSession.mediaServicesWereResetNotification, "media reset"),
      (AVPlayerItem.playbackStalledNotification, "playback stalled"),
      (AVAudioSession.interruptionNotification, "interruption"),
      (AVAudioSession.routeChangeNotification, "route"),
      (Notification.Name("SonalisPlaybackEvent"), "deck")
    ]
    for (name, label) in events {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
        var event = label
        if label == "deck" { event = note.object as? String ?? label }
        if label == "interruption" {
          event += " type=\(note.userInfo?[AVAudioSessionInterruptionTypeKey] ?? "-") reason=\(note.userInfo?[AVAudioSessionInterruptionReasonKey] ?? "-") options=\(note.userInfo?[AVAudioSessionInterruptionOptionKey] ?? "-")"
        }
        if label == "route" {
          event += " reason=\(note.userInfo?[AVAudioSessionRouteChangeReasonKey] ?? "-") output=\(AVAudioSession.sharedInstance().currentRoute.outputs.map { $0.portType.rawValue })"
        }
        self?.write(event)
      })
    }
    write("process start build=\(Bundle.main.infoDictionary?["CFBundleVersion"] ?? "-")")
  }

  public func write(_ message: String) {
    let now = Date()
    queue.async { [self] in
      let fm = FileManager.default
      let bytes = Data("\(format.string(from: now)) \(message.prefix(300))\n".utf8)
      do {
        try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 > 262144 {
          try? fm.removeItem(at: previous)
          try fm.moveItem(at: file, to: previous)
        }
        if !fm.fileExists(atPath: file.path) {
          try bytes.write(to: file, options: .completeFileProtectionUntilFirstUserAuthentication)
          var url = file
          var flags = URLResourceValues()
          flags.isExcludedFromBackup = true
          try url.setResourceValues(flags)
        } else {
          let handle = try FileHandle(forWritingTo: file)
          defer { try? handle.close() }
          try handle.seekToEnd()
          try handle.write(contentsOf: bytes)
        }
      } catch { NSLog("Sonalis diagnostics write failed: %ld", (error as NSError).code) }
    }
  }

  func read() -> String {
    queue.sync { [previous, file].compactMap { try? String(contentsOf: $0, encoding: .utf8) }.joined() }
  }

  func clear() {
    queue.sync {
      for url in [previous, file] { try? FileManager.default.removeItem(at: url) }
    }
  }
}
