// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "RavenHubCore",
    platforms: [
        .iOS(.v15),
        .macOS(.v12),
    ],
    products: [
        .library(name: "RavenHubCore", targets: ["RavenHubCore"]),
    ],
    targets: [
        .target(name: "RavenHubCore"),
        .testTarget(
            name: "RavenHubCoreTests",
            dependencies: ["RavenHubCore"],
            resources: [
                .copy("Fixtures"),
            ]
        ),
    ]
)
