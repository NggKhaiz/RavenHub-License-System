import XCTest
import Foundation
@testable import RavenHubCore

/// Runtime protection contract: debugger/jailbreak probes never crash or
/// false-positive on the macOS CI host, known-answer self-tests pin the
/// canonicalizer against the JS reference, and `verify(strict:)` runs the
/// fail-closed gate before trusting any license.
final class ProtectionTests: XCTestCase {

    // MARK: - Probes

    func testDebuggerProbeIsSafeAndFalseOnCI() {
        // CI runs `swift test` without a debugger — must report false.
        // (If this ever fails, the runner is being traced — investigate
        // the CI host, not the SDK.)
        XCTAssertFalse(Protection.isDebuggerAttached())
    }

    func testJailbreakProbeFalseOnMacOS() {
        // `#if os(iOS)` guard: macOS has /bin/bash etc. — the probe must
        // not even look at host paths outside iOS.
        #if os(macOS)
        XCTAssertFalse(Protection.isJailbroken())
        #endif
    }

    // MARK: - Known-answer self-test

    func testSelfTestVectorsPass() {
        XCTAssertTrue(Protection.selfTest(), "canonicalizer KAT drifted from the JS reference")
    }

    func testAssertSecurePassesInCI() throws {
        try Protection.assertSecure()
    }

    func testObfuscatedStringsDecodeExactly() {
        // purpose/domainPrefix go through Obf — values must be byte-identical
        // to the public constants every server signature was made with.
        XCTAssertEqual(RavenHub.purpose, "license-res")
        XCTAssertEqual(RavenCRL.purpose, "crl")
    }

    func testObfDecodeMatchesPinnedVector() {
        // pinned mask of "license-res" @ key 0x5A (same bytes as RavenHub.purpose)
        let masked: [UInt8] = [54, 50, 59, 60, 48, 44, 57, 112, 32, 54, 35]
        XCTAssertEqual(Obf.d(masked, key: 0x5A), "license-res")
        // XOR transform is its own inverse: masking the plaintext again
        // must reproduce the ciphertext byte-for-byte
        let original = Array("license-res".utf8)
        let remasked = original.enumerated().map { (i, b) in b ^ 0x5A ^ UInt8(truncatingIfNeeded: i) }
        XCTAssertEqual(remasked, masked)
    }

    // MARK: - strict verify (protection gate + fixture)

    private func fixtureResponse() throws -> LicenseResponse {
        guard let url = Bundle.module.url(forResource: "license-valid", withExtension: "json", subdirectory: "Fixtures") else {
            throw NSError(domain: "ProtectionTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "fixture missing"])
        }
        let data = try Data(contentsOf: url)
        var obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        obj["valid"] = true
        let cleaned = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder().decode(LicenseResponse.self, from: cleaned)
    }

    func testStrictVerifyAcceptsValidFixture() throws {
        let resp = try fixtureResponse()
        XCTAssertNoThrow(try RavenHub.verify(resp, appSlug: "demo", strict: true))
    }

    func testStrictVerifyStillRejectsCrossAppReplay() throws {
        let resp = try fixtureResponse()
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "other-app", strict: true)) { err in
            guard case LicenseError.wrongApp = err else {
                return XCTFail("expected wrongApp, got \(err)")
            }
        }
    }

    func testDefaultVerifyUnchangedWithoutStrict() throws {
        // default path (strict: false) — source-compatible with v1 API
        let resp = try fixtureResponse()
        XCTAssertNoThrow(try RavenHub.verify(resp, appSlug: "demo"))
    }
}
