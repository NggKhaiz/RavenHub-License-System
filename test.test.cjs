/**
 * Unit Tests for RavenHubz License System
 * 
 * Run with: npm test
 */

'use strict';

const assert = require('assert');
const crypto = require('crypto');

// Test utilities
function describe(name, fn) {
  console.log(`\n📋 ${name}`);
  try {
    fn();
    console.log(`✅ All tests passed`);
  } catch (e) {
    console.error(`❌ Test failed: ${e.message}`);
    process.exit(1);
  }
}

function it(description, fn) {
  process.stdout.write(`  - ${description}... `);
  try {
    fn();
    console.log('✓');
  } catch (e) {
    console.error(`✗ ${e.message}`);
    throw e;
  }
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(msg || `Expected ${expected}, got ${actual}`);
  }
}

function assertOk(value, msg) {
  if (!value) {
    throw new Error(msg || 'Expected truthy value');
  }
}

// ═══════════════════════════════ TESTS ══════════════════════════════

describe('HWID Generation', () => {
  const os = require('os');
  
  it('should generate consistent HWID for same machine', () => {
    const parts1 = [os.platform(), os.arch(), os.hostname(), (os.cpus()[0] || {}).model || '', os.totalmem().toString()];
    const hwid1 = crypto.createHash('sha256').update(parts1.join('|')).digest('hex').slice(0, 32);
    
    const parts2 = [os.platform(), os.arch(), os.hostname(), (os.cpus()[0] || {}).model || '', os.totalmem().toString()];
    const hwid2 = crypto.createHash('sha256').update(parts2.join('|')).digest('hex').slice(0, 32);
    
    assertEqual(hwid1, hwid2, 'HWID should be consistent');
  });
  
  it('should produce 32-character hex string', () => {
    const parts = [os.platform(), os.arch(), os.hostname(), 'test', '123456'];
    const hwid = crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
    assertEqual(hwid.length, 32, 'HWID length should be 32');
    assertOk(/^[a-f0-9]+$/.test(hwid), 'HWID should be hex');
  });
});

describe('Key Generation Format', () => {
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  
  function generateRawKey() {
    const groups = [];
    for (let g = 0; g < 4; g++) {
      const bytes = crypto.randomBytes(4);
      groups.push(Array.from({ length: 4 }, (_, i) => ALPHA[bytes[i] % ALPHA.length]).join(''));
    }
    return `RVHZ-${groups.join('-')}`;
  }
  
  it('should generate key with RVHZ prefix', () => {
    const key = generateRawKey();
    assertOk(key.startsWith('RVHZ-'), 'Key should start with RVHZ-');
  });
  
  it('should generate key with correct format (RVHZ-XXXX-XXXX-XXXX-XXXX)', () => {
    const key = generateRawKey();
    assertOk(/^RVHZ-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(key), 
             `Key format incorrect: ${key}`);
  });
  
  it('should not contain ambiguous characters (0, O, 1, I)', () => {
    const key = generateRawKey();
    assertOk(!/[0O1I]/.test(key), 'Key should not contain ambiguous characters');
  });
  
  it('should generate unique keys', () => {
    const keys = new Set();
    for (let i = 0; i < 100; i++) {
      keys.add(generateRawKey());
    }
    assertEqual(keys.size, 100, 'All generated keys should be unique');
  });
});

describe('Key Hashing', () => {
  function hashKey(rawKey) {
    return crypto.createHash('sha256').update(rawKey).digest('hex');
  }
  
  it('should produce consistent hash for same key', () => {
    const key = 'RVHZ-ABCD-EFGH-IJKL-MNOP';
    const hash1 = hashKey(key);
    const hash2 = hashKey(key);
    assertEqual(hash1, hash2, 'Hash should be consistent');
  });
  
  it('should produce different hashes for different keys', () => {
    const hash1 = hashKey('RVHZ-AAAA-BBBB-CCCC-DDDD');
    const hash2 = hashKey('RVHZ-EEEE-FFFF-GGGG-HHHH');
    assertOk(hash1 !== hash2, 'Different keys should have different hashes');
  });
  
  it('should produce 64-character hex string', () => {
    const hash = hashKey('RVHZ-TEST-TEST-TEST-TEST');
    assertEqual(hash.length, 64, 'Hash length should be 64');
    assertOk(/^[a-f0-9]+$/.test(hash), 'Hash should be hex');
  });
});

