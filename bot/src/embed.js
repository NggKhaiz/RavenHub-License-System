/**
 * Embedded entry — the server starts the bot in-process when
 * TELEGRAM_BOT_TOKEN is present (single-service deploys: Render,
 * `docker compose up`, bare `npm start`). The bot talks to the server
 * over loopback HTTP exactly like any other admin client.
 *
 * Failure isolation: a broken bot config/token must NEVER take the
 * server down — every error is caught and logged here.
 */
import { startBot } from './index.js';

/** Loopback base URL for whatever interface the server bound to. */
export function loopbackUrl(host, port) {
  const h = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${h.includes(':') ? `[${h}]` : h}:${port}`;
}

export async function startEmbeddedBot({ host, port, env = process.env }) {
  if (!env.TELEGRAM_BOT_TOKEN) return null;
  try {
    const bot = await startBot(env, { baseUrl: loopbackUrl(host, port) });
    console.log('[foxforge] telegram bot started (embedded)');
    bot.done.then(() => {
      if (bot.transport.fatal) {
        console.error('[foxforge] telegram bot stopped: update conflict (server unaffected)');
      }
    }).catch((e) => {
      console.error(`[foxforge] telegram bot stopped (server unaffected): ${e?.message || e}`);
    });
    return bot;
  } catch (e) {
    console.error(`[foxforge] telegram bot failed to start (server unaffected): ${e?.message || e}`);
    return null;
  }
}
