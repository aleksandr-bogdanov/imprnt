import SwiftUI
import HubKit

@main struct ProofApp: App {
  init() {
    Task {
      let addr = BoardAddress(UserDefaults.standard.string(forKey: "probe") ?? "127.0.0.1:1")!
      let r = await BoardClient(address: addr).meta()
      let text: String
      switch r { case .ok(let m): text = "ok \(m.machine)"; case .failed(let o): text = o.line(addr) }
      try? text.write(toFile: UserDefaults.standard.string(forKey: "out") ?? "/dev/null", atomically: true, encoding: .utf8)
    }
  }
  var body: some Scene { MenuBarExtra { Text(verbatim: "x") } label: { Image(systemName: "circle.hexagongrid") } }
}
