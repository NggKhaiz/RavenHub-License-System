/**
 * Dispatcher core — transport-agnostic message handling so tests can drive
 * it with plain objects. Guard stack (security-first, deny by default):
 *
 *   1. private chat ONLY        — commands in groups/channels are ignored
 *                                 (key material must never land in a group)
 *   2. per-user rate limit      — counts everyone who speaks, before the
 *                                 allowlist reply, so probing gets throttled
 *   3. numeric allowlist        — TELEGRAM_ADMIN_IDS; everyone else gets a
 *                                 bare⛔ and zero data
 *   4. command dispatch         — unknown/usage errors → short usage hint;
 *                                 upstream errors → error CODE only (no
 *                                 stack, no internals, no secrets)
 *
 * Replies go through chunking (Telegram4096 hard cap).
 */
import { COMMANDS, UsageError } from './commands.js';
import { chunkMessage } from './format.js';
import { createRateLimiter } from '../../server/src/services/ratelimit.js';

const CMD_RE = /^\/([a-z0-9_]{1,32})(?:@\w{1,32})?(?:\s+([\s\S]*))?$/;

/** Parse '/cmd@Bot arg1 arg2 …' → {cmd, args} or null (not a command). */
export function parseCommand(text) {
  const m = CMD_RE.exec(String(text ?? '').trim());
  if (!m) return null;
  const rest = (m[2] || '').trim();
  return { cmd: m[1], args: rest ? rest.split(/\s+/) : [] };
}

/**
 * @param {{config: object, api: object, send: (chatId:number, text:string)=>Promise<void>, logger?: object}} deps
 *   send() accepts HTML (parse_mode set by the transport).
 */
export function createDispatcher({ config, api, send, logger = console }) {
  const limiter = createRateLimiter({ limitPerMin: config.ratePerMin });

  async function reply(chatId, text) {
    for (const chunk of chunkMessage(text)) {
      await send(chatId, chunk);
    }
  }

  /** @param {{chatId:number, chatType:string, userId:number, text:string}} msg */
  async function dispatch(msg) {
    const { chatId, chatType, userId, text } = msg;
    if (chatType !== 'private') return;

    const parsed = parseCommand(text);
    if (!parsed) return;

    const key = `tg:${userId}`;
    const chk = limiter.check(key);
    if (!chk.ok) {
      await reply(chatId, `⏳ slow down — retry in ${chk.retryAfterSec}s`);
      return;
    }

    if (!config.adminIds.has(userId)) {
      logger.warn?.(`[bot] denied user=${userId} cmd=${parsed.cmd}`);
      await reply(chatId, '⛔ Unauthorized');
      return;
    }

    const entry = COMMANDS.get(parsed.cmd);
    if (!entry) {
      await reply(chatId, `❓ unknown command — try <code>/help</code>`);
      return;
    }

    const t0 = Date.now();
    try {
      const out = await entry.run({ api, args: parsed.args, userId });
      await reply(chatId, out);
      logger.log?.(`[bot] user=${userId} cmd=${parsed.cmd} ok ${Date.now() - t0}ms`);
    } catch (e) {
      if (e instanceof UsageError) {
        await reply(chatId, `⚠️ ${e.usage}`);
        logger.log?.(`[bot] user=${userId} cmd=${parsed.cmd} usage`);
        return;
      }
      const code = e?.code || 'ERROR';
      await reply(chatId, `⚠️ <code>${String(code).replace(/[<>&"]/g, '')}</code>${e?.retryAfterSec ? ` — retry ${e.retryAfterSec}s` : ''}`);
      logger.warn?.(`[bot] user=${userId} cmd=${parsed.cmd} err=${code}`);
    }
  }

  return { dispatch, parse: parseCommand, stop: () => limiter.stop() };
}
