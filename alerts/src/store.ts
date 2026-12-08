/** Chat subscriptions kept in one JSON file, written atomically so a crash never leaves it half-written. */

import { open, readFile, rename } from "node:fs/promises";

import { SECS_PER_DAY } from "@unliq/client";

export type ChatState = {
  wallets: string[];
  /** Last alert level sent per "wallet:subaccount"; absent is level 0. */
  levels: Record<string, number>;
  /** Week number (`weekNumber`) of the last weekly report handled per wallet, so a failed one is retried alone. */
  reportedWeeks: Record<string, number>;
  /** Telegram user id that asked to watch each wallet, so one user's wallets across all chats can be limited. */
  watchers: Record<string, number>;
};

/** The bot's saved state: the next Telegram update offset and every chat's subscriptions. */
export type BotState = { updateOffset: number; chats: Record<string, ChatState> };

export const emptyBotState = (): BotState => ({ updateOffset: 0, chats: {} });

/** Weeks since Monday 1970-01-05 00:00 UTC, so a new number starts every Monday at midnight UTC. */
export const weekNumber = (unixSecs: number) => Math.floor((unixSecs - 4 * SECS_PER_DAY) / (7 * SECS_PER_DAY));

export class Store {
  private saving = Promise.resolve();

  private constructor(
    private readonly path: string,
    readonly state: BotState,
  ) {}

  /** A missing file starts empty; an unreadable one stops the bot rather than overwrite subscriptions, and the error never quotes
  the file, which holds chat ids and wallets. */
  static async open(path: string): Promise<Store> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return new Store(path, emptyBotState());
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const state = parsed as Partial<BotState> | null;
    if (!state || typeof state.updateOffset !== "number" || typeof state.chats !== "object" || state.chats === null) {
      throw new Error(`${path} is not a valid subscriptions file; restore it from a backup, or remove it to start with no subscriptions.`);
    }
    return new Store(path, state as BotState);
  }

  /** Every wallet some chat watches, each once. */
  wallets(): string[] {
    return [...new Set(Object.values(this.state.chats).flatMap((chat) => chat.wallets))];
  }

  /** Saves are queued so two writers never interleave; a failed save does not block the next one. The data reaches the disk before
  the rename, so a power loss leaves the old file or the new one, and only the owner can read it (it holds chat ids). */
  save(): Promise<void> {
    this.saving = this.saving.catch(() => undefined).then(async () => {
      const handle = await open(`${this.path}.tmp`, "w", 0o600);
      try {
        await handle.writeFile(JSON.stringify(this.state));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(`${this.path}.tmp`, this.path);
    });
    return this.saving;
  }
}
