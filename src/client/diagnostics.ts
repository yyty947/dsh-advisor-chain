/**
 * Client-side diagnostics for user reports.
 *
 * The host offers no log channel to a browser plugin, and a Remote API needs
 * build-time artifacts only the DSH repository generates — so the records are
 * collected where they already exist: every second_opinion call in the
 * sessions the page has seen. Its tool result carries the whole outcome (who
 * answered, what the advisor could see, token usage, attempts, failure
 * reasons, preset fallback notes), which is what a bug report needs.
 *
 * `diagnosticsEventDefinition` is registered on the conversation-events
 * registry like the legacy card replay: it sees every paged or followed
 * session event, whether or not the chat row is on screen.
 */

/** Plugin version, embedded at build time from package.json. */
import pkg from "../../package.json";

export const PLUGIN_VERSION: string = pkg.version;

export const TOOL_NAME = "second_opinion";
/** Records kept; the newest win. */
const MAX_RECORDS = 200;

export interface ConsultationArgs {
  question?: string;
  context?: string;
  mode?: string;
  consult_id?: string;
  follow_up?: string;
  dual_opinions?: boolean;
}

export interface ConsultationRecord {
  callId: string;
  /** Event time of the call (ms since epoch). */
  time: number;
  turn?: number;
  args: ConsultationArgs;
  status: "running" | "done" | "failed";
  /** Who answered (`provider/model`, two joined by " + " for dual). */
  model?: string;
  mode?: string;
  round?: number;
  consultId?: string;
  dual?: boolean;
  truncated?: boolean;
  attempts?: Array<{ label: string; ok: boolean; reason?: string }>;
  notes?: string[];
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; durationMs: number };
  transcript?: { kept: number; clipped: number; dropped: number; omitted?: Array<{ key: string; count: number }> };
  /** Characters of answer text the tool returned. */
  answerChars: number;
  /** First line of the failure message when the call itself failed. */
  error?: string;
}

interface SessionEventLike {
  type?: string;
  time?: number;
  data?: Record<string, unknown>;
}

const records = new Map<string, ConsultationRecord>();
const order: string[] = [];

function parseArgs(raw: unknown): ConsultationArgs {
  if (typeof raw !== "string") return (raw ?? {}) as ConsultationArgs;
  try {
    return JSON.parse(raw) as ConsultationArgs;
  } catch {
    return {};
  }
}

function remember(record: ConsultationRecord): void {
  if (!records.has(record.callId)) order.push(record.callId);
  records.set(record.callId, record);
  while (order.length > MAX_RECORDS) {
    const oldest = order.shift();
    if (oldest !== undefined) records.delete(oldest);
  }
}

/** Records, newest first. */
export function listRecords(): ConsultationRecord[] {
  return order.map((id) => records.get(id)!).reverse();
}

/** Drop every record (tests). */
export function clearRecords(): void {
  records.clear();
  order.length = 0;
}

/**
 * State-only conversation definition: no `target` / `buildViewNode` (the
 * registry requires those two together, and this one renders nothing), so the
 * registry only runs `match` / `start` / `update` over the events it pages or
 * follows. Registration is guarded by the caller: this is a convenience, never
 * a reason for the plugin to fail.
 */
export const diagnosticsEventDefinition = {
  kind: "dsh-advisor-chain-diagnostics",
  match(event: SessionEventLike) {
    if (event.type === "tool/call" && event.data?.name === TOOL_NAME && typeof event.data.callId === "string") {
      return { id: event.data.callId, role: "start" };
    }
    if (event.type === "tool/result") {
      const message = event.data?.message as { toolCallId?: unknown } | undefined;
      const callId = message?.toolCallId ?? event.data?.toolCallId;
      if (typeof callId === "string" && records.has(callId)) return { id: callId, role: "update" };
    }
    return null;
  },
  start(_context: unknown, match: { event: SessionEventLike }) {
    const event = match.event;
    const data = event.data ?? {};
    remember({
      callId: String(data.callId),
      time: typeof event.time === "number" ? event.time : Date.now(),
      turn: typeof data.turn === "number" ? data.turn : undefined,
      args: parseArgs(data.arguments),
      status: "running",
      answerChars: 0,
    });
    return {};
  },
  update(_context: unknown, match: { event: SessionEventLike }) {
    const event = match.event;
    const data = event.data ?? {};
    const message = (data.message ?? {}) as { toolCallId?: unknown; content?: Array<{ type?: string; text?: string }>; isError?: boolean };
    const callId = String(message.toolCallId ?? data.toolCallId);
    const previous = records.get(callId);
    if (!previous) return {};
    const meta = (data.meta ?? {}) as Record<string, unknown>;
    const answer = (message.content ?? []).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text as string).join("");
    const failed = message.isError === true || (Array.isArray(meta.attempts) && meta.attempts.length > 0 && (meta.attempts as Array<{ ok: boolean }>).every((a) => !a.ok));
    remember({
      ...previous,
      status: failed ? "failed" : "done",
      time: typeof event.time === "number" ? event.time : previous.time,
      model: typeof meta.model === "string" ? meta.model : undefined,
      mode: typeof meta.mode === "string" ? meta.mode : undefined,
      round: typeof meta.round === "number" ? meta.round : undefined,
      consultId: typeof meta.consultId === "string" ? meta.consultId : undefined,
      dual: meta.dual === true,
      truncated: meta.truncated === true,
      attempts: Array.isArray(meta.attempts) ? (meta.attempts as ConsultationRecord["attempts"]) : undefined,
      notes: Array.isArray(meta.notes) ? (meta.notes as string[]) : undefined,
      usage: meta.usage as ConsultationRecord["usage"],
      transcript: meta.transcript as ConsultationRecord["transcript"],
      answerChars: answer.length,
      error: failed ? answer.split("\n").find((line) => line.trim()) : undefined,
    });
    return {};
  },
};

