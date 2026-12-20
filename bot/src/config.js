/**
 * Telegram bot configuration — env → validated config, fail-closed.
 * Every error message is actionable and NEVER contains a secret value
 * (token/password/secret only ever referenced by name).
 *
 * Vars (see docs/BOT.md):
 *   TELEGRAM_BOT_TOKEN        required  bot token from @BotFather
 *   TELEGRAM_ADMIN_IDS        required  comma-separated numeric Telegram user IDs
 *   FOXFORGE_URL              required for standalone (embed overrides to loopback)
 *   FOXFORGE_ADMIN_USER/PASS  required  panel admin credentials
 *   FOXFORGE_ADMIN_TOTP_SECRET optional RFC4648 base32 (automation2FA)
 *   BOT_RATE_PER_MIN          optional (default30,1..120)
 *   BOT_POLL_TIMEOUT          optional long-poll seconds (default30,5..50)
 *   BOT_API_TIMEOUT_MS        optional upstream timeout (default10000,2000..30000)
 */

const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const TOTP_SECRET_RE = /^[a-z2-7]+=*$/;
const USER_RE = /^[\w.-]{1,64}$/;

function need(env, key) {
  const v = (env[key] ?? '').trim();
  if (!v) throw new Error(`[bot] ${key} is required`);
  return v;
}

function intIn(env, key, def, min, max) {
  const raw = (env[key] ?? '').trim();
  if (!raw) return def;
  if (!/^\d+$/.test(raw)) throw new Error(`[bot] ${key} must be an integer`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`[bot] ${key} must be ${min}..${max}`);
  return n;
}

/**
 * @param {Record<string,string|undefined>} env
 * @param {{baseUrl?: string}} [overrides] embed-mode loopback default
 */
export function loadBotConfig(env = process.env, overrides = {}) {
  const token = need(env, 'TELEGRAM_BOT_TOKEN');
  if (!TOKEN_RE.test(token)) {
    throw new Error('[bot] TELEGRAM_BOT_TOKEN has an invalid format');
  }

  const rawIds = need(env, 'TELEGRAM_ADMIN_IDS');
  const adminIds = new Set();
  for (const part of rawIds.split(',')) {
    const id = part.trim();
    if (!id) continue;
    if (!/^\d{1,20}$/.test(id)) {
      throw new Error('[bot] TELEGRAM_ADMIN_IDS must be comma-separated numeric IDs');
    }
    adminIds.add(Number(id));
  }
  if (adminIds.size === 0) throw new Error('[bot] TELEGRAM_ADMIN_IDS must contain ≥1 ID');

  let baseUrl = (overrides.baseUrl ?? env.FOXFORGE_URL ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('[bot] FOXFORGE_URL is required');
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('[bot] FOXFORGE_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('[bot] FOXFORGE_URL must be http(s)');
  }
  baseUrl = url.origin + url.pathname.replace(/\/+$/, '');

  const username = need(env, 'FOXFORGE_ADMIN_USER');
  if (!USER_RE.test(username)) throw new Error('[bot] FOXFORGE_ADMIN_USER has an invalid format');
  const password = need(env, 'FOXFORGE_ADMIN_PASS');
  if (password.length < 8) throw new Error('[bot] FOXFORGE_ADMIN_PASS must be ≥8 chars');

  const totpSecretRaw = (env.FOXFORGE_ADMIN_TOTP_SECRET ?? '').trim();
  let totpSecret = null;
  if (totpSecretRaw) {
    const norm = totpSecretRaw.toLowerCase().replace(/\s+/g, '');
    if (!TOTP_SECRET_RE.test(norm)) {
      throw new Error('[bot] FOXFORGE_ADMIN_TOTP_SECRET must be base32 (A-Z2-7)');
    }
    totpSecret = norm;
  }

  // Telegram API endpoint — overridable for tests / self-hosted gateways
  let apiBase = (env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').trim().replace(/\/+$/, '');
  try {
    const u = new URL(apiBase);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
    apiBase = u.origin;
  } catch {
    throw new Error('[bot] TELEGRAM_API_BASE must be http(s)');
  }

  return {
    token,
    adminIds,
    baseUrl,
    username,
    password,
    totpSecret,
    apiBase,
    ratePerMin: intIn(env, 'BOT_RATE_PER_MIN', 30, 1, 120),
    pollTimeoutSec: intIn(env, 'BOT_POLL_TIMEOUT', 30, 5, 50),
    apiTimeoutMs: intIn(env, 'BOT_API_TIMEOUT_MS', 10_000, 2_000, 30_000),
  };
}
