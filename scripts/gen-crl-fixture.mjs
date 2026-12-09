#!/usr/bin/env node
/** Regenerate test/fixtures/crl-fixture.json (cross-language CRL anchor). */
import { generateSigningKeys, signCRL, entriesDigest } from '../packages/core/src/index.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { privateKeyPem, publicKeyPem } = generateSigningKeys();
const NOW = 1_796_000_000;
const entries = [
  { kh: 'c4d9f0a1b2e34567', reason: 'revoked', at: NOW - 600 },
  { kh: '1122334455667788', reason: 'compromised', at: NOW - 300 },
  { kh: 'ffeeddccbbaa9988', reason: 'expired', at: NOW - 60 },
];
const rev = signCRL(privateKeyPem, { seq: 42, iat: NOW, entries });
const fixture = {
  comment: 'Shared CRL fixture — signed by packages/core, verified by Node, Go (server-go/internal/ffkey), and Swift (RavenHubCore). Regenerate: node scripts/gen-crl-fixture.mjs',
  purpose: 'crl',
  pub: publicKeyPem,
  digest: entriesDigest(rev.entries),
  rev,
};
const out = path.join(root, 'test/fixtures/crl-fixture.json');
fs.writeFileSync(out, JSON.stringify(fixture, null, 2) + '\n');
console.log('wrote', out);