/** Facts about the environment the settings page already knows. */
export interface DiagnosticsEnv {
  uiLanguage: string;
  providerCount: number;
  allowlist: { present: boolean; enabled: boolean; routes: number };
  settingsRevision: number;
  config: {
    enabled: boolean;
    mode: string;
    contextMode: string;
    composition: string;
    maxRounds: number;
    maxTurns: number;
    limits: { defaultTimeoutMs: number; transcriptMaxChars: number; perEntryMaxChars: number };
    repeatThreshold: number;
    chain: string[];
  };
}

export interface DiagnosticsLabels {
  title: string;
  generated: string;
  pluginVersion: string;
  uiLanguage: string;
  providers: string;
  allowlist: string;
  allowlistState: string;
  settingsRevision: string;
  settings: string;
  mode: string;
  contextMode: string;
  composition: string;
  chain: string;
  records: string;
  noRecords: string;
  call: string;
  status: string;
  running: string;
  done: string;
  failed: string;
  model: string;
  followUp: string;
  dual: string;
  truncated: string;
  question: string;
  context: string;
  followUpText: string;
  answer: string;
  usage: string;
  transcript: string;
  attempts: string;
  notes: string;
  omitted: string;
}

const fmtTime = (ms: number) => new Date(ms).toISOString();

/** A Markdown report a user can attach to a bug report. */
export function buildDiagnosticsMarkdown(env: DiagnosticsEnv, labels: DiagnosticsLabels, now = Date.now()): string {
  const lines: string[] = [`# ${labels.title}`, "", `- ${labels.generated}: ${fmtTime(now)}`, `- ${labels.pluginVersion}: ${PLUGIN_VERSION}`, `- ${labels.uiLanguage}: ${env.uiLanguage}`, `- ${labels.providers}: ${env.providerCount}`, `- ${labels.allowlist}: ${labels.allowlistState} (${env.allowlist.routes})`, `- ${labels.settingsRevision}: ${env.settingsRevision}`, "", `## ${labels.settings}`, "", `- ${labels.mode}: ${env.config.mode}`, `- ${labels.contextMode}: ${env.config.contextMode}`, `- ${labels.composition}: ${env.config.composition}`, `- ${labels.chain}: ${env.config.chain.join(" → ") || "—"}`, `- maxRounds: ${env.config.maxRounds} / maxTurns: ${env.config.maxTurns}`, `- limits: timeout ${env.config.limits.defaultTimeoutMs} ms, transcript ${env.config.limits.transcriptMaxChars} chars, per entry ${env.config.limits.perEntryMaxChars} chars`, `- repeat threshold: ${env.config.repeatThreshold}`, `- enabled: ${env.config.enabled}`, "", `## ${labels.records} (${listRecords().length})`, ""];
  const list = listRecords();
  if (list.length === 0) lines.push(labels.noRecords);
  for (const r of list) {
    const status = r.status === "running" ? labels.running : r.status === "failed" ? labels.failed : labels.done;
    lines.push(`### ${fmtTime(r.time)} — ${r.model ?? "?"} · ${r.mode ?? ""} ${r.dual ? labels.dual : ""} ${r.round ? `${labels.followUp} ${r.round}` : ""} · ${status}${r.truncated ? ` · ${labels.truncated}` : ""}`);
    lines.push("", `- ${labels.call}: \`${r.callId}\`${r.consultId ? ` · consult_id \`${r.consultId}\`` : ""}`);
    if (r.args.question) lines.push(`- ${labels.question}: ${r.args.question}`);
    if (r.args.context) lines.push(`- ${labels.context}: ${r.args.context}`);
    if (r.args.follow_up) lines.push(`- ${labels.followUpText}: ${r.args.follow_up}`);
    if (r.transcript) lines.push(`- ${labels.transcript}: ${r.transcript.kept} kept / ${r.transcript.clipped} clipped / ${r.transcript.dropped} dropped${r.transcript.omitted?.length ? ` / ${labels.omitted}: ${r.transcript.omitted.map((o) => `${o.key} ${o.count}`).join(", ")}` : ""}`);
    if (r.usage) lines.push(`- ${labels.usage}: in ${r.usage.inputTokens} (cache ${r.usage.cacheReadTokens}) / out ${r.usage.outputTokens} / ${Math.round(r.usage.durationMs / 1000)} s`);
    if (r.attempts?.length) lines.push(`- ${labels.attempts}: ${r.attempts.map((a) => `${a.ok ? "✓" : "✗"} ${a.label}${a.reason ? ` (${a.reason})` : ""}`).join(" → ")}`);
    if (r.notes?.length) lines.push(`- ${labels.notes}: ${r.notes.join(" | ")}`);
    if (r.error) lines.push(`- ${labels.status}: ${r.error}`);
    lines.push(`- ${labels.answer}: ${r.answerChars}`, "");
  }
  return lines.join("\n");
}
