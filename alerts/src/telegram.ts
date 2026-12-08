/** Minimal Telegram Bot API client: long-polled updates and plain-text messages. The token never reaches logs or errors. */

type TelegramUpdate = { update_id: number; message?: { chat: { id: number }; from?: { id: number }; text?: string } };

/** Telegram's hints on a failed call: how long to wait after a 429, and a group's new id after it became a supergroup. */
type ResponseParameters = { retry_after?: number; migrate_to_chat_id?: number };

export class TelegramError extends Error {
  constructor(
    method: string,
    readonly status: number,
    readonly description: string,
    readonly parameters: ResponseParameters = {},
  ) {
    super(`Telegram ${method} failed (${status}): ${description}`);
  }

  /** Messages to this chat can never succeed: the bot was blocked or removed (403), or the chat no longer exists as this id (400
  "chat not found", a deactivated user). A group that became a supergroup is moved instead (`migratedTo`). */
  get chatGone(): boolean {
    return this.status === 403 || (this.status === 400 && this.migratedTo === null && /chat not found|upgraded to a supergroup|user is deactivated|bot was kicked/i.test(this.description));
  }

  /** The supergroup id a group chat moved to, or null. */
  get migratedTo(): number | null {
    return this.parameters.migrate_to_chat_id ?? null;
  }
}

const LONG_POLL_SECS = 30;
/** Longest `retry_after` the client waits out before one retry; a longer one fails the call, which its caller retries later. */
const MAX_RETRY_AFTER_SECS = 60;

export function telegramBot(token: string) {
  const redact = (text: string) => text.replaceAll(token, "<token>");

  async function call<T>(method: string, body: object, timeoutMs: number, retried = false): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new TelegramError(method, 0, redact((error as Error).message));
    }
    const payload = (await response.json().catch(() => ({ ok: false, description: "unreadable response" }))) as {
      ok: boolean;
      result?: T;
      description?: string;
      parameters?: ResponseParameters;
    };
    if (payload.ok) return payload.result as T;
    const retryAfter = payload.parameters?.retry_after ?? 0;
    /** Telegram's flood limit (429) names how long to wait; one wait and retry keeps a burst of alerts from being dropped. */
    if (response.status === 429 && !retried && retryAfter > 0 && retryAfter <= MAX_RETRY_AFTER_SECS) {
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      return call<T>(method, body, timeoutMs, true);
    }
    throw new TelegramError(method, response.status, redact(payload.description ?? "no description"), payload.parameters);
  }

  return {
    /** Waits up to 30 seconds for messages from update id `offset` on. */
    updates: (offset: number) => call<TelegramUpdate[]>("getUpdates", { offset, timeout: LONG_POLL_SECS, allowed_updates: ["message"] }, (LONG_POLL_SECS + 10) * 1000),
    send: (chatId: number, text: string) => call<unknown>("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } }, 15_000),
  };
}

export type TelegramBot = ReturnType<typeof telegramBot>;
