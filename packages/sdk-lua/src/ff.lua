--[[
  FOXFORGE SDK for Lua / LuaU  ·  FF1
  3-layer validation (fail-closed):
    1. offline precheck  — key format + HMAC-SHA256(app salt)
    2. sealed cache      — HMAC over payload (AAD binds slug), clock-rollback wipe
    3. handshake         — via transport/http adapter (native crypto in host env)
  On success sets global _FF_LIC = 1 (VM license gate in protected artifacts).

  Pure Lua 5.1+ compatible (LuaJIT / Lua 5.x / Luau). No native deps required
  for layers 1–2; layer 3 needs an adapter because ECDSA P-256 is native.

  Usage:
    local FF = require("ff")  -- or loadfile/dofile
    local ok, res = FF.validate({
      slug = "myapp",
      checkSalt = "<64 hex>",
      hwidSalt  = "<64 hex>",
      apiBase   = "https://...",       -- optional
      transport = function(ctx) ... end -- optional handshake adapter
      io = { read = fn, write = fn },   -- optional fs adapter (default io.*)
    }, { key = os.getenv("FOXFORGE_LICENSE_KEY") })
]]

local FF = { VERSION = "0.1.0", PROTOCOL = 1 }

-- ══════════ bit helpers (arithmetic, no bit library needed) ══════════
local function band(a, b)
  local r, m = 0, 1
  for _ = 1, 32 do
    local aa, bb = a % 2, b % 2
    if aa == 1 and bb == 1 then r = r + m end
    a = (a - aa) / 2
    b = (b - bb) / 2
    m = m * 2
  end
  return r
end
local function bxor(a, b)
  local r, m = 0, 1
  for _ = 1, 32 do
    local aa, bb = a % 2, b % 2
    if aa ~= bb then r = r + m end
    a = (a - aa) / 2
    b = (b - bb) / 2
    m = m * 2
  end
  return r
end
local function bnot(a)
  return 4294967295 - a
end
local function rshift(a, n)
  return (a - a % 2 ^ n) / 2 ^ n
end
local function lshift(a, n)
  if n == 0 then return a end
  -- exact for doubles: (a mod 2^(32-n)) * 2^n < 2^32 (avoids imul/precision)
  return (a % 2 ^ (32 - n)) * 2 ^ n
end
local function rotr(a, n)
  if n == 0 then return a end
  return rshift(a, n) + lshift(a, 32 - n)
end

-- ══════════ SHA-256 (FIPS 180-4) ══════════
local K = {
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
}
local HEXD = "0123456789abcdef"
local function hx(bytes)
  local t = {}
  for i = 1, #bytes do
    local b = bytes:byte(i)
    t[i] = string.sub(HEXD, math.floor(b / 16) + 1, math.floor(b / 16) + 1)
      .. string.sub(HEXD, b % 16 + 1, b % 16 + 1)
  end
  return table.concat(t)
end

