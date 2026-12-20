import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Runtime protection for the verifier — debugger detection, jailbreak
/// probes (iOS only; macOS CI never false-positives), and known-answer
/// self-tests that catch a patched binary before any license is trusted.
///
/// Design: `assertSecure()` is **opt-in** (`verify(..., strict: true)`) so
/// existing integrations and the default API stay source-compatible, while
/// apps that want hard protection get a fail-closed gate.
public enum Protection {
    public enum Failure: Error, Equatable, Sendable {
        case debuggerAttached
        case jailbroken
        case selfTestFailed
    }

    // MARK: - Debugger detection (sysctl P_TRACED)

    /// True when the current process is traced by a debugger (lldb/gdb).
    /// Best-effort: a failed sysctl probe reports `false` (never false-
    /// positive a legit run); the self-test below is the fail-closed part.
    public static func isDebuggerAttached() -> Bool {
        var info = kinfo_proc()
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        var size = MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, UInt32(mib.count), &info, &size, nil, 0) == 0 else {
            return false
        }
        let traced = Int32(P_TRACED)
        return (info.kp_proc.p_flag & traced) != 0
    }

    // MARK: - Jailbreak probes (iOS only)

    /// Best-effort jailbreak detection: known tool paths + a sandbox-write
    /// probe. `#if os(iOS)` keeps macOS (dev machines, CI) from ever
    /// matching host paths like `/bin/bash` — those exist on macOS and
    /// would brick every desktop test run.
    public static func isJailbroken() -> Bool {
        #if os(iOS)
        let suspicious = [
            "/Applications/Cydia.app",
            "/Applications/Sileo.app",
            "/Applications/Zebra.app",
            "/Library/MobileSubstrate/MobileSubstrate.dylib",
            "/bin/bash",
            "/usr/sbin/sshd",
            "/etc/apt",
            "/private/var/lib/apt/",
            "/usr/bin/ssh",
        ]
        let fm = FileManager.default
        for path in suspicious where fm.fileExists(atPath: path) {
            return true
        }
        // sandbox-write probe: rootfs is read-only on stock iOS
        let probe = "/private/.rh_probe_" + UUID().uuidString
        do {
            try "1".write(toFile: probe, atomically: true, encoding: .utf8)
            try? fm.removeItem(atPath: probe)
            return true
        } catch {
            return false
        }
        #else
        return false
        #endif
    }

    // MARK: - Known-answer self-test (patched-binary detector)

    /// Byte-exact vectors computed against the JS reference
    /// (packages/core canonical.js). If anyone patches `canonical`,
    /// `jsonString` or the SPKI decoder in the binary, these diverge and
    /// verification fails closed before trusting any license.
    public static func selfTest() -> Bool {
        // sorted keys, no whitespace
        guard let c1 = try? RavenHub.canonical(["b": 1, "a": 2]),
              c1 == "{\"a\":2,\"b\":1}" else { return false }
        // int-like doubles print exactly like JS JSON.stringify
        guard let c2 = try? RavenHub.canonical(["n": 5.0, "f": 2.5]),
              c2 == "{\"f\":2.5,\"n\":5}" else { return false }
        // escaping parity (quote / backslash / newline / tab / ctrl)
        guard let c3 = try? RavenHub.canonical(["s": "q\"\\\n\t"]),
              c3 == "{\"s\":\"q\\\"\\\\\\n\\t\"}" else { return false }
        // arrays keep insertion order (only dicts sort)
        guard let c4 = try? RavenHub.canonical(["z", "a"]),
              c4 == "[\"z\",\"a\"]" else { return false }
        // purpose/domain fragments decode to the exact public values
        guard RavenHub.purpose == "license-res" else { return false }
        return true
    }

    /// Fail-closed entry: throws on the first violated protection check.
    public static func assertSecure() throws {
        if isDebuggerAttached() { throw Failure.debuggerAttached }
        if isJailbroken() { throw Failure.jailbroken }
        if !selfTest() { throw Failure.selfTestFailed }
    }
}

/// XOR string obfuscation — structural literals never sit plaintext in the
/// binary; they decode once at first use (`static let` is lazy in Swift).
public enum Obf {
    /// Decode UTF-8 bytes masked with `key ^ index` (both directions:
    /// encoding is the same transform — see scripts/generate in tests).
    public static func d(_ bytes: [UInt8], key: UInt8) -> String {
        var out = [UInt8]()
        out.reserveCapacity(bytes.count)
        for (i, b) in bytes.enumerated() {
            out.append(b ^ key ^ UInt8(truncatingIfNeeded: i))
        }
        return String(decoding: out, as: UTF8.self)
    }
}
