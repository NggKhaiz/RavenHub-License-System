import XCTest
import Foundation
@testable import RavenHubCore

/// Plan §B5 — the SAME CRL fixture signed by packages/core must verify in
/// Swift: canonical payload parity, fail-closed tamper gates, anti-rollback.
final class CRLTests: XCTestCase {

    private struct Fixture: Decodable {
        let purpose: String
        let pub: String
        let digest: String
        let rev: CRLRevision
    }

    private func loadFixture() throws -> Fixture {
        guard let url = Bundle.module.url(forResource: "crl-fixture", withExtension: "json", subdirectory: "Fixtures") else {
            throw NSError(domain: "CRLTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "crl-fixture missing"])
        }
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(Fixture.self, from: data)
    }

    func testNodeSignedFixtureVerifies() throws {
        let fx = try loadFixture()
        XCTAssertEqual(fx.purpose, "crl")
        XCTAssertTrue(RavenCRL.verify(publicKeyPem: fx.pub, rev: fx.rev),
                      "Node-signed fixture must verify in Swift")
    }

    func testDigestParity() throws {
        let fx = try loadFixture()
        XCTAssertEqual(RavenCRL.entriesDigest(fx.rev.entries), fx.digest,
                       "entries digest drifted from Node/Go canonical form")
    }

    func testTamperedSeqRejects() throws {
        let fx = try loadFixture()
        let bad = CRLRevision(seq: fx.rev.seq + 1, iat: fx.rev.iat,
                              entries: fx.rev.entries, sig: fx.rev.sig)
        XCTAssertFalse(RavenCRL.verify(publicKeyPem: fx.pub, rev: bad))
    }

    func testUnsortedEntriesReject() throws {
        let fx = try loadFixture()
        let bad = CRLRevision(seq: fx.rev.seq, iat: fx.rev.iat,
                              entries: Array(fx.rev.entries.reversed()), sig: fx.rev.sig)
        XCTAssertFalse(RavenCRL.verify(publicKeyPem: fx.pub, rev: bad),
                       "non-canonical (reordered) entries must reject")
    }

    func testAntiRollbackLowerSeqReject() throws {
        let fx = try loadFixture()
        // client has already seen seq → a lower/equal-but-lower revision dies
        XCTAssertFalse(RavenCRL.verify(publicKeyPem: fx.pub, rev: fx.rev,
                                       highestSeen: fx.rev.seq + 1),
                       "seq < highestSeen must reject before any crypto")
    }

    func testKeyHashVectorMatchesNode() {
        // sha256("FOX-0123456789ABCDEF-01234567")[:8] hex — vector from Node
        XCTAssertEqual(RavenCRL.keyHashOf("FOX-0123456789ABCDEF-01234567"),
                       "5b7abd3963dd5052")
    }

    func testWrongKeyRejects() throws {
        let fx = try loadFixture()
        let other = """
        -----BEGIN PUBLIC KEY-----
        MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZscgKSwcJrlxnTqIBuAUxwV2niFI
        PwBsJktw7ZmpDoY0Dv+m6dnQLvESNdF/xnegZx2CZ2rYYk2Da7w2V8bDTg==
        -----END PUBLIC KEY-----
        """
        // sanity: that IS the fixture key — build a structurally-valid but
        // different key by flipping one base64 char in the body
        let wrong = other.replacingOccurrences(of: "ZscgKSwc", with: "ZscgKSwd")
        XCTAssertFalse(RavenCRL.verify(publicKeyPem: wrong, rev: fx.rev),
                       "wrong public key must reject")
    }
}