local function sha256raw(msg)
  local h0,h1,h2,h3,h4,h5,h6,h7 =
    0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19
  local len = #msg
  local pad = msg .. string.char(0x80)
  while #pad % 64 ~= 56 do pad = pad .. string.char(0) end
  local bitlen = len * 8
  local hi = math.floor(bitlen / 4294967296)
  local lo = bitlen % 4294967296
  for i = 3, 0, -1 do pad = pad .. string.char(math.floor(hi / 2 ^ (i * 8)) % 256) end
  for i = 3, 0, -1 do pad = pad .. string.char(math.floor(lo / 2 ^ (i * 8)) % 256) end
  for chunk = 1, #pad, 64 do
    local w = {}
    for i = 0, 15 do
      local j = chunk + i * 4
      -- float literals force float math (fengari int*int wraps at 32 bit)
      w[i] = pad:byte(j) * 16777216.0 + pad:byte(j + 1) * 65536.0 + pad:byte(j + 2) * 256.0 + pad:byte(j + 3)
    end
    for i = 16, 63 do
      local s0 = bxor(bxor(rotr(w[i - 15], 7), rotr(w[i - 15], 18)), rshift(w[i - 15], 3))
      local s1 = bxor(bxor(rotr(w[i - 2], 17), rotr(w[i - 2], 19)), rshift(w[i - 2], 10))
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) % 4294967296
    end
    local a,b,c,d,e,f,g,h = h0,h1,h2,h3,h4,h5,h6,h7
    for i = 0, 63 do
      local S1 = bxor(bxor(rotr(e, 6), rotr(e, 11)), rotr(e, 25))
      local ch = bxor(band(e, f), band(bnot(e), g))
      local t1 = (h + S1 + ch + K[i + 1] + w[i]) % 4294967296
      local S0 = bxor(bxor(rotr(a, 2), rotr(a, 13)), rotr(a, 22))
      local mj = bxor(bxor(band(a, b), band(a, c)), band(b, c))
      local t2 = (S0 + mj) % 4294967296
      h,g,f,e,d,c,b,a = g,f,e,(d + t1) % 4294967296,c,b,a,(t1 + t2) % 4294967296
    end
    h0 = (h0 + a) % 4294967296; h1 = (h1 + b) % 4294967296
    h2 = (h2 + c) % 4294967296; h3 = (h3 + d) % 4294967296
    h4 = (h4 + e) % 4294967296; h5 = (h5 + f) % 4294967296
    h6 = (h6 + g) % 4294967296; h7 = (h7 + h) % 4294967296
  end
  local function be32(x)
    return string.char(math.floor(x / 16777216) % 256, math.floor(x / 65536) % 256,
                       math.floor(x / 256) % 256, x % 256)
  end
  return be32(h0) .. be32(h1) .. be32(h2) .. be32(h3) .. be32(h4) .. be32(h5) .. be32(h6) .. be32(h7)
end

local function sha256(msg)
  return hx(sha256raw(msg))
end

local function hmac_sha256(key, msg)
  if #key > 64 then key = sha256raw(key) end
  local ipad, opad = {}, {}
  for i = 1, 64 do
    local k = key:byte(i) or 0
    ipad[i] = string.char(bxor(k, 0x36))
    opad[i] = string.char(bxor(k, 0x5c))
  end
  local inner = sha256raw(table.concat(ipad) .. msg)
  return hx(sha256raw(table.concat(opad) .. inner))
end

-- ══════════ hex helpers ══════════
local HEX = "0123456789ABCDEF"
local function tohex(s)
  local t = {}
  for i = 1, #s do
    local b = s:byte(i)
    t[i] = string.sub(HEX, math.floor(b / 16) + 1, math.floor(b / 16) + 1)
      .. string.sub(HEX, b % 16 + 1, b % 16 + 1)
  end
  return table.concat(t)
