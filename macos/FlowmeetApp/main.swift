import AppKit
import Foundation
import Darwin
import Security

final class LocalServiceSupervisor {
    private var process: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = ""
    private var didReportReady = false
    private var stopCompletion: (() -> Void)?
    private var localToken = ""

    var onUnexpectedExit: ((Int32) -> Void)?
    var onStatus: ((String) -> Void)?

    func start(installModel: Bool = false, onReady: @escaping (URL, URL) -> Void, onFailure: @escaping (String) -> Void) {
        guard let resources = Bundle.main.resourceURL else {
            onFailure("The app bundle is missing its Resources directory.")
            return
        }
        let appDirectory = resources.appendingPathComponent("app", isDirectory: true)
        let node = resources.appendingPathComponent("Runtime/node")
        let server = appDirectory.appendingPathComponent("server.js")
        let dataDirectory = ProcessInfo.processInfo.environment["FLOWMEET_COMPANION_DATA_DIR"]
            .map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("Flowmeet", isDirectory: true)
        let modelPath = dataDirectory.appendingPathComponent("models", isDirectory: true)
            .appendingPathComponent("ggml-base-q5_1.bin")
        let helper = resources.appendingPathComponent("Bin/flowmeet-whisper-live")

        guard FileManager.default.isExecutableFile(atPath: node.path),
              FileManager.default.fileExists(atPath: server.path) else {
            onFailure("The app bundle is missing its local service runtime or files.")
            return
        }

        do {
            try FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dataDirectory.path)
            localToken = try createLaunchToken()
            let child = Process()
            let pipe = Pipe()
            child.executableURL = node
            child.arguments = [server.path]
            child.currentDirectoryURL = appDirectory
            child.environment = [
                "HOME": NSHomeDirectory(),
                "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                "PORT": "0",
                "MEETROOM_DATA_DIR": dataDirectory.path,
                "FLOWMEET_LOCAL_TOKEN": localToken,
                "FLOWMEET_WHISPER_LIVE_HELPER": helper.path,
                "FLOWMEET_WHISPER_MODEL": modelPath.path,
                "FLOWMEET_MODEL_INSTALL_ENABLED": "1",
                "FLOWMEET_MODEL_INSTALL_APPROVED": installModel ? "1" : "0",
            ]
            child.standardOutput = pipe
            child.standardError = pipe
            child.terminationHandler = { [weak self] process in
                DispatchQueue.main.async {
                    if let completion = self?.stopCompletion {
                        self?.stopCompletion = nil
                        completion()
                    } else {
                        self?.onUnexpectedExit?(process.terminationStatus)
                    }
                }
            }
            pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                guard !data.isEmpty else {
                    handle.readabilityHandler = nil
                    return
                }
                let text = String(decoding: data, as: UTF8.self)
                DispatchQueue.main.async {
                    self?.consumeOutput(text, onReady: onReady, onFailure: onFailure)
                }
            }

