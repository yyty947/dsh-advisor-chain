/**
 * Thread compatibility watermark.
 *
 * An advisor thread is a child session whose first user message is the task
 * prompt we wrote. That prompt starts with a version stamp
 * (`[dsh-advisor-chain x.y.z]`), so the thread durably records which plugin
 * version created it — the one place we can persist a fact without writing
 * custom session events.
 *
 * `MIN_THREAD_VERSION` is the oldest creating version whose threads this
 * plugin still follows up. It is raised BY HAND, before a release, only when
 * something a follow-up depends on changed (the follow-up message format, how
 * thread facts are derived from the child log, the label scheme); raising it
 * requires the prominent changelog notice (see docs/CONTRIBUTING.md). Threads
 * below the watermark are archived on their next follow-up with a clear
 * reason instead of resuming with stale assumptions.
 *
 * Threads without a stamp predate the mechanism and count as the version that
 * introduced it, so they keep working until the watermark passes that version.
 * A thread stamped ABOVE the running plugin means the user downgraded: it is
 * refused too, with a message that says so. Sessions themselves stay openable
 * in every case — the plugin never writes custom events.
 */
import pkg from "../../package.json";
import { t } from "../i18n";

/** The running plugin version (from package.json, embedded at build time). */
export const PLUGIN_VERSION: string = pkg.version;

/** Threads created by plugin versions below this one are archived instead of followed up. Raise by hand only; see the module doc. */
export const MIN_THREAD_VERSION = "0.5.1";

/** What an unstamped thread (created before the mechanism) counts as. */
export const UNSTAMPED_THREAD_VERSION = "0.5.1";

// The host stores a relayed agent message as "Agent <name> sent a message: \n<text>",
// so the stamp sits on the first line AFTER an optional relay prefix.
const STAMP_RE = /^\s*(?:Agent [^\n]{1,120}? sent a message:\s*)?\[dsh-advisor-chain (\d+)\.(\d+)\.(\d+)\]/;

/** The first line of every advisor task prompt. */
export function threadStamp(lang: "zh" | "en" = "zh", version: string = PLUGIN_VERSION): string {
  return t(lang, "preamble.stamp", { version });
}

/** Parse `x.y.z` into comparable parts; undefined when malformed. */
export function parseVersion(version: string): [number, number, number] | undefined {
  const m = /^\s*(\d+)\.(\d+)\.(\d+)\s*$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Negative when a < b, 0 when equal, positive when a > b; malformed versions sort lowest. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a) ?? [-1, -1, -1];
  const pb = parseVersion(b) ?? [-1, -1, -1];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

interface EventLike {
  type?: string;
  data?: Record<string, unknown>;
}

/** The creating plugin version recorded in a child log's first conversational message; undefined when unstamped. */
export function createdWithFromEvents(events: readonly EventLike[]): string | undefined {
  for (const event of events) {
    if (event?.type !== "user/message") continue;
    const data = event.data ?? {};
    const source = (data.source ?? (data.message as { source?: { kind?: string } } | undefined)?.source) as { kind?: string } | undefined;
    const kind = source?.kind;
    if (kind !== undefined && kind !== "user" && kind !== "agent-message") continue;
    const content = (data.content ?? (data.message as { content?: unknown } | undefined)?.content) as Array<{ type?: string; text?: string }> | undefined;
    const text = Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
    const m = STAMP_RE.exec(text);
    if (m) return `${m[1]}.${m[2]}.${m[3]}`;
    return undefined;
  }
  return undefined;
}

export type ThreadPolicy =
  | { ok: true; createdWith: string }
  | { ok: false; reason: "below" | "ahead"; createdWith: string; min: string; current: string };

/** Whether this plugin version may follow up a thread created by `createdWith` (undefined = unstamped). */
export function threadPolicy(createdWith: string | undefined, current: string = PLUGIN_VERSION, min: string = MIN_THREAD_VERSION): ThreadPolicy {
  const created = createdWith ?? UNSTAMPED_THREAD_VERSION;
  if (compareVersions(created, min) < 0) return { ok: false, reason: "below", createdWith: created, min, current };
  if (compareVersions(created, current) > 0) return { ok: false, reason: "ahead", createdWith: created, min, current };
  return { ok: true, createdWith: created };
}
