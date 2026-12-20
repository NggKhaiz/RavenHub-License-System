/**
 * Bot end-to-end: REAL FoxForge server (bootstrap → app → keys) + REAL
 * HTTP API client + REAL Telegram transport against a local mock Bot API.
 * Proves the whole wiring: long-poll → guard stack → command → server →
 * HTML reply, plus the unauthorized path and destructive-confirm flow.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const PASSWORD = 'FoxForge!2026#bot';
const ADMIN_ID = 111;
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal Telegram Bot API mock: queued updates + captured sends.
 *  `sent` is append-only history; `nextSend()` consumes it with a cursor so
 *  a reply can never be delivered twice (waiter race vs backlog). */
function mockTelegram() {
  const queue = [];
  const sent = [];
  let cursor = 0;
  let waiters = [];
  let served = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const method = req.url.split('/').pop().split('?')[0];
      res.setHeader('content-type', 'application/json');
      if (method === 'getUpdates') {
        if (queue.length) {
          const update = queue.shift();
          res.end(JSON.stringify({ ok: true, result: [update] }));
        } else {
          await sleep(40); // simulate long-poll without hot-looping
          res.end(JSON.stringify({ ok: true, result: [] }));
        }
        return;
      }
      if (method === 'sendMessage') {
        const payload = JSON.parse(body || '{}');
        sent.push(payload);
        const w = waiters.shift();
        if (w) { cursor += 1; w(payload); }
        res.end(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error_code: 404, description: 'no method' }));
    });
  });
  return {
    server,
    sent,
    push(fromId, text, chatType = 'private') {
      queue.push({
        update_id: 1000 + served++,
        message: { message_id: served, from: { id: fromId }, chat: { id: fromId, type: chatType }, text },
      });
    },
    nextSend(timeoutMs = 8000) {
      if (cursor < sent.length) return Promise.resolve(sent[cursor++]);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timeout waiting for sendMessage')), timeoutMs);
        waiters.push((p) => { clearTimeout(t); resolve(p); });
      });
    },
    async close() {
      await new Promise((r) => server.close(r));
    },
  };
}

describe('bot e2e (real server + mock Telegram)', () => {
  let tmp, server, base, tg, bot;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-bote2e-'));
    process.env.DATA_DIR = path.join(tmp, 'data');
    process.env.DB_PATH = path.join(tmp, 'x.db');
    process.env.RATE_LIMIT_IP = '500';
    process.env.RATE_LIMIT_AUTH = '100';
    process.env.RATE_LIMIT_GLOBAL = '2000';
    const { loadConfig } = await import('../../server/src/config.js');
    const { createApp } = await import('../../server/src/app.js');
    const ctx = await createApp(loadConfig({ withIdentity: true }));
    await new Promise((res) => { server = ctx.app.listen(0, '127.0.0.1', res); });
    base = `http://127.0.0.1:${server.address().port}`;

    const boot = await (await fetch(`${base}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'botadmin', password: PASSWORD }),
    })).json();
    assert.ok(boot.token, 'admin bootstrapped');

    // an app for /gen + /keys
    const appRes = await fetch(`${base}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${boot.token}` },
      body: JSON.stringify({ name: 'E2E App' }),
    });
    assert.equal(appRes.status, 200, 'app created');

    tg = mockTelegram();
    await new Promise((res) => tg.server.listen(0, '127.0.0.1', res));
    const tgBase = `http://127.0.0.1:${tg.server.address().port}`;

    const { startBot } = await import('../../bot/src/index.js');
    bot = await startBot({
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_ADMIN_IDS: String(ADMIN_ID),
      TELEGRAM_API_BASE: tgBase,
      FOXFORGE_URL: base,
      FOXFORGE_ADMIN_USER: 'botadmin',
      FOXFORGE_ADMIN_PASS: PASSWORD,
      BOT_POLL_TIMEOUT: '5',
    });
    assert.ok(bot, 'bot started');
  });

  after(async () => {
    await bot?.transport.stop();
    bot?.dispatcher.stop();
    await tg?.close();
    server?.close();
    for (const k of ['DATA_DIR', 'DB_PATH', 'RATE_LIMIT_IP', 'RATE_LIMIT_AUTH', 'RATE_LIMIT_GLOBAL']) {
      delete process.env[k];
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('/status end-to-end through the real server', async () => {
    tg.push(ADMIN_ID, '/status');
    const reply = await tg.nextSend();
    assert.equal(reply.chat_id, ADMIN_ID);
    assert.equal(reply.parse_mode, 'HTML');
    assert.match(reply.text, /FoxForge status/);
    assert.match(reply.text, /licenses: <b>0<\/b> total/);
    assert.match(reply.text, /server: <code>online<\/code>/);
  });

  test('/gen issues real keys, /keys lists them', async () => {
    tg.push(ADMIN_ID, '/gen e2e-app 2 first-batch');
    const genReply = await tg.nextSend();
    assert.match(genReply.text, /Created 2 key/);
    assert.match(genReply.text, /FOX-/);

    tg.push(ADMIN_ID, '/keys e2e-app');
    const keysReply = await tg.nextSend();
    assert.match(keysReply.text, /Keys · e2e-app/); // header carries the slug
    assert.match(keysReply.text, /#\d+ · FOX-/);
    assert.match(keysReply.text, /29d left/, 'expiry shown');
  });

  test('revoke requires confirm end-to-end', async () => {
    tg.push(ADMIN_ID, '/revoke 1');
    const warn = await tg.nextSend();
    assert.match(warn.text, /confirm/);

    tg.push(ADMIN_ID, '/revoke 1 confirm');
    const done = await tg.nextSend();
    assert.match(done.text, /revoked/);

    tg.push(ADMIN_ID, '/keys e2e-app');
    const keys = await tg.nextSend();
    assert.match(keys.text, /revoked/);
  });

  test('unauthorized user gets zero data', async () => {
    tg.push(999, '/status');
    const reply = await tg.nextSend();
    assert.equal(reply.chat_id, 999);
    assert.match(reply.text, /Unauthorized/);
    assert.ok(!/FoxForge|license/.test(reply.text), 'no data leak');
  });

  test('group messages are ignored entirely', async () => {
    const before = tg.sent.length;
    tg.push(ADMIN_ID, '/status', 'group');
    await sleep(300);
    // nothing new was captured (nextSend would time out — assert by count)
    assert.equal(tg.sent.length, before, 'no reply sent to groups');
  });

  test('unknown command → help hint; /verify runs chain check', async () => {
    tg.push(ADMIN_ID, '/frobnicate');
    const hint = await tg.nextSend();
    assert.match(hint.text, /unknown command/);

    tg.push(ADMIN_ID, '/verify');
    const v = await tg.nextSend();
    assert.match(v.text, /audit chain OK/);
  });
});
