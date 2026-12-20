import Foundation
import CryptoKit

/// Errors — fail-closed: every failure mode is explicit; nothing ever
/// returns "valid" on ambiguity.
public enum LicenseError: Error, Equatable, Sendable {
    case malformedPayload
    case badSignature
    case wrongPurpose
    case wrongApp(expected: String, got: String)
    case expired(at: Date)
    case deviceMismatch(expected: String, got: String)
    case unsupportedVersion(Int)
}

/// Server-signed license payload (Node `simpleValidate` response shape).
/// `signature` = base64 DER ECDSA P-256 over
/// `FF1|license-res|<canonical(payload)>` — byte-parity with
/// packages/core/src/ecdsa.js + canonical.js.
public struct LicenseResponse: Codable, Sendable {
    public let valid: Bool
    public let payload: Payload
    public let signature: String
    public let pub: String

    public struct Payload: Codable, Sendable {
        public let key: String
        public let hwid: String
        public let app: String
        public let exp: Double
        public let iat: Double
        public let ttlHours: Double
        public let v: Int
    }
}

public enum RavenHub {
    /// XOR-obfuscated ("license-res" @ key 0x5A) — same value, no plaintext
    /// literal in the binary (Protection.swift / Obf).
    public static let purpose = Obf.d(
        [54, 50, 59, 60, 48, 44, 57, 112, 32, 54, 35], key: 0x5A
    )
    /// XOR-obfuscated "FF1|" @ key 0xA5 — domain-separation prefix.
    static let domainPrefix = Obf.d([227, 226, 150, 218], key: 0xA5)

    // MARK: - Canonical JSON (parity with packages/core/src/canonical.js)

    /// Deterministic serialization: recursively sorted keys, no whitespace,
    /// JSON.stringify-compatible escaping. Only the types the license
    /// payload uses are supported (string / int-like Double / Bool) —
    /// anything else throws (fail-closed, no silent coercion).
    public static func canonical(_ value: Any) throws -> String {
        switch value {
        case is NSNull:
            return "null"
        case let s as String:
            return jsonString(s)
        case let b as Bool:
            // Bool check must precede NSNumber/Double bridging
            return b ? "true" : "false"
        case let n as Int:
            return String(n)
        case let d as Double:
            guard d.isFinite else { throw LicenseError.malformedPayload }
            // integer-valued doubles print exactly like JS JSON.stringify
            if d.truncatingRemainder(dividingBy: 1) == 0,
               abs(d) < 9_007_199_254_740_992 {
                return String(Int64(d))
            }
            return String(d)
        case let arr as [Any]:
            return "[" + (try arr.map { try canonical($0) }).joined(separator: ",") + "]"
        case let dict as [String: Any]:
            let keys = dict.keys.sorted()
            let parts = try keys.map { k -> String in
                guard let v = dict[k] else { throw LicenseError.malformedPayload }
                return jsonString(k) + ":" + (try canonical(v))
            }
            return "{" + parts.joined(separator: ",") + "}"
        default:
            throw LicenseError.malformedPayload
        }
    }

    /// JSON string escaping — matches JS JSON.stringify for the payload
    /// charset (quotes, backslash, control chars, \n \r \t).
    static func jsonString(_ s: String) -> String {
        var out = "\""
        for ch in s.unicodeScalars {
            switch ch {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if ch.value < 0x20 {
                    out += String(format: "\\u%04x", ch.value)
                } else {
                    out.unicodeScalars.append(ch)
                }
            }
        }
        out += "\""
        return out
    }

    /// SPKI DER from either a PEM block or raw base64 (both appear in the
    /// wild: fixtures PEM, `/v1/license-key` raw b64 — accept both).
    static func decodeSPKI(_ s: String) -> Data? {
        if s.contains("BEGIN PUBLIC KEY") {
            let b64 = s
                .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
                .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
                .replacingOccurrences(of: "\n", with: "")
                .replacingOccurrences(of: "\r", with: "")
                .replacingOccurrences(of: " ", with: "")
            return Data(base64Encoded: b64)
        }
        return Data(base64Encoded: s)
    }

    // MARK: - Signature verification

    /// Verify a server license response OFFLINE.
    /// - Parameters:
    ///   - response: decoded JSON body from POST /v1/validate
    ///   - appSlug: expected app (rejects cross-app replay)
    ///   - deviceHWID: local device id (nil = skip bind check)
    ///   - now: injectable clock (tests)
    public static func verify(
        _ response: LicenseResponse,
        appSlug: String,
        deviceHWID: String? = nil,
        now: Date = Date(),
        strict: Bool = false
    ) throws {
        // opt-in fail-closed protection gate (debugger / jailbreak / KAT)
        if strict { try Protection.assertSecure() }
        guard response.valid else { throw LicenseError.malformedPayload }
        guard response.payload.v >= 1 else {
            throw LicenseError.unsupportedVersion(response.payload.v)
        }
        guard response.payload.app == appSlug else {
            throw LicenseError.wrongApp(expected: appSlug, got: response.payload.app)
        }

        // domain-separated message (ffecdsa.domainMessage parity)
        let canon: String
        do {
            canon = try canonical(response.payload.asDictionary())
        } catch {
            throw LicenseError.malformedPayload
        }
        let domain = "\(domainPrefix)\(purpose)|\(canon)"

        // key: P-256 from SPKI — fixtures/servers may ship PEM or raw base64
        guard let pubData = decodeSPKI(response.pub),
              let publicKey = try? P256.Signing.PublicKey(derRepresentation: pubData) else {
            throw LicenseError.malformedPayload
        }
        guard let sigData = Data(base64Encoded: response.signature),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: sigData) else {
            throw LicenseError.badSignature
        }
        // CryptoKit hashes the provided data with SHA-256 internally —
        // the server signed sha256(domain), so we hand it the domain bytes.
        guard publicKey.isValidSignature(signature, for: Data(domain.utf8)) else {
            throw LicenseError.badSignature
        }

        let exp = Date(timeIntervalSince1970: response.payload.exp / 1000)
        if now > exp {
            throw LicenseError.expired(at: exp)
        }
        if let bound = response.payload.hwid.isEmpty ? nil : response.payload.hwid,
           let local = deviceHWID, bound != local {
            throw LicenseError.deviceMismatch(expected: bound, got: local)
        }
    }
}

private extension LicenseResponse.Payload {
    /// Codable → [String: Any] for canonicalization (keeps CodingKeys exact).
    func asDictionary() -> [String: Any] {
        [
            "key": key,
            "hwid": hwid,
            "app": app,
            "exp": exp,
            "iat": iat,
            "ttlHours": ttlHours,
            "v": v,
        ]
    }
}
