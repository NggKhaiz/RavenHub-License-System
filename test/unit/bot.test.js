/**
 * Telegram bot — core contracts: config fail-closed, command parsing,
 * guard stack (private → rate → allowlist), command handlers over a mock
 * API (validation before any network call), API client auth recovery,
 * and HTML-escape safety of every formatter.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadBotConfig } from '../../bot/src/config.js';
import { parseCommand, createDispatcher } from '../../bot/src/run.js';
import { COMMANDS, UsageError } from '../../bot/src/commands.js';
import { createApiClient, ApiError } from '../../bot/src/api.js';
import { esc, fmtKeys, fmtAudit, chunkMessage } from '../../bot/src/format.js';

const GOOD_ENV = {
  TELEGRAM_BOT_TOKEN: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',
  TELEGRAM_ADMIN_IDS: '111,222',
  FOXFORGE_URL: 'http://127.0.0.1:5000/',
  FOXFORGE_ADMIN_USER: 'admin',
  FOXFORGE_ADMIN_PASS: 'correct-horse-battery',
};

describe('bot config fail-closed', () => {
  test('valid env → normalized config', () => {
    const c = loadBotConfig(GOOD_ENV);
    assert.equal(c.baseUrl, 'http://127.0.0.1:5000', 'trailing slash stripped');
    assert.deepEqual([...c.adminIds].sort(), [111, 222]);
    assert.equal(c.ratePerMin, 30);
    assert.equal(c.totpSecret, null);
  });

  test('missing/invalid required vars throw, secrets never echoed', () => {
    for (const [del, needle] of [
      ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN'],
      ['TELEGRAM_ADMIN_IDS', 'TELEGRAM_ADMIN_IDS'],
      ['FOXFORGE_URL', 'FOXFORGE_URL'],
      ['FOXFORGE_ADMIN_USER', 'FOXFORGE_ADMIN_USER'],
      ['FOXFORGE_ADMIN_PASS', 'FOXFORGE_ADMIN_PASS'],
    ]) {
      const env = { ...GOOD_ENV };
      delete env[del];
      assert.throws(() => loadBotConfig(env), (e) => e.message.includes(needle), del);
    }
    // malformed token rejected without echoing it
    const env = { ...GOOD_ENV, TELEGRAM_BOT_TOKEN: 'not-a-token' };
    assert.throws(
      () => loadBotConfig(env),
      (e) => e.message.includes('TELEGRAM_BOT_TOKEN') && !e.message.includes('not-a-token'),
    );
    // non-numeric admin id rejected
    assert.throws(
      () => loadBotConfig({ ...GOOD_ENV, TELEGRAM_ADMIN_IDS: 'abc' }),
      /TELEGRAM_ADMIN_IDS/,
    );
    // non-http scheme rejected
    assert.throws(
      () => loadBotConfig({ ...GOOD_ENV, FOXFORGE_URL: 'ftp://x' }),
      /http\(s\)/,
    );
    // out-of-range override rejected
    assert.throws(() => loadBotConfig({ ...GOOD_ENV, BOT_RATE_PER_MIN: '999' }), /1\.\.120/);
  });

  test('embed override wins over env URL', () => {
    const c = loadBotConfig(GOOD_ENV, { baseUrl: 'http://127.0.0.1:9999' });
    assert.equal(c.baseUrl, 'http://127.0.0.1:9999');
  });
});

describe('command parsing', () => {
  test('plain commands and @bot suffix', () => {
    assert.deepEqual(parseCommand('/status'), { cmd: 'status', args: [] });
    assert.deepEqual(parseCommand('/gen@FoxForgeBot app monthly 2 hi there'), {
      cmd: 'gen',
      args: ['app', 'monthly', '2', 'hi', 'there'],
    });
    assert.deepEqual(parseCommand('  /keys  '), { cmd: 'keys', args: [] });
  });

  test('non-commands → null', () => {
    for (const t of ['hello', 'status', '', '/ tool', '/x'.padEnd(40, 'a')]) {
      assert.equal(parseCommand(t), null, JSON.stringify(t));
    }
  });
});

/** Collect replies from a dispatcher wired to a mock api. */
function makeDispatch({ api, adminIds = new Set([111]), ratePerMin = 30 } = {}) {
  const sent = [];
  const logs = { warn: [], log: [] };
  const d = createDispatcher({
    config: { adminIds, ratePerMin },
    api,
    send: async (chatId, text) => sent.push({ chatId, text }),
    logger: { warn: (m) => logs.warn.push(m), log: (m) => logs.log.push(m) },
  });
  return { d, sent, logs, run: (msg) => d.dispatch({ chatId: 7, chatType: 'private', userId: 111, ...msg }) };
}

