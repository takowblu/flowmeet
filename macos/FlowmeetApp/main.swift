import AppKit
import Foundation
import Darwin

final class FlowmeetApplication: NSObject, NSApplicationDelegate {
    private var service: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = ""
    private var baseURL: URL?
    private var statusItem: NSStatusItem?
    private var statusMenuItem: NSMenuItem?
    private var terminationReplyPending = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        installStatusMenu()
        startService()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let service, service.isRunning else { return .terminateNow }

        terminationReplyPending = true
        service.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.terminationReplyPending else { return }
                self.terminationReplyPending = false
                NSApp.reply(toApplicationShouldTerminate: true)
            }
        }
        service.terminate()
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [weak service] in
            guard let service, service.isRunning else { return }
            kill(service.processIdentifier, SIGKILL)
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
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Open Flowmeet", action: #selector(openFlowmeet), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "Quit Flowmeet", action: #selector(quitFlowmeet), keyEquivalent: "q"))
        for menuItem in menu.items where menuItem.action != nil {
            menuItem.target = self
        }

        item.menu = menu
        statusItem = item
        statusMenuItem = state
    }

    private func startService() {
        guard let resources = Bundle.main.resourceURL else {
            showError("The app bundle is missing its Resources directory.")
            return
        }
        let appDirectory = resources.appendingPathComponent("app", isDirectory: true)
        let node = resources.appendingPathComponent("Runtime/node")
        let server = appDirectory.appendingPathComponent("server.js")
        let dataDirectory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Flowmeet", isDirectory: true)

        guard FileManager.default.isExecutableFile(atPath: node.path),
              FileManager.default.fileExists(atPath: server.path) else {
            showError("The app bundle is missing its local service runtime or files.")
            return
        }

        do {
            try FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true)
            let process = Process()
            let pipe = Pipe()
            process.executableURL = node
            process.arguments = [server.path]
            process.currentDirectoryURL = appDirectory
            process.environment = [
                "HOME": NSHomeDirectory(),
                "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                "PORT": "0",
                "MEETROOM_DATA_DIR": dataDirectory.path,
            ]
            process.standardOutput = pipe
            process.standardError = pipe
            process.terminationHandler = { [weak self] process in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.statusMenuItem?.title = "Local service stopped (\(process.terminationStatus))"
                    self.baseURL = nil
                }
            }
            pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                guard !data.isEmpty else {
                    handle.readabilityHandler = nil
                    return
                }
                let text = String(decoding: data, as: UTF8.self)
                DispatchQueue.main.async { self?.consumeOutput(text) }
            }

            try process.run()
            service = process
            outputPipe = pipe
        } catch {
            showError("Could not start the local service: \(error.localizedDescription)")
        }
    }

    private func consumeOutput(_ text: String) {
        outputBuffer += text
        while let newline = outputBuffer.firstIndex(of: "\n") {
            let line = String(outputBuffer[..<newline]).trimmingCharacters(in: .whitespacesAndNewlines)
            outputBuffer.removeSubrange(...newline)
            guard line.hasPrefix("Meetroom ready at ") else { continue }
            let endpoint = String(line.dropFirst("Meetroom ready at ".count))
            guard let url = URL(string: endpoint), url.scheme == "http",
                  url.host == "127.0.0.1", let port = url.port, port > 0 else {
                showError("The local service reported an invalid loopback address.")
                continue
            }
            verifyReady(url)
            return
        }
    }

    private func verifyReady(_ url: URL, attempts: Int = 0) {
        URLSession.shared.dataTask(with: url.appendingPathComponent("api/bootstrap")) { [weak self] _, response, error in
            DispatchQueue.main.async {
                guard let self else { return }
                if (response as? HTTPURLResponse)?.statusCode == 200 {
                    self.baseURL = url
                    self.statusMenuItem?.title = "Local service ready"
                    NSWorkspace.shared.open(url)
                } else if attempts < 20 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                        self.verifyReady(url, attempts: attempts + 1)
                    }
                } else {
                    self.showError("The local service did not become ready: \(error?.localizedDescription ?? "health check failed")")
                }
            }
        }.resume()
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

let application = NSApplication.shared
let delegate = FlowmeetApplication()
application.delegate = delegate
application.run()
