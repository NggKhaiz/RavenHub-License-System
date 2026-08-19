/**
 * Demo app — will be compiled into standalone binary
 * This is the entry file referenced by --entry
 */

// IMPORTANT: Licensing guard MUST be first (before any business logic)
// Uncomment to enable hard enforcement:
// (async () => {
//   const { enforceLicense } = require('./client/shield.js');
//   const fs = require('fs');
//   const pub = JSON.parse(fs.readFileSync('./data/keys.json','utf8')).PUBLIC_KEY_PEM;
//   await enforceLicense({ apiUrl: 'http://localhost:3000/api/validate', publicKey: pub });
// })();

console.log('Hello from CYPHER protected app!');
console.log('Platform:', process.platform, process.arch);
console.log('Node:', process.version);
console.log('If you see this, the binary executed successfully — licensing passed or not yet enforced.');
// Simulate work
setInterval(()=> console.log('[APP] tick', new Date().toISOString()), 5000);