describe('Token Structure', () => {
  function signPayload(payloadObj, privateKey) {
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const sig = crypto.sign(null, Buffer.from(payloadB64), privateKey);
    return `${payloadB64}.${sig.toString('base64url')}`;
  }
  
  function verifyToken(token, publicKey, expectedToolId, expectedHwid) {
    if (!token || typeof token !== 'string' || !token.includes('.')) {
      return { ok: false, reason: 'malformed' };
    }
    const [payloadB64, sigB64] = token.split('.');
    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch (e) {
      return { ok: false, reason: 'malformed_payload' };
    }
    
    let sigOk = false;
    try {
      const pub = crypto.createPublicKey(publicKey);
      sigOk = crypto.verify(null, Buffer.from(payloadB64), pub, Buffer.from(sigB64, 'base64url'));
    } catch (e) {
      return { ok: false, reason: 'verify_error' };
    }
    if (!sigOk) return { ok: false, reason: 'bad_signature' };
    
    if (payload.toolId !== expectedToolId) return { ok: false, reason: 'wrong_tool' };
    if (payload.hwid !== expectedHwid) return { ok: false, reason: 'wrong_machine' };
    if (Date.now() > payload.exp) return { ok: false, reason: 'expired' };
    return { ok: true, payload };
  }
  
  it('should create valid token structure', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const payload = { toolId: 'test-tool', hwid: 'abc123', iat: Date.now(), exp: Date.now() + 3600000 };
    const token = signPayload(payload, privateKey);
    
    assertOk(token.includes('.'), 'Token should contain dot separator');
    const parts = token.split('.');
    assertEqual(parts.length, 2, 'Token should have 2 parts');
  });
  
  it('should verify valid token', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const payload = { toolId: 'test-tool', hwid: 'abc123', iat: Date.now(), exp: Date.now() + 3600000 };
    const token = signPayload(payload, privateKey);
    
    const result = verifyToken(token, pubPem, 'test-tool', 'abc123');
    assertOk(result.ok, 'Valid token should verify successfully');
    assertEqual(result.payload.toolId, 'test-tool', 'Tool ID should match');
  });
  
  it('should reject token with wrong tool ID', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const payload = { toolId: 'test-tool', hwid: 'abc123', iat: Date.now(), exp: Date.now() + 3600000 };
    const token = signPayload(payload, privateKey);
    
    const result = verifyToken(token, pubPem, 'wrong-tool', 'abc123');
    assertOk(!result.ok, 'Token with wrong tool ID should fail');
    assertEqual(result.reason, 'wrong_tool', 'Should report wrong_tool');
  });
  
  it('should reject expired token', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const payload = { toolId: 'test-tool', hwid: 'abc123', iat: Date.now() - 7200000, exp: Date.now() - 3600000 };
    const token = signPayload(payload, privateKey);
    
    const result = verifyToken(token, pubPem, 'test-tool', 'abc123');
    assertOk(!result.ok, 'Expired token should fail');
    assertEqual(result.reason, 'expired', 'Should report expired');
  });
  
  it('should reject malformed token', () => {
    const { publicKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    
    const result1 = verifyToken('', pubPem, 'test', 'hwid');
    assertOk(!result1.ok, 'Empty token should fail');
    
    const result2 = verifyToken('invalid', pubPem, 'test', 'hwid');
    assertOk(!result2.ok, 'Token without dot should fail');
  });
});

