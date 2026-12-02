// FOXFORGE example — license check (Rust, stdlib only — no crates).
//
//	rustc -O -o license-check license-check.rs
//	./license-check --server=http://127.0.0.1:5000 --slug=my-app --key=FOX-...
//
// Exit0 = licensed ·1 = not licensed ·2 = usage/server error.
// Speaks HTTP/1.1 by hand over TcpStream so the example compiles with a
// bare rustc (no cargo, no network at build time).

use std::env;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::exit;

fn usage() {
    println!("usage: license-check --server=<url> --slug=<app> --key=<FOX-...> [--hwid=<64hex>]");
    println!("  validates a FOXFORGE license key against a running server");
}

fn arg<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter()
        .find_map(|a| a.strip_prefix(&format!("--{}=", name)))
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help") {
        usage();
        return;
    }
    let server = arg(&args, "server");
    let slug = arg(&args, "slug");
    let key = arg(&args, "key");
    let hwid = arg(&args, "hwid").unwrap_or("abababababababababababababababababababababababababababababababab");
    let (Some(server), Some(slug), Some(key)) = (server, slug, key) else {
        eprintln!("missing --server/--slug/--key (see --help)");
        exit(2);
    };
    if hwid.len() != 64 || !hwid.chars().all(|c| c.is_ascii_hexdigit()) {
        eprintln!("hwid must be64 hex chars");
        exit(2);
    }

    // parse scheme://host[:port][/…]
    let rest = server
        .strip_prefix("http://")
        .or_else(|| server.strip_prefix("https://"))
        .unwrap_or_else(|| {
            eprintln!("only http:// URLs are supported by this minimal example");
            exit(2);
        });
    let secure = server.starts_with("https://");
    let (hostport, _path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    if secure {
        eprintln!("use http:// for this stdlib example (TLS needs a crate) or the Node/Go clients");
        exit(2);
    }
    let (host, port) = match hostport.rfind(':') {
        Some(i) => (&hostport[..i], &hostport[i + 1..]),
        None => (hostport, "80"),
    };

    let body = format!(
        "{{\"slug\":\"{}\",\"key\":\"{}\",\"hwid\":\"{}\"}}",
        escape(slug),
        escape(key),
        hwid
    );
    let req = format!(
        "POST /api/v1/validate HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        hostport,
        body.len(),
        body
    );

    let addr = format!("{}:{}", host, port);
    let mut stream = match TcpStream::connect(&addr) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("cannot reach server: {}", e);
            exit(2);
        }
    };
    if let Err(e) = stream.write_all(req.as_bytes()) {
        eprintln!("write failed: {}", e);
        exit(2);
    }
    let mut raw = String::new();
    if let Err(e) = stream.read_to_string(&mut raw) {
        eprintln!("read failed: {}", e);
        exit(2);
    }

    let (head, resp) = raw.split_once("\r\n\r\n").unwrap_or(("", ""));
    let status: u16 = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    if status == 400 {
        // fail-closed precheck: bad/expired/revoked key → not licensed
        let reason = resp
            .split("\"error\":\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .unwrap_or("invalid key");
        println!("NOT LICENSED — {}", reason);
        exit(1);
    }
    if status != 200 {
        eprintln!("server error: HTTP {}", status);
        exit(2);
    }
    if resp.contains("\"valid\":true") {
        println!("VALID");
        exit(0);
    }
    println!("NOT LICENSED");
    exit(1);
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}