describe('dispatcher guard stack', () => {
  test('group messages are ignored entirely', async () => {
    const { d, sent } = makeDispatch({ api: {} });
    await d.dispatch({ chatId: -100, chatType: 'group', userId: 111, text: '/status' });
    assert.equal(sent.length, 0);
  });

  test('non-command text is ignored', async () => {
    const { run, sent } = makeDispatch({});
    await run({ text: 'just chatting' });
    assert.equal(sent.length, 0);
  });

  test('unknown user → ⛔ Unauthorized, api never touched', async () => {
    let called = 0;
    const { d, sent } = makeDispatch({
      api: { get: async () => { called += 1; return {}; } },
    });
    await d.dispatch({ chatId: 7, chatType: 'private', userId: 999, text: '/status' });
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Unauthorized/);
    assert.equal(called, 0);
  });

  test('rate limit throttles even unauthorized probing', async () => {
    const { d, sent } = makeDispatch({ ratePerMin: 3, api: {} });
    for (let i = 0; i < 3; i++) {
      await d.dispatch({ chatId: 7, chatType: 'private', userId: 4242, text: '/status' });
    }
    assert.equal(sent.filter((s) => /Unauthorized/.test(s.text)).length, 3);
    await d.dispatch({ chatId: 7, chatType: 'private', userId: 4242, text: '/status' });
    assert.match(sent.at(-1).text, /slow down/);
  });

  test('unknown command → help hint', async () => {
    const { run, sent } = makeDispatch({});
    await run({ text: '/frobnicate' });
    assert.match(sent[0].text, /unknown command/);
  });
});

