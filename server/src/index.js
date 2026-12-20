/**
 * FoxForge server entry — fail-closed boot, structured startup log.
 *   bun server/src/index.js   |   node server/src/index.js
 */
import { loadConfig } from './config.js';
import { createApp } from './app.js';

const RUNTIME = globalThis.Bun ? `Bun ${Bun.version}` : `Node ${process.version}`;

async function main() {
  const config = loadConfig({ withIdentity: true });
  if (!config.identity?.privateKeyPem) {
    throw new Error('[foxforge] server identity missing — refusing to boot (fail-closed)');
  }

  const { app } = await createApp(config);

  const server = app.listen(config.port, config.host, () => {
    console.log(`[foxforge] v1.0.0 · ${config.mode} · ${RUNTIME}`);
    console.log(`[foxforge] listening on http://${config.host}:${config.port}`);
    console.log(`[foxforge] landing → /  ·  docs → /docs/  ·  panel → /panel/  ·  health → /api/health`);
    console.log(`[foxforge] db → ${config.dbPath}`);
  });

  // hard timeouts — slowloris / stuck sockets must not pin free-tier RAM
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 500;

  // optional embedded Telegram bot (opt-in via TELEGRAM_BOT_TOKEN) — the
  // bot is a loopback admin client; any failure is logged, never fatal
  if (process.env.TELEGRAM_BOT_TOKEN) {
    import('../../bot/src/embed.js')
      .then((m) => m.startEmbeddedBot({ host: config.host, port: config.port }))
      .catch((e) => console.error(`[foxforge] telegram bot unavailable: ${e?.message || e}`));
  }

  const shutdown = (sig) => {
    console.log(`[foxforge] ${sig} — shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error('[foxforge] FATAL:', e?.message || e);
  process.exit(1);
});