            try child.run()
            process = child
            outputPipe = pipe
        } catch {
            onFailure("Could not start the local service: \(error.localizedDescription)")
        }
    }

    func stop(completion: @escaping () -> Void) {
        guard let process, process.isRunning else {
            completion()
            return
        }
        stopCompletion = completion
        process.terminate()
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [weak process] in
            guard let process, process.isRunning else { return }
            kill(process.processIdentifier, SIGKILL)
        }
    }

    func requestModelInstall() -> Bool {
        guard let process, process.isRunning else { return false }
        return kill(process.processIdentifier, SIGUSR2) == 0
    }

    private func consumeOutput(_ text: String, onReady: @escaping (URL, URL) -> Void, onFailure: @escaping (String) -> Void) {
        outputBuffer += text
        while let newline = outputBuffer.firstIndex(of: "\n") {
            let line = String(outputBuffer[..<newline]).trimmingCharacters(in: .whitespacesAndNewlines)
            outputBuffer.removeSubrange(...newline)
            if line.hasPrefix("Flowmeet model:") {
                onStatus?(String(line.dropFirst("Flowmeet model:".count)).trimmingCharacters(in: .whitespaces))
                continue
            }
            guard !didReportReady, line.hasPrefix("Meetroom ready at ") else { continue }
            let endpoint = String(line.dropFirst("Meetroom ready at ".count))
            guard let url = URL(string: endpoint), url.scheme == "http",
                  url.host == "127.0.0.1", let port = url.port, port > 0 else {
                onFailure("The local service reported an invalid loopback address.")
                continue
            }
            didReportReady = true
            verifyReady(url, attempts: 0, onReady: onReady, onFailure: onFailure)
            return
        }
    }

    private func verifyReady(_ url: URL, attempts: Int, onReady: @escaping (URL, URL) -> Void, onFailure: @escaping (String) -> Void) {
        var request = URLRequest(url: url.appendingPathComponent("api/bootstrap"))
        request.setValue("Bearer \(localToken)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { _, response, error in
            DispatchQueue.main.async {
                if (response as? HTTPURLResponse)?.statusCode == 200 {
                    var bootstrap = URLComponents(url: url, resolvingAgainstBaseURL: false)
                    bootstrap?.path = "/__local/bootstrap"
                    bootstrap?.fragment = self.localToken
                    guard let bootstrapURL = bootstrap?.url else {
                        onFailure("The local service bootstrap URL could not be created.")
                        return
                    }
                    onReady(url, bootstrapURL)
                } else if attempts < 20 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                        self.verifyReady(url, attempts: attempts + 1, onReady: onReady, onFailure: onFailure)
                    }
                } else {
                    onFailure("The local service did not become ready: \(error?.localizedDescription ?? "health check failed")")
                }
            }
        }.resume()
    }

    private func createLaunchToken() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw NSError(domain: "FlowmeetCompanion", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Secure token generation failed."])
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

final class FlowmeetApplication: NSObject, NSApplicationDelegate {
    private let supervisor = LocalServiceSupervisor()
    private var baseURL: URL?
    private var statusItem: NSStatusItem?
    private var statusMenuItem: NSMenuItem?
    private var modelMenuItem: NSMenuItem?
    private var modelStatus: String?
    private var terminationReplyPending = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        installStatusMenu()
        supervisor.onUnexpectedExit = { [weak self] status in
            self?.baseURL = nil
            self?.statusMenuItem?.title = "Local service stopped (\(status))"
        }
        let modelPath = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Flowmeet/models/ggml-base-q5_1.bin")
        let shouldAsk = !FileManager.default.fileExists(atPath: modelPath.path)
            && !UserDefaults.standard.bool(forKey: "flowmeet.modelSetupPrompted.v1")
        let shouldDownload = shouldAsk ? askToDownloadModel() : false
        if shouldAsk { UserDefaults.standard.set(true, forKey: "flowmeet.modelSetupPrompted.v1") }
        startService(installModel: shouldDownload)
    }

    private func startService(installModel: Bool) {
        supervisor.onStatus = { [weak self] message in
            self?.modelStatus = message
            self?.statusMenuItem?.title = message
            self?.modelMenuItem?.isEnabled = !message.hasPrefix("downloading") && !message.hasPrefix("ready")
        }
        supervisor.start(installModel: installModel, onReady: { [weak self] url, bootstrapURL in
            guard let self else { return }
            self.baseURL = url
            if let modelStatus = self.modelStatus { self.statusMenuItem?.title = modelStatus }
            else { self.statusMenuItem?.title = "Local service ready" }
            if ProcessInfo.processInfo.environment["FLOWMEET_COMPANION_NO_OPEN"] != "1" {
                NSWorkspace.shared.open(bootstrapURL)
            }
        }, onFailure: { [weak self] message in
            self?.showError(message)
        })
    }

    private func askToDownloadModel() -> Bool {
        let alert = NSAlert()
        alert.messageText = "Set up local speech recognition?"
        alert.informativeText = "Flowmeet can download and verify its Whisper model (about 60 MB). You can skip this and continue recording; local speech recognition will remain unavailable until you choose Download speech model from the Flowmeet menu. No audio is sent to a cloud service."
        alert.addButton(withTitle: "Download model")
        alert.addButton(withTitle: "Skip for now")
        return alert.runModal() == .alertFirstButtonReturn
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        terminationReplyPending = true
        supervisor.stop {
            guard self.terminationReplyPending else { return }
            self.terminationReplyPending = false
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    @objc private func openFlowmeet() {
        guard let baseURL else {
            showError("Flowmeet is still starting. Try again in a moment.")
            return
        }
        NSWorkspace.shared.open(baseURL)
    }

    @objc private func quitFlowmeet() {
        NSApp.terminate(nil)
    }

    private func installStatusMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "Flowmeet"

        let menu = NSMenu()
        let state = NSMenuItem(title: "Starting local service…", action: nil, keyEquivalent: "")
        state.isEnabled = false
        menu.addItem(state)
        let modelAction = NSMenuItem(title: "Download speech model (~60 MB)", action: #selector(downloadSpeechModel), keyEquivalent: "")
        modelAction.target = self
        menu.addItem(modelAction)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Open Flowmeet", action: #selector(openFlowmeet), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "Quit Flowmeet", action: #selector(quitFlowmeet), keyEquivalent: "q"))
        for menuItem in menu.items where menuItem.action != nil {
            menuItem.target = self
        }

        item.menu = menu
        statusItem = item
        statusMenuItem = state
        modelMenuItem = modelAction
    }

    @objc private func downloadSpeechModel() {
        modelMenuItem?.isEnabled = false
        statusMenuItem?.title = "Preparing speech model download…"
        if !supervisor.requestModelInstall() {
            statusMenuItem?.title = "Speech model retry unavailable; restart Flowmeet and try again"
            modelMenuItem?.isEnabled = true
        }
    }

    private func showError(_ message: String) {
        statusMenuItem?.title = "Local service unavailable"
        let alert = NSAlert()
        alert.messageText = "Flowmeet could not start"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.runModal()
    }
}

func runSmokeTest() -> Never {
    let supervisor = LocalServiceSupervisor()
    signal(SIGUSR1, SIG_IGN)
    let stopSignal = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
    stopSignal.setEventHandler {
        stopSignal.cancel()
        supervisor.stop { exit(0) }
    }
    stopSignal.resume()
    supervisor.onUnexpectedExit = { status in
        FileHandle.standardError.write(Data("Flowmeet service exited with status \(status)\n".utf8))
        exit(1)
    }
    let installModel = ProcessInfo.processInfo.environment["FLOWMEET_COMPANION_INSTALL_MODEL"] == "1"
    supervisor.start(installModel: installModel, onReady: { _, bootstrapURL in
        guard let path = ProcessInfo.processInfo.environment["FLOWMEET_COMPANION_READY_FILE"] else {
            FileHandle.standardError.write(Data("FLOWMEET_COMPANION_READY_FILE is required\n".utf8))
            exit(1)
        }
        do {
            try Data(bootstrapURL.absoluteString.utf8).write(to: URL(fileURLWithPath: path), options: .atomic)
        } catch {
            FileHandle.standardError.write(Data("Could not write readiness file: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }, onFailure: { message in
        FileHandle.standardError.write(Data("\(message)\n".utf8))
        exit(1)
    })
    RunLoop.main.run()
    exit(1)
}

if CommandLine.arguments.contains("--smoke-test") {
    runSmokeTest()
} else {
    let application = NSApplication.shared
    let delegate = FlowmeetApplication()
    application.delegate = delegate
    application.run()
}
