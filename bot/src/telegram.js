/**
 * Telegram transport — Bot API long-polling over plain fetch (zero deps,
 * no inbound URL needed → runs anywhere, including free-tier hosts).
 *
 * Hardening:
 *   - the bot token NEVER appears in logs: every error message is scrubbed
 *   -409 (another poller) is fatal with a clear message, not a retry loop
 *   - transient errors back off exponentially (500ms →30s) so a Telegram
 *     outage cannot hot-loop the process
 *   - sendMessage falls back to plain text if HTML parsing fails (400)
 */

export function createTelegramTransport({
  token,
  pollTimeoutSec = 30,
  fetchImpl = globalThis.fetch,
  apiBase = 'https://api.telegram.org',
  onMessage,
  logger = console,
}) {
  const scrub = (s) => String(s ?? '').split(token).join('***');
  let offset = 0;
  let stopped = false;
  let fatal = false;
  let abort = null;
  let loopPromise = null;

  async function api(method, payload = {}, { longPoll = false } = {}) {
    const url = `${apiBase}/bot${token}/${method}`;
    const isPost = payload && Object.keys(payload).length > 0;
    const timeoutMs = longPoll ? (pollTimeoutSec + 10) * 1000 : 15_000;
    const opts = {
      method: isPost ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: abort
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), abort.signal])
        : AbortSignal.timeout(timeoutMs),
    };
    let target = url;
    if (isPost) opts.body = JSON.stringify(payload);
    else if (payload && Object.keys(payload).length) target = `${url}?${new URLSearchParams(payload)}`;
    let res;
    try {
      res = await fetchImpl(target, opts);
    } catch (e) {
      const err = new Error(scrub(e?.message || e));
      err.cause = e?.cause ? scrub(e.cause.message || '') : undefined;
      throw err;
    }
    let data = null;
    try {
      data = await res.json();
    } catch { /* empty */ }
    if (!res.ok || data?.ok === false) {
      const err = new Error(scrub(data?.description || `HTTP_${res.status}`));
      err.code = data?.error_code || res.status;
      throw err;
    }
    return data.result;
  }

  async function sendMessage(chatId, text) {
    const payload = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    try {
      await api('sendMessage', payload);
    } catch (e) {
      if (e.code === 400 && /parse|entities/i.test(e.message)) {
        // formatter/chunk bug must not lose the message — retry as plain
        // text (no parse_mode → Telegram renders literally, never executes).
        // Sanitize with ONE provably-complete step: remove every '<' so no
        // tag can ever start (regex tag-stripping is bypassable and trips
        // CodeQL's incomplete-multi-char-sanitization query). Tag remnants
        // like "b>…</b>" may show — cosmetic, this path should be rare.
        const plain = String(text).split('<').join('');
        await api('sendMessage', { chat_id: chatId, text: plain });
        return;
      }
      throw e;
    }
  }

  async function pollOnce() {
    const updates = await api(
      'getUpdates',
      { offset, timeout: pollTimeoutSec, allowed_updates: ['message'] },
      { longPoll: true },
    );
    for (const u of updates) {
      offset = Math.max(offset, u.update_id + 1);
      const m = u.message;
      if (!m || typeof m.text !== 'string' || !m.chat) continue;
      try {
        await onMessage({
          chatId: m.chat.id,
          chatType: m.chat.type,
          userId: m.from?.id ?? 0,
          text: m.text,
        });
      } catch (e) {
        logger.warn?.(`[bot] update ${u.update_id} handler failed: ${scrub(e?.message || e)}`);
      }
    }
  }

  async function loop() {
    let backoffMs = 500;
    while (!stopped) {
      try {
        await pollOnce();
        backoffMs = 500;
      } catch (e) {
        if (stopped) break;
        if (e?.code === 409) {
          logger.error?.('[bot] FATAL:409 conflict — another poller is running with this token');
          stopped = true;
          fatal = true;
          break;
        }
        logger.warn?.(`[bot] poll error: ${scrub(e?.message || e)} — retry in ${backoffMs}ms`);
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
  }

  return {
    sendMessage,
    start() {
      abort = new AbortController();
      loopPromise = loop();
      return loopPromise;
    },
    async stop() {
      stopped = true;
      abort?.abort();
      await loopPromise?.catch(() => {});
    },
    get offset() { return offset; },
    set offset(v) { offset = v; },
    get fatal() { return fatal; },
  };
}
