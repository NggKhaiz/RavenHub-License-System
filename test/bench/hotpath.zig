// RavenHub / FoxForge — Zig std.crypto micro-benchmark.
// Compares native Zig crypto against the Node/Bun (OpenSSL/BoringSSL) numbers.
//
// Run:  python3 -m ziglang run test/bench/hotpath.zig -O ReleaseFast

const std = @import("std");
const builtin = @import("builtin");
const Ecdsa = std.crypto.sign.ecdsa.EcdsaP256Sha256;
const Aes256Gcm = std.crypto.aead.aes_gcm.Aes256Gcm;
const Hkdf = std.crypto.kdf.hkdf.HkdfSha256;

const N: usize = 2000;

var kp: Ecdsa.KeyPair = undefined;
var kp2: Ecdsa.KeyPair = undefined;
var msg: [64]u8 = undefined;
var key32: [32]u8 = undefined;
var nonce12: [12]u8 = undefined;
var pt: [512]u8 = undefined;
var ikm: [32]u8 = undefined;
const ad: []const u8 = "FF1|nonce000000000000000000000000000|c2s";

fn nowNs() i128 {
    var ts: std.c.timespec = undefined;
    _ = std.c.clock_gettime(.MONOTONIC, &ts);
    return @as(i128, ts.sec) * 1_000_000_000 + ts.nsec;
}

fn bench(comptime name: []const u8, comptime f: anytype) void {
    for (0..100) |_| f(); // warmup
    const t0 = nowNs();
    for (0..N) |_| f();
    const t1 = nowNs();
    const us: f64 = @as(f64, @floatFromInt(t1 - t0)) / @as(f64, N) / 1000.0;
    const ops: f64 = 1_000_000.0 / us;
    std.debug.print("  {s:<46} {d:>9.1} us/op   {d:>9.0} ops/s\n", .{ name, us, ops });
}

pub fn main() !void {
    const seed1: [Ecdsa.KeyPair.seed_length]u8 = @splat(0xA5);
    const seed2: [Ecdsa.KeyPair.seed_length]u8 = @splat(0x5C);
    kp = try Ecdsa.KeyPair.generateDeterministic(seed1);
    kp2 = try Ecdsa.KeyPair.generateDeterministic(seed2);
    @memset(&msg, 0x5A);
    @memset(&key32, 0x11);
    @memset(&nonce12, 0x22);
    @memset(&pt, 0x33);
    @memset(&ikm, 0x44);

    std.debug.print("\n> runtime: Zig {d}.{d}.{d} ({s})  |  N={d}\n", .{
        builtin.zig_version.major,
        builtin.zig_version.minor,
        builtin.zig_version.patch,
        @tagName(builtin.mode),
        N,
    });

    bench("ECDSA P-256 sign + verify", struct {
        fn f() void {
            const sig = kp.sign(&msg, null) catch return;
            sig.verify(&msg, kp.public_key) catch {};
        }
    }.f);

    bench("HKDF-SHA256 extract+expand -> 32B", struct {
        fn f() void {
            const prk = Hkdf.extract(&nonce12, &ikm);
            var out: [32]u8 = undefined;
            Hkdf.expand(&out, ad, prk);
            std.mem.doNotOptimizeAway(&out);
        }
    }.f);

    bench("AES-256-GCM seal+open 512B (with AAD)", struct {
        fn f() void {
            var c: [512]u8 = undefined;
            var tag: [16]u8 = undefined;
            Aes256Gcm.encrypt(&c, &tag, &pt, ad, nonce12, key32);
            var m: [512]u8 = undefined;
            Aes256Gcm.decrypt(&m, &c, tag, ad, nonce12, key32) catch return;
            std.mem.doNotOptimizeAway(&m);
        }
    }.f);

    bench("ECDH P-256 scalar x point (shared secret)", struct {
        fn f() void {
            const shared = kp2.public_key.p.mul(kp.secret_key.bytes, .big) catch return;
            std.mem.doNotOptimizeAway(&shared);
        }
    }.f);

    std.debug.print("\n", .{});
}