end
local function fromhex(h)
  h = h:gsub("%s", ""):upper()
  if #h % 2 ~= 0 then return nil end
  local t = {}
  for i = 1, #h, 2 do
    -- find nibble VALUE inside the hex alphabet (NOT position in h)
    local hi = HEX:find(h:sub(i, i), 1, true)
    local lo = HEX:find(h:sub(i + 1, i + 1), 1, true)
    if not hi or not lo then return nil end
    t[#t + 1] = string.char((hi - 1) * 16 + (lo - 1))
  end
  return table.concat(t)
end
local function timing_equal(a, b)
  if #a ~= #b then return false end
  local d = 0
  for i = 1, #a do
    if bxor(a:byte(i), b:byte(i)) ~= 0 then d = d + 1 end
  end
  return d == 0
end

-- ══════════ layer 1: key precheck ══════════
local function hexclass(n)
  local t = {}
  for i = 1, n do t[i] = "[0-9A-F]" end
  return table.concat(t)
end
local KEY_RE_V1 = "^([A-Z][A-Z0-9_%-]*)%-(" .. hexclass(16) .. ")%-(" .. hexclass(8) .. ")$"
local KEY_RE_V2 = "^([A-Z][A-Z0-9_%-]*)%-(" .. hexclass(16) .. ")%-(" .. hexclass(16) .. ")$"
local function precheck_key(key, salt_hex)
  if type(key) ~= "string" then return false, "INVALID_FORMAT" end
  local k = key:match("^%s*(.-)%s*$"):upper()
  local prefix, body, chk = k:match(KEY_RE_V1)
  local ver = 1
  if not prefix then
    prefix, body, chk = k:match(KEY_RE_V2)
    ver = 2
  end
  if not prefix or not body or not chk then return false, "INVALID_FORMAT" end
  -- HMAC key = raw bytes decoded from the hex salt (server stores salt as
  -- BLOB raw bytes; bundle-config hex-encodes them; clients decode back).
  local salt = fromhex(salt_hex or "")
  if not salt or #salt < 8 then return false, "CONFIG_INVALID" end
  local domain = ver == 2 and "FF1|keycheck2|" or "FF1|keycheck|"
  local mac = hmac_sha256(salt, domain .. prefix .. "|" .. body)
  local expect = mac:sub(1, #chk):upper()
  if not timing_equal(expect, chk) then return false, "HMAC_CHECK_FAILED" end
  return true, { prefix = prefix, body = body, version = ver }
end

-- ══════════ default io adapter ══════════
local function default_io()
  if type(io) ~= "table" or type(io.open) ~= "function" then return nil end
  return {
    read = function(path)
      local f = io.open(path, "rb")
      if not f then return nil end
      local data = f:read("*a")
      f:close()
      return data
    end,
    write = function(path, data)
      local f = io.open(path, "wb")
      if not f then return false end
      f:write(data)
      f:close()
      return true
    end,
  }
end

-- ══════════ layer 2: sealed cache ══════════
-- format: FFC1|<payloadHex>|<tagHex>
-- k = HMAC-SHA256(hwidSalt, hwid)  · tag = HMAC(k, "FF1|cache|"..slug.."|"..payloadHex)
local function cache_path(cfg)
  return cfg.cachePath or ".foxforge-cache"
end
local function cache_key(cfg, hwid)
  local salt = fromhex(cfg.hwidSalt or "") or ""
  return hmac_sha256(salt, hwid)
end
-- FFC2: Encrypt-then-MAC. Payload XOR-keystream encrypted (privacy) and a
-- separate HMAC tag over ciphertext+context (integrity). Tag verifies FIRST.
-- Per-write IV: keystream key = HMAC(khex, "FF1|cacheks|" .. ivHex) with
-- ivHex = HMAC(kmac, "FF1|cacheiv|" .. payload)[1..12] (SIV-style: unique per
-- distinct plaintext) — WITHOUT this, the keystream is deterministic and two
-- ciphertexts under one cache key XOR-leak plaintext XOR (two-time pad).
local function ks_byte(kb, i)
  local b = kb:byte((i - 1) % #kb + 1)
  local x = (b + i * 197 + (i % 13) * 31) % 256
  x = (x * 31 + 7) % 256
  return x
end
local function xor_crypt(kb, data)
  local out = {}
  for i = 1, #data do
    out[i] = string.char(bxor(data:byte(i), ks_byte(kb, i)))
  end
  return table.concat(out)
end
local function cache_tag(cfg, khex, encHex)
  local kmac = fromhex(hmac_sha256(khex, "mac"))
  return tohex(hmac_sha256(kmac, "FF1|cache2|" .. cfg.slug .. "|" .. encHex))
end
local function save_cache(cfg, ioa, payload, hwid)
  if not ioa then return false end
  local pl = "v=1&key=" .. payload.key .. "&exp=" .. tostring(payload.exp or 0)
    .. "&iat=" .. tostring(payload.iat or 0) .. "&hwid=" .. hwid
    .. "&createdAt=" .. tostring(payload.createdAt or 0) .. "&nonce=" .. (payload.nonce or "")
  local khex = cache_key(cfg, hwid)
  local kmac = fromhex(hmac_sha256(khex, "mac"))
  local ivHex = hmac_sha256(kmac, "FF1|cacheiv|" .. pl):sub(1, 24) -- 12 bytes
  local ksHex = hmac_sha256(khex, "FF1|cacheks|" .. ivHex)
  local encHex = ivHex .. tohex(xor_crypt(fromhex(ksHex), pl))
  local tag = cache_tag(cfg, khex, encHex)
  return ioa.write(cache_path(cfg), "FFC2|" .. encHex .. "|" .. tag)
end

-- tamper-failure lockout (deterrent:3 tag-fails within60s → LOCKED)
local function lock_path(cfg) return cache_path(cfg) .. ".lock" end
local function read_lock(cfg, ioa)
  local raw = ioa and ioa.read(lock_path(cfg))
  if not raw or raw == "" then return 0, 0 end
  local fails, last = raw:match("^(%d+)%|(%d+)$")
  return tonumber(fails) or 0, tonumber(last) or 0
end
local function record_fail(cfg, ioa, now)
  if not ioa then return end
  local fails = read_lock(cfg, ioa)
  ioa.write(lock_path(cfg), tostring(fails + 1) .. "|" .. tostring(now or 0))
end
local function clear_fails(cfg, ioa)
  if ioa then ioa.write(lock_path(cfg), "") end
end
local function lock_active(cfg, ioa, now)
  local fails, last = read_lock(cfg, ioa)
  if fails < 3 then return false end
  if now and last > 0 and (now - last) >= 60000 then
    clear_fails(cfg, ioa)  -- cooldown expired
    return false
  end
  return true
end

local function load_cache(cfg, ioa, hwid, now)
  if not ioa then return nil end
  local raw = ioa.read(cache_path(cfg))
  if not raw then return nil end
  local encHex, tag = raw:match("^FFC2|([0-9A-Fa-f]+)|([0-9A-Fa-f]+)$")
  if not encHex or not tag then
    ioa.write(cache_path(cfg), "")  -- legacy/corrupt → wipe
    return nil
  end
  local khex = cache_key(cfg, hwid)
  local expect = cache_tag(cfg, khex, encHex)
  if not timing_equal(expect:upper(), tag:upper()) then
    record_fail(cfg, ioa, now)      -- cryptographic tamper → count
    ioa.write(cache_path(cfg), "")  -- wipe (fail-closed)
    return nil
  end
  -- encHex = ivHex(24) || ciphertext — keystream key binds the IV
  local ivHex, bodyHex = encHex:sub(1, 24), encHex:sub(25)
  if #ivHex < 24 or #bodyHex < 2 or #bodyHex % 2 ~= 0 then
    ioa.write(cache_path(cfg), "")  -- malformed → wipe
    return nil
  end
  local ksHex = hmac_sha256(khex, "FF1|cacheks|" .. ivHex)
  local pl = xor_crypt(fromhex(ksHex), fromhex(bodyHex))
  if not pl then return nil end
  local f = {}
  for pair in pl:gmatch("[^&]+") do
    local kk, vv = pair:match("^([^=]+)=(.*)$")
    if kk then f[kk] = vv end
  end
  local createdAt = tonumber(f.createdAt) or 0
  if now and now < createdAt then
    ioa.write(cache_path(cfg), "")  -- clock rollback → wipe
    return nil
  end
  if f.hwid ~= hwid then
    ioa.write(cache_path(cfg), "")
    return nil
  end
  return {
    key = f.key, exp = tonumber(f.exp) or 0, iat = tonumber(f.iat) or 0,
    nonce = f.nonce, hwid = f.hwid, createdAt = createdAt, v = 1,
  }
end
local function wipe_cache(cfg, ioa)
  if ioa then ioa.write(cache_path(cfg), "") end
end

-- ══════════ HWID ══════════
-- default: persisted random id (stable per install); override with cfg.hwid
local random_seeded = false
local function seed_random()
  if random_seeded then return end
  random_seeded = true
  if math.randomseed then
    local salt = os.time()
    if os.clock then salt = salt + math.floor(os.clock() * 1000000) end
    math.randomseed(salt % 2147483647)
  end
end

local function get_hwid(cfg, ioa)
  if type(cfg.hwid) == "string" and #cfg.hwid > 0 then return cfg.hwid end
  if type(cfg.hwid) == "function" then return tostring(cfg.hwid()) end
  local path = cfg.hwidPath or ".foxforge-hwid"
  if ioa then
    local existing = ioa.read(path)
    if existing and #existing >= 16 then return existing end
    seed_random()
    local rnd = {}
    for i = 1, 32 do rnd[i] = string.char(math.random(0, 255)) end
    local id = tohex(table.concat(rnd))
    ioa.write(path, id)
    return id
  end
  return "NOHWID" .. tostring(os.time())
end

-- ══════════ main: validate (3 layers, fail-closed) ══════════
function FF.validate(cfg, opts)
  opts = opts or {}
  if type(cfg) ~= "table" or not cfg.slug or not cfg.checkSalt then
    return false, "CONFIG_INVALID"
  end
  local ioa = cfg.io or default_io()
  local now = opts.now or (os.time() * 1000)

  -- lockout: repeated cache-tamper → refuse all attempts during cooldown
  if lock_active(cfg, ioa, now) then return false, "LOCKED" end

  -- layer 1: precheck
  local key = opts.key or (os.getenv and os.getenv("FOXFORGE_LICENSE_KEY")) or cfg.key
  if not key or key == "" then return false, "NO_KEY" end
  local ok1, info = precheck_key(key, cfg.checkSalt)
  if not ok1 then return false, info end

  local hwid = get_hwid(cfg, ioa)

  -- layer 2: sealed cache
  local cached = load_cache(cfg, ioa, hwid, now)
  if cached and cached.key == key and (cached.exp == 0 or cached.exp > now) then
    clear_fails(cfg, ioa)
    _G._FF_LIC = 1
    return true, cached, "cache"
  end

  -- layer 3: handshake via adapters (ECDSA is native — host provides)
  if type(cfg.transport) == "function" then
    local pok, payload = pcall(cfg.transport, {
      v = FF.PROTOCOL, slug = cfg.slug, key = key, hwid = hwid, now = now,
    })
    if pok and type(payload) == "table" and payload.key == key then
      payload.createdAt = now
      if payload.exp == nil then payload.exp = 0 end
      save_cache(cfg, ioa, payload, hwid)
      clear_fails(cfg, ioa)
      _G._FF_LIC = 1
      return true, payload, "online"
    end
    wipe_cache(cfg, ioa)
    if pok then return false, (payload and payload.reason) or "HANDSHAKE_FAILED"
    else return false, "HANDSHAKE_ERROR" end
  end

  -- no transport → cache miss with valid precheck: offline-limited mode
  -- (only if explicitly allowed — fail-closed by default)
  if cfg.allowOffline then
    local payload = { key = key, exp = 0, iat = now, createdAt = now, hwid = hwid, v = 1 }
    save_cache(cfg, ioa, payload, hwid)
    -- note: offline grant does NOT clear tamper-fail counter (weak local proof)
    _G._FF_LIC = 1
    return true, payload, "offline"
  end
  return false, "TRANSPORT_REQUIRED"
end

function FF.hwid(cfg)
  local ioa = (cfg and cfg.io) or default_io()
  return get_hwid(cfg or {}, ioa)
end

-- expose internals for tests
FF._internal = {
  sha256 = sha256, hmac_sha256 = hmac_sha256,
  precheck_key = precheck_key, tohex = tohex, fromhex = fromhex,
}

return FF
