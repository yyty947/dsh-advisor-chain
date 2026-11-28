/**
 * Repeat-pressure tracking: how many times in a row the same user text has
 * appeared in one session. Same pattern as dsh-advisor-group's repeatTracker
 * (proven in production): a repeated question is the observable signal that
 * the main model is stuck; the system-prompt section escalates the advisory
 * instruction once the count reaches the configured threshold.
 *
 * Comparison is normalized (case, punctuation and whitespace are ignored) so
 * that a re-sent question with a stray comma still counts, while "advance"
 * phrases ("继续", "go on") never count: they are how a user nudges a model
 * that is still working, not a repeated question.
 */

export interface SessionEventLike {
  type?: string;
  data?: {
    content?: Array<{ type?: string; text?: string }>;
    source?: { kind?: string; form?: string; summary?: string };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RepeatPressure {
  /** Times the normalized text has been seen in a row. */
  count: number;
  /** The raw text as last seen (used for language inference). */
  text: string;
}

/** Short messages that only nudge the model to keep going; never a repeated question.
 *  Compared in normalized form (see {@link normalizeUserText}). */
export const ADVANCE_PHRASES = new Set(["继续", "请继续", "接着", "接着写", "继续吧", "确认", "确认继续", "好的继续", "好的", "goon", "continue", "pleasecontinue", "next", "ok", "okay", "okcontinue", "goahead", "嗯", "yes", "y"]);

/** Lower-case, punctuation- and whitespace-free form used for equality. */
export function normalizeUserText(text: string): string {
  return text
    .toLowerCase()
    // Keep letters (any script) and digits; drop punctuation, symbols, whitespace.
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Text of a real user message, or null. The host files its own context
 * (time/runtime snapshots, skill catalogs, relayed agent messages) as
 * `user/message` events too; those carry a non-`user` `source.kind` and must
 * neither count as a question nor break a streak. Messages without a source
 * (older logs) are treated as the user's.
 */
export function extractUserMessageText(event: SessionEventLike): string | null {
  if (event.type !== "user/message") return null;
  const kind = event.data?.source?.kind;
  if (kind !== undefined && kind !== "user") return null;
  const content = event.data?.content;
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join(" ")
    .trim();
  return text.length > 0 ? text : null;
}

export class RepeatPressureTracker {
  /** Streaks for the most recent sessions only; long-lived hosts must not accumulate one per child session. */
  private static readonly MAX_SESSIONS = 64;
  private map = new Map<string, RepeatPressure & { key: string }>();

  handleEvent(sessionId: string, event: SessionEventLike): void {
    const text = extractUserMessageText(event);
    if (!text) return;
    const key = normalizeUserText(text);
    // Empty after normalization (pure punctuation/emoji) or an advance phrase: not a question.
    if (!key || ADVANCE_PHRASES.has(key)) return;
    const tracked = this.map.get(sessionId);
    if (!tracked || tracked.key !== key) {
      // Most-recent-first eviction (re-insertion moves the session to the end).
      this.map.delete(sessionId);
      this.map.set(sessionId, { key, text, count: 1 });
      while (this.map.size > RepeatPressureTracker.MAX_SESSIONS) {
        const oldest = this.map.keys().next().value;
        if (oldest === undefined) break;
        this.map.delete(oldest);
      }
    } else {
      tracked.count += 1;
      tracked.text = text;
      this.map.delete(sessionId);
      this.map.set(sessionId, tracked);
    }
  }

  get(sessionId: string | undefined): RepeatPressure | undefined {
    if (!sessionId) return undefined;
    const tracked = this.map.get(sessionId);
    if (!tracked) return undefined;
    return { count: tracked.count, text: tracked.text };
  }
}
