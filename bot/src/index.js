/**
 * Standalone entry: `npm run bot` — runs the Telegram bot as its own
 * process against a running FoxForge server (FOXFORGE_URL).
 *
 * Fail-fast: config errors and login failures exit1 with an actionable
 * message (never a secret). SIGINT/SIGTERM stop the poller cleanly.
 * startBot() returns a handle immediately; `done` resolves when the
 * poller stops (fatal409 conflict or explicit stop()).
 */
import { pathToFileURL } from 'node:url';
import { loadBotConfig } from './config.js';
import { createApiClient } from './api.js';
import { createDispatcher } from './run.js';
import { createTelegramTransport } from './telegram.js';

export async function startBot(env = process.env, overrides = {}) {
  const config = loadBotConfig(env, overrides);

  const api = createApiClient({
    baseUrl: config.baseUrl,
    username: config.username,
    password: config.password,
    totpSecret: config.totpSecret,
    timeoutMs: config.apiTimeoutMs,
  });
  await api.login(); // fail-fast before we touch Telegram

  let dispatcher;
  const transport = createTelegramTransport({
    token: config.token,
    apiBase: config.apiBase,
    pollTimeoutSec: config.pollTimeoutSec,
    onMessage: (msg) => dispatcher.dispatch(msg),
  });
  dispatcher = createDispatcher({
    config,
    api,
    send: (chatId, text) => transport.sendMessage(chatId, text),
  });

  console.log(
    `[bot] online · api=${config.baseUrl} · admins=${config.adminIds.size} · rate=${config.ratePerMin}/min`,
  );
  const done = transport.start();

  const shutdown = async (sig) => {
    console.log(`[bot] ${sig} — stopping`);
    await transport.stop();
    dispatcher.stop();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  return { config, api, transport, dispatcher, done };
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entry) {
  startBot()
    .then(async (h) => {
      await h.done;
      process.exit(h.transport.fatal ? 1 : 0);
    })
    .catch((e) => {
      console.error(`[bot] FATAL: ${e?.message || e}`);
      process.exit(1);
    });
}
