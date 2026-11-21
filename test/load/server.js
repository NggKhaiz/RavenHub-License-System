/**
 * Load-test server process — real isolated event loop for honest client-observed
 * latencies. Spawned by test/load/index.js.
 * IPC: {ready:port} · {cmd:'rss'} · {cmd:'cfg'} · {cmd:'shutdown'}.
 */
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';

const tmp = process.env.LOAD_TMP;
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.DB_PATH = path.join(tmp, 'load.db');
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_GLOBAL = '1000000';
process.env.RATE_LIMIT_IP = '1000000';
process.env.RATE_LIMIT_AUTH = '1000';
process.env.RATE_LIMIT_VALIDATE = '1000000';
process.env.RATE_LIMIT_FED = '1000000';

const { loadConfig } = await import('../../server/src/config.js');
const runtimeConfig = loadConfig({ withIdentity: true });
const { createApp } = await import('../../server/src/app.js');
const ctx = await createApp(runtimeConfig);
const srv = ctx.app.listen(0, '127.0.0.1');
await once(srv, 'listening');
process.send({ ready: srv.address().port });

process.on('message', (msg) => {
  if (msg?.cmd === 'cfg') {
    process.send({ idleMs: runtimeConfig.buildWorkerIdleMs });
  } else if (msg?.cmd === 'rss') {
    const measure = () => {
      const m = process.memoryUsage();
      process.send({ rss: m.rss, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers });
    };
    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
      globalThis.gc();
      // second pass after a tick so V8 uncommits freed pages
      setTimeout(() => { globalThis.gc(); measure(); }, 100);
    } else measure();
  } else if (msg?.cmd === 'shutdown') {
    srv.close();
    try { ctx.db?.close?.(); } catch { /* */ }
    setTimeout(() => process.exit(0), 50);
  }
});
