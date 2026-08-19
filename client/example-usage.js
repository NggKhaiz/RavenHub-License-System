/**
 * EXAMPLE — How to protect your Node.js app with CYPHER Shield
 * 
 * 1. Install shield in your project: cp client/shield.js ./shield.js
 * 2. Add at the VERY TOP of your entry file (e.g., app.js / index.js):
 */

const { enforceLicense } = require('./shield.js');
const fs = require('fs');
const path = require('path');

// Load public key (hardcoded — never fetch at runtime to prevent MitM replacement)
let PUBLIC_KEY_PEM = '';
try {
  // Option A: embed directly (RECOMMENDED for compiled binary)
  PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...YOUR_PUBLIC_KEY_FROM_DASHBOARD...
-----END PUBLIC KEY-----`;
  // If empty, try reading from adjacent file (for development)
  if (PUBLIC_KEY_PEM.includes('YOUR_PUBLIC_KEY')) {
    const keysPath = path.join(__dirname, '..', 'data', 'keys.json');
    if (fs.existsSync(keysPath)) {
      const j = JSON.parse(fs.readFileSync(keysPath,'utf8'));
      PUBLIC_KEY_PEM = j.PUBLIC_KEY_PEM;
    }
  }
} catch {}

;(async () => {
  // Enforce BEFORE any app logic — exits process if invalid
  await enforceLicense({
    apiUrl: process.env.LICENSE_API_URL || 'http://localhost:3000/api/validate',
    publicKey: PUBLIC_KEY_PEM,
    // optional: customize paths
    // tokenPath: './.cypher-token.json',
    // salt: process.env.HWID_SALT // must match server HWID_SALT if you use custom salt
  });

  // ── YOUR APP LOGIC BELOW ──
  console.log('✓ App authorized — running protected code…');

  // Example app
  const http = require('http');
  const server = http.createServer((req,res)=>{
    res.end('Hello from protected CYPHER binary! Licensed HWID verified.');
  });
  server.listen(8080, ()=> console.log('App listening on :8080'));
})();

/**
 * BUILD STEPS:
 * 
 *   # 1. Set env (or let server auto-generate)
 *   export LICENSE_API_URL="https://your-app.onrender.com/api/validate"
 * 
 *   # 2. Compile to standalone binary
 *   node compiler.js --entry=./client/example-usage.js --targets=all --out=./release
 * 
 *   # 3. Test binary (first run prompts for CYPHER-XXXX key)
 *   ./release/example-usage-linux
 *   CYPHER_LICENSE_KEY=CYPHER-ABCD-1234-... ./release/example-usage-linux
 * 
 * NOTES:
 *  - The binary is zero-dependency (no node/npm needed on target machine)
 *  - HWID is hashed with HMAC-SHA256 + server salt — no personal data leaves device
 *  - Offline cache: after first online validation, token cached encrypted for 48h
 *  - Anti-debugging: loader checks --inspect flags; obfuscator adds self-defending
 */
