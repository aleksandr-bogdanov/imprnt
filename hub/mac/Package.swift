// swift-tools-version: 6.0
import PackageDescription

// The Mac app (page 223): HubKit holds everything that can be tested without a window (the API's answers, the client,
// the notifier, drafts, discovery, this Mac's services), HubApp draws it with SwiftUI and AppKit. Apple frameworks only.
let package = Package(
  name: "HubMac",
  platforms: [.macOS(.v15)],
  products: [.executable(name: "HubApp", targets: ["HubApp"])],
  targets: [
    .target(name: "HubKit"),
    .executableTarget(name: "HubApp", dependencies: ["HubKit"]),
    .testTarget(name: "HubKitTests", dependencies: ["HubKit"]),
    .testTarget(name: "HubAppTests", dependencies: ["HubApp", "HubKit"]),
  ]
)