describe('command handlers (mock api)', () => {
  test('help lists every command', async () => {
    const { run, sent } = makeDispatch({ api: {} });
    await run({ text: '/help' });
    for (const name of ['status', 'keys', 'gen', 'revoke', 'audit', 'ceo']) {
      assert.ok(sent[0].text.includes(`/${name}`), `help mentions /${name}`);
    }
  });

  test('status builds card from stats + health', async () => {
    const api = {
      get: async (p) => (p === '/api/stats'
        ? { total: 10, active: 7, apps: 2, mode: 'central', validations24h: 99, builds: { done: 5, failed: 1, pending: 0, capacity: 4 }, federation: { nodes: 0 } }
        : { status: 'online', uptime: 3671 }),
    };
    const { run, sent } = makeDispatch({ api });
    await run({ text: '/status' });
    assert.match(sent[0].text, /licenses: <b>10<\/b> total/);
    assert.match(sent[0].text, /1h1m/);
    assert.match(sent[0].text, /99/);
  });

  test('gen validates BEFORE calling api (slug/count/note bounds)', async () => {
    for (const bad of [
      '/gen BAD_SLUG',
      '/gen a', // slug too short (min2 chars)
      '/gen app monthly 0',
      '/gen app monthly 201',
      `/gen app monthly 2 ${'x'.repeat(101)}`,
    ]) {
      let called = 0;
      const { run, sent } = makeDispatch({ api: { post: async () => { called += 1; return {}; } } });
      await run({ text: bad });
      assert.equal(called, 0, `api must not be called for: ${bad}`);
      assert.match(sent[0].text, /⚠️/, bad);
    }
  });

  test('gen happy path: expiry omitted → default monthly, count + note parsed', async () => {
    let body = null;
    const { run, sent } = makeDispatch({
      api: { post: async (p, b) => { body = { p, b }; return { created: [{ id: 3, key: 'FOX-ABC', expiry_type: 'monthly', max_devices: 1 }] }; } },
    });
    await run({ text: '/gen myapp 2 note words here' });
    assert.equal(body.p, '/api/keys/generate');
    assert.deepEqual(body.b, { slug: 'myapp', expiry: 'monthly', count: 2, note: 'note words here' });
    assert.match(sent[0].text, /FOX-ABC/);
  });

  test('gen: bare note after slug (no expiry/count) is accepted', async () => {
    let body = null;
    const { run } = makeDispatch({
      api: { post: async (p, b) => { body = b; return { created: [{ id: 4, key: 'FOX-DEF', expiry_type: 'monthly', max_devices: 1 }] }; } },
    });
    await run({ text: '/gen myapp customer-acme' });
    assert.deepEqual(body, { slug: 'myapp', expiry: 'monthly', count: 1, note: 'customer-acme' });
  });

  test('revoke/reset require explicit confirm before any api call', async () => {
    let called = 0;
    const api = { post: async () => { called += 1; return { ok: true }; } };
    const { run, sent } = makeDispatch({ api });
    await run({ text: '/revoke 15' });
    assert.equal(called, 0);
    assert.match(sent[0].text, /confirm/);
    await run({ text: '/reset 15' });
    assert.equal(called, 0);
    await run({ text: '/revoke 15 confirm' });
    assert.equal(called, 1);
    await run({ text: '/reset 15 confirm' });
    assert.equal(called, 2);
    // bad id never reaches api
    await run({ text: '/revoke abc confirm' });
    assert.equal(called, 2);
  });

  test('upstream error surfaces CODE only (no stack/internals)', async () => {
    const { run, sent } = makeDispatch({
      api: { get: async () => { const e = new ApiError('RATE_LIMITED', 429, 12); throw e; } },
    });
    await run({ text: '/audit' });
    assert.match(sent[0].text, /RATE_LIMITED/);
    assert.match(sent[0].text, /retry 12s/);
    assert.ok(!/ApiError|at .*\.js/.test(sent[0].text), 'no stack leak');
  });
});

