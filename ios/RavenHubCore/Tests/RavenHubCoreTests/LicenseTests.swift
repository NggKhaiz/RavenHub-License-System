import XCTest
import Foundation
@testable import RavenHubCore

/// P8.6 / A contract tests — canonical-JSON byte parity with the JS crypto
/// core, offline ECDSA verification, and fail-closed tamper gates.
/// Fixture: ios/RavenHubCore/Tests/RavenHubCoreTests/Fixtures/license-valid.json
/// (generated through packages/core sign() — same bytes all languages verify).
final class LicenseTests: XCTestCase {

    private func loadFixtureData() throws -> Data {
        guard let url = Bundle.module.url(forResource: "license-valid", withExtension: "json", subdirectory: "Fixtures") else {
            throw NSError(domain: "LicenseTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "fixture missing"])
        }
        return try Data(contentsOf: url)
    }

    private func loadFixture() throws -> (raw: [String: Any], canonical: String, pub: String, signature: String) {
        let data = try loadFixtureData()
        let raw = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let canonical = try XCTUnwrap(raw["canonical"] as? String)
        let pub = try XCTUnwrap(raw["pub"] as? String)
        let signature = try XCTUnwrap(raw["signature"] as? String)
        return (raw, canonical, pub, signature)
    }

    /// Fixture JSON → LicenseResponse (fixture itself has no `valid` field).
    private func response(from raw: [String: Any], mutate: ((inout [String: Any]) -> Void)? = nil) throws -> LicenseResponse {
        var obj = raw
        obj["valid"] = true
        if let mutate { mutate(&obj) }
        let data = try JSONSerialization.data(withJSONObject: obj)
        return try JSONDecoder().decode(LicenseResponse.self, from: data)
    }

    private let hwid = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

    // MARK: - Canonical JSON parity

    func testCanonicalMatchesFixtureByteForByte() throws {
        let (_, canonical, _, _) = try loadFixture()
        let rebuilt = try RavenHub.canonical(try XCTUnwrap(
            (try JSONSerialization.jsonObject(with: loadFixtureData()) as? [String: Any])?["payload"]
        ))
        XCTAssertEqual(rebuilt, canonical, "canonical JSON drifted from the JS crypto core")
    }

    func testCanonicalIsKeyOrderIndependent() throws {
        let (_, canonical, _, _) = try loadFixture()
        // reversed key order must serialize identically (sorted keys)
        let shuffled: [String: Any] = [
            "v": 2, "ttlHours": 168, "iat": 1765000000000, "key": "FF2-ABCDEF1234567890-1234567890ABCDEF",
            "hwid": hwid, "exp": 4102444800000, "app": "demo",
        ]
        XCTAssertEqual(try RavenHub.canonical(shuffled), canonical)
    }

    func testCanonicalEscapesMatchJSONStringify() throws {
        let s: [String: Any] = ["a": "quote\" backslash\\ newline\n tab\t ctrl\u{01}"]
        let out = try RavenHub.canonical(s)
        XCTAssertEqual(out, #"{"a":"quote\" backslash\\ newline\n tab\t ctrl\u0001"}"#)
    }

    func testCanonicalRejectsUnsupportedTypes() throws {
        // non-finite and non-JSON types throw (fail-closed, no silent coercion);
        // fractional Doubles are legal JSON numbers and stringify like JS
        XCTAssertThrowsError(try RavenHub.canonical(["x": Double.nan]))
        XCTAssertThrowsError(try RavenHub.canonical(["x": Double.infinity]))
        XCTAssertThrowsError(try RavenHub.canonical(["x": Date()]))
        XCTAssertEqual(try RavenHub.canonical(["x": 1.5]), #"{"x":1.5}"#)
    }

    // MARK: - Offline verification (happy path)

    func testValidFixtureVerifiesOffline() throws {
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw)
        // now far before exp (4102444800000 ms = year 2100)
        XCTAssertNoThrow(try RavenHub.verify(resp, appSlug: "demo", deviceHWID: hwid,
                                             now: Date(timeIntervalSince1970: 1_765_000_000)))
    }

    func testVerifySkipsDeviceCheckWhenNoLocalHWID() throws {
        // No local device id (deviceHWID nil) → bind check skipped. Mutating
        // the fixture's hwid would invalidate the signature (rightly so), so
        // the skip path is exercised from the caller side.
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw)
        XCTAssertNoThrow(try RavenHub.verify(resp, appSlug: "demo",
                                             now: Date(timeIntervalSince1970: 1_765_000_000)))
    }

    // MARK: - Fail-closed gates

    func testWrongAppRejected() throws {
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw)
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "other-app",
                                                 now: Date(timeIntervalSince1970: 1_765_000_000))) { err in
            guard let le = err as? LicenseError, case .wrongApp = le else {
                return XCTFail("expected wrongApp, got \(err)")
            }
        }
    }

    func testExpiredRejected() throws {
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw)
        // exp = 4102444800000 ms → one second past it
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "demo", deviceHWID: hwid,
                                                 now: Date(timeIntervalSince1970: 4_102_444_801))) { err in
            guard let le = err as? LicenseError, case .expired = le else {
                return XCTFail("expected expired, got \(err)")
            }
        }
    }

    func testDeviceMismatchRejected() throws {
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw)
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "demo", deviceHWID: String(repeating: "c", count: 64),
                                                 now: Date(timeIntervalSince1970: 1_765_000_000))) { err in
            guard let le = err as? LicenseError, case .deviceMismatch = le else {
                return XCTFail("expected deviceMismatch, got \(err)")
            }
        }
    }

    func testTamperedExpFailsSignature() throws {
        let (raw, _, _, _) = try loadFixture()
        let resp = try response(from: raw) { obj in
            var payload = obj["payload"] as! [String: Any]
            payload["exp"] = 9_999_999_999_999 // extend validity without re-signing
            obj["payload"] = payload
        }
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "demo", deviceHWID: hwid,
                                                 now: Date(timeIntervalSince1970: 1_765_000_000))) { err in
            XCTAssertEqual(err as? LicenseError, .badSignature, "extended exp must fail the signature, not extend validity")
        }
    }

    func testTamperedSignatureRejected() throws {
        let (raw, _, signature, _) = try loadFixture()
        var tampered = signature
        // flip one base64 character (keep length) → DER parse or verify fails.
        // Array round-trip: String's index subscript is read-only in some
        // compiler contexts ("cannot assign through subscript").
        var chars = Array(tampered)
        chars[4] = (chars[4] == "A") ? "B" : "A"
        tampered = String(chars)
        let resp = try response(from: raw) { obj in
            obj["signature"] = tampered
        }
        XCTAssertThrowsError(try RavenHub.verify(resp, appSlug: "demo", deviceHWID: hwid,
                                                 now: Date(timeIntervalSince1970: 1_765_000_000))) { err in
            guard let le = err as? LicenseError, case .badSignature = le else {
                return XCTFail("expected badSignature, got \(err)")
            }
        }
    }

    func testMalformedJSONRejected() {
        XCTAssertThrowsError(try JSONDecoder().decode(LicenseResponse.self, from: Data("{}".utf8)))
    }
}