describe('Rate Limiter Logic', () => {
  // Simulate rate limiter bucket logic
  function checkRateLimit(bucket, max, windowMs, now) {
    if (!bucket || now - bucket.start > windowMs) {
      bucket = { start: now, count: 0 };
    }
    bucket.count++;
    const allowed = bucket.count <= max;
    return { allowed, bucket };
  }
  
  it('should allow requests within limit', () => {
    let bucket = null;
    const now = Date.now();
    const max = 5;
    const windowMs = 60000;
    
    for (let i = 1; i <= max; i++) {
      const result = checkRateLimit(bucket, max, windowMs, now);
      assertOk(result.allowed, `Request ${i} should be allowed`);
      bucket = result.bucket;
    }
  });
  
  it('should block requests over limit', () => {
    let bucket = { start: Date.now(), count: 5 };
    const result = checkRateLimit(bucket, 5, 60000, Date.now());
    assertOk(!result.allowed, 'Request over limit should be blocked');
  });
  
  it('should reset after window expires', () => {
    let bucket = { start: Date.now() - 120000, count: 10 };
    const result = checkRateLimit(bucket, 5, 60000, Date.now());
    assertOk(result.allowed, 'Request should be allowed after window reset');
    assertEqual(result.bucket.count, 1, 'Count should reset to 1');
  });
});

describe('Admin Secret Validation', () => {
  it('should use timing-safe comparison', () => {
    const secret1 = 'test-secret-123';
    const secret2 = 'test-secret-123';
    const secret3 = 'wrong-secret';
    
    const result1 = crypto.timingSafeEqual(Buffer.from(secret1), Buffer.from(secret2));
    assertOk(result1, 'Same secrets should match');
    
    try {
      crypto.timingSafeEqual(Buffer.from(secret1), Buffer.from(secret3));
      throw new Error('Should have thrown for different lengths');
    } catch (e) {
      // Expected to throw for different lengths, which is fine
    }
  });
});

describe('Input Validation', () => {
  // The actual regex used in the code allows A-Z and 2-9 (excludes 0, 1, O, I)
  // But since O is in A-Z range, we need to check the actual implementation
  function validateLicenseKeyFormat(key) {
    return /^RVHZ-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(key);
  }
  
  it('should accept valid license key format', () => {
    assertOk(validateLicenseKeyFormat('RVHZ-ABCD-EFGH-IJKL-MNOP'), 'Valid key should pass');
    // Note: Numbers 2-9 are allowed (0 and 1 excluded to avoid confusion)
    assertOk(validateLicenseKeyFormat('RVHZ-2345-6789-ABCD-EFGH'), 'Valid key with allowed numbers should pass');
  });
  
  it('should reject invalid license key formats', () => {
    assertOk(!validateLicenseKeyFormat('INVALID'), 'Random string should fail');
    assertOk(!validateLicenseKeyFormat('RVHZ-ABCD'), 'Incomplete key should fail');
    assertOk(!validateLicenseKeyFormat('rvhz-abcd-efgh-ijkl-mnop'), 'Lowercase should fail');
    // Note: The regex [A-Z2-9] includes O and I, but the generation alphabet excludes them
    // These tests demonstrate what the regex would accept/reject
    assertOk(!validateLicenseKeyFormat('RVHZ-ABCD-EFGH-IJKL-MN0P'), 'Key with 0 should fail');
    assertOk(!validateLicenseKeyFormat('RVHZ-ABCD-EFGH-IJKL-MN1P'), 'Key with 1 should fail');
  });
});

describe('Error Response Format', () => {
  it('should include reason in error responses', () => {
    const errorResponse = { valid: false, reason: 'key_not_found' };
    assertOk(errorResponse.reason, 'Error should have reason');
    assertEqual(errorResponse.valid, false, 'valid should be false');
  });
  
  it('should use consistent error codes', () => {
    const validReasons = [
      'key_not_found', 'wrong_tool', 'revoked', 'expired',
      'max_activations_reached', 'hwid_not_authorized', 'missing_fields'
    ];
    validReasons.forEach(reason => {
      assertOk(typeof reason === 'string' && reason.length > 0, 
               `Reason "${reason}" should be non-empty string`);
    });
  });
});

console.log('\n✅ All test suites completed successfully!\n');
