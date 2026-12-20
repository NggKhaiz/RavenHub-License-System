import Foundation
import CryptoKit

/// Signed CRL verification — parity with server-go/internal/ffkey/crl.go and
/// packages/core/src/crl.js. The signature covers the canonical scalar payload
/// {seq, iat, entries: "<kh>:<reason>:<at>,…"} (sorted by kh) under the
/// domain `FF1|crl|<canonical>`.
public struct CRLRevision: Codable, Sendable, Equatable {
    public let seq: Int64
    public let iat: Int64
    public let entries: [CRLEntry]
    public let sig: String

    public struct CRLEntry: Codable, Sendable, Equatable {
        public let kh: String    // sha256(key) first 8 bytes, hex (16 chars)
        public let reason: String
        public let at: Int64
    }
}

public enum RavenCRL {
    /// XOR-obfuscated ("crl" @ key 0x3C) — no plaintext literal in binary.
    public static let purpose = Obf.d([95, 79, 82], key: 0x3C)
    /// XOR-obfuscated "FF1|" @ key 0xA5 (parity with RavenHub.domainPrefix).
    static let domainPrefix = Obf.d([227, 226, 150, 218], key: 0xA5)
    private static let reasons: Set<String> = ["revoked", "expired", "compromised"]

    /// sha256(full key) → first 8 bytes as lowercase hex (parity keyHashOf).
    public static func keyHashOf(_ key: String) -> String {
        let digest = SHA256.hash(data: Data(key.utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(16))
    }

    /// Deterministic entries digest — parity entriesDigest (Go/Node).
    public static func entriesDigest(_ entries: [CRLRevision.CRLEntry]) -> String {
        entries.map { "\($0.kh):\($0.reason):\($0.at)" }.joined(separator: ",")
    }

    /// Verify a revision. NEVER throws — false always means reject.
    /// - Parameters:
    ///   - publicKeyPem: signer public key (PEM, SPKI)
    ///   - rev: revision as received (untrusted)
    ///   - highestSeen: client's monotonic seq cursor (anti-rollback);
    ///     pass 0 when no revision has been seen yet. A rev with
    ///     `seq < highestSeen` MUST be rejected before signature use.
    public static func verify(
        publicKeyPem: String,
        rev: CRLRevision,
        highestSeen: Int64 = 0
    ) -> Bool {
        // anti-rollback first — cheap, no crypto
        guard rev.seq >= highestSeen else { return false }
        guard !rev.sig.isEmpty else { return false }

        // canonical form: strictly ascending kh (rejects re-ordered lists)
        guard rev.entries.count <= 1 || zip(rev.entries, rev.entries.dropFirst())
                .allSatisfy({ $0.0.kh < $0.1.kh }) else { return false }
        // entry shape
        for e in rev.entries {
            guard e.kh.range(of: "^[0-9a-f]{16}$", options: .regularExpression) != nil,
                  reasons.contains(e.reason),
                  e.at >= 0 else { return false }
        }

        // PEM → DER SPKI
        let b64 = publicKeyPem
            .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "\n", with: "")
            .replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: " ", with: "")
        guard let pubData = Data(base64Encoded: b64),
              let publicKey = try? P256.Signing.PublicKey(derRepresentation: pubData) else {
            return false
        }
        guard let sigData = Data(base64Encoded: rev.sig),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: sigData) else {
            return false
        }

        // Canonical payload = {seq, iat, entries: "<kh>:<reason>:<at>,…"}
        // — `entries` is the comma-joined DIGEST STRING (Node signCRL:
        // entriesDigest(sorted); Go: same), NOT the raw array. seq/iat must
        // be Int — Int64 misses canonical()'s `case let n as Int`, throws,
        // and verify() collapses to false.
        let payload: [String: Any] = [
            "seq": Int(rev.seq),
            "iat": Int(rev.iat),
            "entries": entriesDigest(rev.entries),
        ]
        guard let canon = try? RavenHub.canonical(payload) else { return false }
        let domain = "\(domainPrefix)\(purpose)|\(canon)"
        // CryptoKit hashes the domain bytes with SHA-256 internally —
        // same prehash contract as the Node/Go signers.
        return publicKey.isValidSignature(signature, for: Data(domain.utf8))
    }
}