describe('API client auth recovery (mock fetch)', () => {
  const base = 'http://x';
  const json = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (k) => headers[k.toLowerCase()] ?? null,
      // Node's Response.getSetCookie() returns an ARRAY — mirror that here
      getSetCookie: () => (headers['set-cookie'] ? [headers['set-cookie']] : []),
    },
    json: async () => body,
  });

  test('login stores token + refresh cookie; requests send Bearer', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, opts });
      if (url.endsWith('/api/auth/login')) return json(200, { token: 'T1' }, { 'set-cookie': 'ff_rt=rr1; Path=/' });
      return json(200, { ok: true });
    };
    const api = createApiClient({ baseUrl: base, username: 'u', password: 'password1', fetchImpl });
    await api.get('/api/stats');
    assert.equal(calls[0].url, `${base}/api/auth/login`);
    assert.equal(calls[1].opts.headers.Authorization, 'Bearer T1');
    assert.deepEqual(JSON.parse(calls[1].opts.body ?? '{}'), {});
  });

  test('401 → refresh with cookie → retry once succeeds', async () => {
    let refreshes = 0;
    const fetchImpl = async (url, opts) => {
      if (url.endsWith('/api/auth/login')) return json(200, { token: 'T1' }, { 'set-cookie': 'ff_rt=rr1; Path=/' });
      if (url.endsWith('/api/auth/refresh')) {
        refreshes += 1;
        assert.match(opts.headers.Cookie, /ff_rt=rr1/);
        return json(200, { token: 'T2' }, { 'set-cookie': 'ff_rt=rr2; Path=/' });
      }
      if (opts.headers.Authorization === 'Bearer T1') return json(401, { error: 'UNAUTHORIZED' });
      return json(200, { total: 1 });
    };
    const api = createApiClient({ baseUrl: base, username: 'u', password: 'password1', fetchImpl });
    const data = await api.get('/api/stats');
    assert.equal(refreshes, 1);
    assert.deepEqual(data, { total: 1 });
  });

  test('refresh dead → re-login → retry succeeds', async () => {
    let logins = 0;
    const fetchImpl = async (url, opts) => {
      if (url.endsWith('/api/auth/login')) {
        logins += 1;
        return json(200, { token: `T${logins}` }, { 'set-cookie': `ff_rt=r${logins}; Path=/` });
      }
      if (url.endsWith('/api/auth/refresh')) return json(401, { error: 'UNAUTHORIZED' });
      if (opts.headers.Authorization === 'Bearer T1') return json(401, { error: 'UNAUTHORIZED' });
      return json(200, { total: 2 });
    };
    const api = createApiClient({ baseUrl: base, username: 'u', password: 'password1', fetchImpl });
    const data = await api.get('/api/stats');
    assert.equal(logins, 2);
    assert.deepEqual(data, { total: 2 });
  });

  test('TOTP_REQUIRED becomes an actionable message (no secret)', async () => {
    const fetchImpl = async (url) => (url.endsWith('/api/auth/login')
      ? json(401, { error: 'TOTP_REQUIRED' })
      : json(500, {}));
    const api = createApiClient({ baseUrl: base, username: 'u', password: 'password1', totpSecret: 'JBSWY3DPEHPK3PXP', fetchImpl });
    await assert.rejects(api.login(), (e) => e instanceof ApiError && /TOTP_SECRET/.test(e.message));
  });

  test('upstream429 carries retryAfter', async () => {
    let first = true;
    const fetchImpl = async (url) => {
      if (url.endsWith('/api/auth/login')) return json(200, { token: 'T' });
      if (first) { first = false; return json(429, { error: 'RATE_LIMITED' }, { 'retry-after': '7' }); }
      return json(200, {});
    };
    const api = createApiClient({ baseUrl: base, username: 'u', password: 'password1', fetchImpl });
    await api.post('/api/keys/generate', { slug: 'x' }).then(
      () => assert.fail('should throw'),
      (e) => { assert.equal(e.code, 'RATE_LIMITED'); assert.equal(e.retryAfterSec, 7); },
    );
  });
});

describe('format safety', () => {
  test('esc neutralizes HTML injection in dynamic fields', () => {
    assert.equal(esc('<b>&"x"'), '&lt;b&gt;&amp;&quot;x&quot;');
    const keys = [{ id: 1, key: '<script>x</script>', status: 'active', expires_at: Date.now() + 86_400_000, max_devices: 1 }];
    const out = fmtKeys(keys);
    assert.ok(!out.includes('<script>'), 'key content escaped');
    assert.ok(out.includes('&lt;script&gt;'));
    const audit = fmtAudit([{ ts: Date.now(), actor: 'a<b', action: 'x', subject: '<img>' }]);
    assert.ok(!audit.includes('<img>'));
  });

  test('chunkMessage stays under the Telegram cap and reassembles', () => {
    const text = Array.from({ length: 500 }, (_, i) => `line ${i} ${'y'.repeat(30)}`).join('\n');
    const chunks = chunkMessage(text);
    assert.ok(chunks.length > 1);
    for (const c of chunks) assert.ok(c.length <= 4000);
    assert.equal(chunks.join('\n').replace(/\n+/g, '\n'), text.replace(/\n+/g, '\n'));
    assert.deepEqual(chunkMessage('short'), ['short']);
  });

  test('command registry is coherent (usage/help present, unique)', () => {
    assert.ok(COMMANDS.size >= 12);
    for (const [name, c] of COMMANDS) {
      assert.ok(c.usage.startsWith(`/${name}`), `${name} usage`);
      assert.ok(c.help.length > 3, `${name} help`);
      assert.equal(typeof c.run, 'function');
    }
    assert.ok(COMMANDS.get('revoke') && COMMANDS.get('reset'), 'destructive ops exist');
  });
});
