// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "KeptNativeStore",
    platforms: [.iOS("18.0"), .macOS(.v13)],
    products: [.library(name: "KeptNativeStore", targets: ["KeptNativeStore"])],
    targets: [
        // Label rendering, PDF output and printer protocols. KeptNativeStore re-exports it, so the
        // app links one product and the Xcode project needs no change.
        .target(name: "KeptPrintKit"),
        .target(name: "KeptNativeStore", dependencies: ["KeptPrintKit"]),
        .testTarget(name: "KeptNativeStoreTests", dependencies: ["KeptNativeStore"]),
        .testTarget(name: "KeptPrintKitTests", dependencies: ["KeptPrintKit"], resources: [.copy("Fixtures")])
    ]
)
