import { defineTool, type ToolOutputDefinition, type ToolRunContext } from "@deepseek-ai/dsh-tools";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { SubagentActivation } from "@deepseek-ai/dsh-subagent";
import { foldSubagentDescriptor } from "@deepseek-ai/dsh-subagent";
import { buildTranscript, type TranscriptMessageLike } from "./transcript";
import type { AdvisorConfig, ChainEntry } from "./config";
import { entryName } from "./chain";
import { ADVISOR_LABEL_PREFIX, type AdvisorRegistry } from "./advisor/identify";
import { ADVISOR_PRESET_ID, checkAdvisorPreset, type PresetRegistryLike } from "./advisor/preset";
import { buildAdvisorPrompt } from "./advisor/preamble";
import { startAdvisor, type Refusal } from "./advisor/start";
import { beginFollowUp, finishFollowUp } from "./advisor/followup";
import { classifySubagentError, settleOutcome, waitWithTimeout, type AdvisorOutcome } from "./advisor/result";
import { noopLogger, type HostServices, type Logger } from "./advisor/types";
import { detectLanguage, joinList, resolveLanguage, t, type HostKey, type Lang } from "./i18n";

export const TOOL_NAME = "second_opinion";

/** JsonValue type `presentationMeta` must return, without importing a transitive package. */
type JsonMeta = ReturnType<NonNullable<ToolOutputDefinition["presentationMeta"]>>;

export interface AdvisorDeps {
  host: HostServices;
  registry: AdvisorRegistry;
  getConfig: () => AdvisorConfig;
  log?: Logger;
  /** Host-side log lines logged since the previous consultation (see src/hostlog.ts); attached to results for the diagnostics report. */
  hostDiag?: () => string[];
}

interface ToolArgs {
  question?: string;
  context?: string;
  mode?: string;
  consult_id?: string;
  follow_up?: string;
  dual_opinions?: boolean;
}

export type AttemptRecord = {
  label: string;
  ok: boolean;
  reason?: string;
};

/** One advisor's opinion in a dual consultation, for the card's two-column view. */
export interface OpinionRecord {
  label: string;
  ok: boolean;
  content: string;
  /** The advisor child's session id, so each column can open its own conversation. */
  consultId: string;
}

/** Token usage and wall time of one advisor call, when the child reported it.
 *  `inputTokens` excludes cache traffic; cache reads/writes are separate. */
export type UsageRecord = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  durationMs: number;
};

/** Canonical tool value (validated against `output.schema`). */
export interface ToolValue {
  advice: string;
  model: string;
  consultId: string;
  dual: boolean;
  truncated: boolean;
  attempts: AttemptRecord[];
  /** Facts the main model should know: ignored efforts, transcript truncation, timeouts. */
  notes: string[];
  /** Follow-up round this answer belongs to; absent on a new consultation. */
  round?: number;
  usage?: UsageRecord;
  /** Session the consultation was made from; lets the card open the advisor child's conversation. */
  parentSessionId?: string;
  /** Dual consultations only: each advisor's opinion, in chain order. */
  opinions?: OpinionRecord[];
  /** Consultation mode that produced this answer. */
  mode?: "inherited" | "standalone";
  /** What the advisor's transcript contained (inherited mode). */
  transcript?: TranscriptStats;
  /** Follow-up rounds the user's settings allow for a thread; the receipt shows round/max. */
  followUpMax?: number;
  /** Host-side plugin log lines since the previous consultation (card/diagnostics only; the model never sees them). */
  diag?: string[];
}

/** Transcript composition facts for the result receipt. */
export interface TranscriptStats {
  kept: number;
  clipped: number;
  dropped: number;
  /** Injected content left out on purpose, counted per category. */
  omitted?: Array<{ key: string; count: number }>;
}

const isRefusal = (r: AdvisorOutcome | Refusal | (AdvisorOutcome & { childId: string })): r is Refusal =>
  "kind" in r && typeof (r as Refusal).kind === "string";

function clipForMeta(text: string | undefined, max = 2000): string | undefined {
  if (typeof text !== "string") return undefined;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const OMITTED_KEYS: Record<string, HostKey> = { skills: "tool.omitted.skills", notices: "tool.omitted.notices", snapshots: "tool.omitted.snapshots", priorAdvice: "tool.omitted.priorAdvice" };

/** Human summary of what the transcript left out on purpose, e.g. "技能目录 2、完成通知 9". */
export function summarizeOmitted(omitted: Array<{ key: string; count: number }> | Record<string, number> | undefined, lang: Lang): string | undefined {
  if (!omitted) return undefined;
  const entries = Array.isArray(omitted) ? omitted.map((o) => [o.key, o.count] as const) : Object.entries(omitted);
  const parts = entries
    .filter(([, count]) => (count ?? 0) > 0)
    .map(([key, count]) => (OMITTED_KEYS[key] ? t(lang, OMITTED_KEYS[key], { count }) : `${key} ${count}`));
  return parts.length ? parts.join(lang === "zh" ? "、" : ", ") : undefined;
}

/** One line telling the main model who answered and what the advisor could see. */
function receipt(value: ToolValue, lang: Lang): string {
  const tr = value.transcript;
  const omitted = summarizeOmitted(tr?.omitted, lang);
  return t(lang, "tool.receipt", {
    model: value.model || t(lang, "tool.advisorLabel"),
    mode: value.mode === "standalone" ? t(lang, "tool.modeStandalone") : value.mode === "inherited" ? t(lang, "tool.modeInherited") : t(lang, "tool.modeThread"),
    kept: tr?.kept ?? 0,
    clipped: tr && tr.clipped > 0 ? t(lang, "tool.receiptClipped", { count: tr.clipped }) : "",
    dropped: tr && tr.dropped > 0 ? t(lang, "tool.receiptDropped", { count: tr.dropped }) : "",
    omitted: omitted ? t(lang, "tool.receiptOmitted", { summary: omitted }) : "",
    round: value.round !== undefined && value.followUpMax ? t(lang, "tool.receiptRound", { round: value.round, max: value.followUpMax }) : "",
  });
}

/** Model-visible text: the duplicate-notice warning, the receipt, then the advice, notes and follow-up hint.
 *  Language follows the advice's own text (the canonical value carries no locale and render has no config access). */
function textOfAdvice(value: ToolValue): string {
  const lang: Lang = detectLanguage(value.advice) ?? "zh";
  const notes = value.notes.length ? `\n\n${t(lang, "tool.notes", { notes: joinList(lang, value.notes) })}` : "";
  const dualIds = value.opinions?.map((o) => o.consultId).filter(Boolean) ?? [];
  const hint = value.consultId
    ? value.dual
      ? dualIds.length
        ? t(lang, "tool.hintDual", { ids: joinList(lang, dualIds.map((id, i) => t(lang, "tool.hintDualId", { n: i + 1, id }))) })
        : ""
      : t(lang, "tool.hintFollowUp", { id: value.consultId })
    : "";
  return [t(lang, "tool.noticeWarning"), receipt(value, lang), value.advice + notes + hint].join("\n");
}

export function createSecondOpinionTool(deps: AdvisorDeps) {
  const log = deps.log ?? noopLogger;
  const tool = defineTool({
    name: TOOL_NAME,
    description:
      "Ask a configured advisor model chain for a second opinion. The advisor is a read-only subagent: it can read files and run read-only commands to verify, " +
      "cannot change anything, and reports only to you; treat its reply as the view of someone who read the workspace — verify concrete defects before acting on them. " +
      "The chain is a failover list: entries are tried in order and only model-class failures (rate limit, context overflow, timeout…) fall through to the next; " +
      "authorization or infrastructure failures stop at once. Default inherited mode: the advisor receives a bounded text transcript of this conversation — earlier " +
      "consultations' answers are left out, so a new advisor is not anchored by them (quote an earlier opinion in context if you want a reaction) — with harness noise " +
      "(skill catalogs, notices) removed, tool outputs clipped and older messages possibly omitted; the result's first line reports what the transcript contained. " +
      "Ask the specific question; put facts the transcript cannot hold (your intent, unstated constraints, omitted earlier points) in context, and give file paths when the " +
      "question depends on a large file or long output so the advisor reads it itself. Blind-review mode (mode=standalone): the advisor sees no conversation; state the " +
      "goal, constraints, what was tried and the relevant file paths in context. Follow-ups: consult_id addresses the advisor's own sub-conversation; follow_up continues " +
      "it with that thread's context (bounded by the user's follow-up limits; a thread is archived once the conversation has moved on); the advisor cannot be followed up " +
      "while it is still answering. dual_opinions consults the first two chain entries in parallel and returns two independent opinions (with a single model, two " +
      "independent samples), each with its own consult_id. Use it before major decisions, for high-risk judgements, when unsure of a conclusion or repeatedly stuck; " +
      "always when the user explicitly asks for an advisor.",
    parameters: {
      question: {
        type: "string",
        description: "The question for a new consultation, e.g. \"Does plan A hold under constraint X?\". Either this or consult_id: with consult_id, follow_up is used instead.",
      },
      context: {
        type: "string",
        description: "Optional. Information the conversation record does not hold: your private intent, unstated constraints, earlier points the transcript omitted. In blind-review mode state the goal, constraints, what was tried and the relevant file paths. For a large task, also give the output shape you want (item count or length, conclusions first) and the facts the advisor would otherwise have to dig for (which files matter, key data structures, host facts) — that is what saves it the most time.",
      },
      mode: {
        type: "string",
        description: "Optional per-call override of the default mode. inherited: the advisor receives the conversation transcript (default); standalone: blind review — the advisor judges only from the question and context.",
      },
      consult_id: {
        type: "string",
        description: "Optional. The consult_id returned by a previous consultation; with it this call is a follow-up answered by the same advisor with that thread's context.",
      },
      follow_up: {
        type: "string",
        description: "The follow-up; only with consult_id, e.g. \"expand on X\" or \"what if Y instead\".",
      },
      dual_opinions: {
        type: "boolean",
        description: "Optional. true consults the first two advisors of the chain in parallel (blind to each other; with a single model, two independent samples) and returns two independent opinions, each with its own consult_id so either advisor can be followed up.",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          advice: { type: "string", required: true },
          model: { type: "string" },
          consultId: { type: "string" },
          dual: { type: "boolean" },
          truncated: { type: "boolean" },
          round: { type: "number" },
          mode: { type: "string" },
          followUpMax: { type: "number" },
          transcript: {
            type: "object",
            additionalProperties: false,
            properties: {
              kept: { type: "number", required: true },
              clipped: { type: "number", required: true },
              dropped: { type: "number", required: true },
              omitted: {
                type: "array",
                items: { type: "object", additionalProperties: false, properties: { key: { type: "string", required: true }, count: { type: "number", required: true } } },
              },
            },
          },
          attempts: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { label: { type: "string", required: true }, ok: { type: "boolean", required: true }, reason: { type: "string" } },
            },
          },
          notes: { type: "array", items: { type: "string" } },
          parentSessionId: { type: "string" },
          diag: { type: "array", items: { type: "string" } },
          opinions: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: { label: { type: "string", required: true }, ok: { type: "boolean", required: true }, content: { type: "string", required: true }, consultId: { type: "string", required: true } },
            },
          },
          usage: {
            type: "object",
            additionalProperties: false,
            properties: {
              inputTokens: { type: "number", required: true },
              outputTokens: { type: "number", required: true },
              cacheReadTokens: { type: "number", required: true },
              cacheWriteTokens: { type: "number", required: true },
              durationMs: { type: "number", required: true },
            },
          },
        },
      },
      render: (_args: unknown, value: unknown) => [{ type: "text", text: textOfAdvice(value as ToolValue) }],
      presentationMeta: (args: unknown, value: unknown) => {
        const a = (args ?? {}) as ToolArgs;
        const v = value as ToolValue;
        // JSON-safe: undefined members are omitted rather than emitted.
        const meta: Record<string, JsonMeta> = {
          kind: "second-opinion",
          model: v.model,
          consultId: v.consultId,
          dual: v.dual,
          truncated: v.truncated,
          attempts: v.attempts,
          notes: v.notes,
        };
        const optional: Record<string, JsonMeta | undefined> = {
          question: clipForMeta(a.question),
          context: clipForMeta(a.context),
          mode: typeof a.mode === "string" ? a.mode : undefined,
          followUp: clipForMeta(a.follow_up),
          round: v.round,
          usage: v.usage,
          parent: v.parentSessionId,
          followUpMax: v.followUpMax,
          diag: v.diag,
          transcript: v.transcript as unknown as JsonMeta,
          // Two full opinions can be long; the card needs them whole, so only an extreme size is cut.
          opinions: v.opinions?.map((o) => ({ label: o.label, ok: o.ok, content: clipForMeta(o.content, 60000) ?? "", consultId: o.consultId })),
        };
        for (const [key, val] of Object.entries(optional)) if (val !== undefined) meta[key] = val;
        return meta as JsonMeta;
      },
    },
    async execute(args: ToolArgs, exec: ToolRunContext) {
      const cfg = deps.getConfig();
      const lang = resolveLanguage(`${args.question ?? ""}\n${args.context ?? ""}\n${args.follow_up ?? ""}`);
      const fail = (message: string): ToolValue => ({ advice: message, model: "", consultId: "", dual: false, truncated: false, attempts: [], notes: [] });
      // When the user stops the turn, the host aborts `exec.signal` with a reason
      // that is a plain object; rethrowing it verbatim shows the user "[object Object]".
      // (The explicit variable type lets TypeScript treat a call as a `never` return.)
      const cancelled: (error: unknown) => never = (error) => {
        if (!exec.signal.aborted) throw error;
        throw new Error(t(lang, "tool.cancelled"));
      };
      if (!cfg.enabled) return fail(t(lang, "tool.disabled"));
      if (cfg.chain.length === 0) return fail(t(lang, "tool.noChain"));

      const parent = exec.agent as Agent | undefined;
      if (!parent) return fail(t(lang, "tool.noSession"));
      if (deps.registry.isAdvisor(String(parent.id)) || isAdvisorChild(deps.registry, parent)) return fail(t(lang, "tool.isAdvisor"));

      // ---------- follow-up branch ----------
      if (args.consult_id) {
        if (args.dual_opinions) return fail(t(lang, "tool.dualNoFollowUp"));
        if (typeof args.follow_up !== "string" || !args.follow_up.trim()) return fail(t(lang, "tool.followUpNeedsText"));
        const begin = await beginFollowUp(deps.host, deps.registry, {
          parent,
          signal: exec.signal,
          consultId: args.consult_id,
          followUp: args.follow_up,
          maxRounds: cfg.followup.maxRounds,
          maxTurns: cfg.followup.maxTurns,
          lang,
        });
        if (!begin.ok) return { ...fail(begin.message), consultId: args.consult_id };
        // The follow-up inherits the winning entry's timeout when it is still configured.
        const record = deps.registry.get(args.consult_id);
        const entryTimeout = record ? cfg.chain.find((e) => e.provider === record.provider && e.model === record.model)?.timeoutMs : undefined;
        const startedAt = Date.now();
        let outcome: AdvisorOutcome;
        try {
          outcome = await finishFollowUp(deps.host, deps.registry, begin, { timeoutMs: entryTimeout ?? cfg.limits.defaultTimeoutMs }, parent, exec.signal);
        } catch (error) {
          cancelled(error);
        }
        const attempts: AttemptRecord[] = [{ label: t(lang, "tool.followUpLabel"), ok: outcome.ok, ...(outcome.failure ? { reason: outcome.failure } : {}) }];
        if (!outcome.ok) return { advice: t(lang, "tool.followUpFailed", { reason: outcome.failure }), model: "", consultId: args.consult_id, dual: false, truncated: false, attempts, notes: [], round: begin.round };
        const notes = outcome.truncated ? [t(lang, "tool.followUpTruncated")] : [];
        const recordModel = record?.provider && record?.model ? `${record.provider}/${record.model}` : t(lang, "tool.advisorLabel");
        const usage = usageOf(deps.registry.observation(args.consult_id), Date.now() - startedAt);
        return {
          advice: outcome.content,
          model: recordModel,
          consultId: args.consult_id,
          dual: false,
          truncated: outcome.truncated,
          attempts,
          notes,
          round: begin.round,
          parentSessionId: String(parent.id),
          followUpMax: cfg.followup.maxRounds,
          ...(usage ? { usage } : {}),
        };
      }

      // ---------- new consultation ----------
      if (typeof args.question !== "string" || !args.question.trim()) return fail(t(lang, "tool.missingQuestion"));
      const question = args.question.trim();
      const mode: "inherited" | "standalone" = args.mode === "standalone" ? "standalone" : args.mode === "inherited" ? "inherited" : cfg.contextMode;
      const notes: string[] = [];
      // Resolve the composition before building the prompt, so the preamble
      // matches the tools the child will actually have (lean children have no
      // second_opinion / messaging tools, so the preamble does not mention them).
      const leanOk = cfg.advisorComposition === "lean" && (await checkAdvisorPreset(deps.host.optional<PresetRegistryLike>("agentPresets"), (m) => log(m))).ok;
      const prompt = buildPrompt(deps, parent, cfg, mode, question, args.context, leanOk ? "lean" : "inherit");
      const live: SubagentActivation[] = [];
      /** An attempt's outcome plus the child that produced it; `consult_id` is the child's session id so follow-ups can find the thread. */
      type RunResult = (AdvisorOutcome & { childId: string; usage?: UsageRecord }) | Refusal;
      const runEntry = async (entry: ChainEntry, promptText: string): Promise<RunResult> => {
        const label = entryName(entry);
        const startedAt = Date.now();
        const started = await startAdvisor(deps.host, deps.registry, {
          parent,
          signal: exec.signal,
          entry,
          entryLabel: label,
          promptText,
          mode,
          lang,
          ...(leanOk ? { preset: ADVISOR_PRESET_ID } : {}),
        });
        if (!started.ok) return started;
        live.push(started.activation);
        if (started.effortIgnored) notes.push(t(prompt.lang, "tool.effortIgnored", { effort: entry.reasoningEffort, route: `${entry.provider}/${entry.model}` }));
        if (started.presetFallbackReason) {
          log(`advisor preset unavailable, inheriting the parent composition: ${started.presetFallbackReason}`);
          const reason = started.presetFallbackReason.replace(/\s+/g, " ").slice(0, 240);
          notes.push(t(lang, "tool.presetFallback", { reason }));
        }
        const childId = String(started.activation.childId);
        try {
          const { value, abortedBy } = await waitWithTimeout({
            run: started.activation.result,
            observation: () => deps.registry.observation(childId) ?? started.observation,
            policy: { timeoutMs: entry.timeoutMs ?? cfg.limits.defaultTimeoutMs },
            abort: () => void started.activation.dispose().catch(() => {}),
            signal: exec.signal,
            lang: prompt.lang,
          });
          const outcome = settleOutcome({ result: value, observation: deps.registry.observation(childId) ?? started.observation, abortedBy, lang: prompt.lang, silenceMs: entry.timeoutMs ?? cfg.limits.defaultTimeoutMs });
          if (outcome.ok && outcome.truncated) notes.push(t(prompt.lang, "tool.truncatedNote", { label }));
          const usage = usageOf(started.observation, Date.now() - startedAt);
          return { ...outcome, childId, ...(usage ? { usage } : {}) };
        } catch (error) {
          // Caller cancellation is not a failure of this entry.
          if (exec.signal.aborted) cancelled(error);
          // A rejected activation result (infrastructure fault) or a child that
          // never settled: route it through the same classification table so the
          // chain can fall through (model class) or stop with an actionable message.
          const classified = classifySubagentError(error);
          return { ok: false, kind: classified.kind, message: t(prompt.lang, "tool.aborted", { label, message: classified.message }) };
        } finally {
          live.splice(live.indexOf(started.activation), 1);
          // The streamed text was only a fallback for partial output; release it.
          started.observation.text = "";
        }
      };
      const isRun = (r: RunResult): r is AdvisorOutcome & { childId: string; usage?: UsageRecord } => !isRefusal(r);

      try {
        if (args.dual_opinions) {
          const pair = cfg.chain.slice(0, 2);
          if (pair.length === 1) pair.push(pair[0]);
          const results = await Promise.all(pair.map((entry) => runEntry(entry, prompt.text)));
          const sections: string[] = [];
          const models: string[] = [];
          const attempts: AttemptRecord[] = [];
          let anyTruncated = false;
          let usage: UsageRecord | undefined;
          const opinions: OpinionRecord[] = [];
          results.forEach((result, i) => {
            const label = entryName(pair[i]);
            if (!isRefusal(result) && result.ok && result.content.trim()) {
              models.push(`${pair[i].provider}/${pair[i].model}`);
              attempts.push({ label, ok: true });
              opinions.push({ label, ok: true, content: result.content, consultId: result.childId });
              if (result.truncated) anyTruncated = true;
              if (result.usage) {
                const u = result.usage;
                usage = usage
                  ? { inputTokens: usage.inputTokens + u.inputTokens, outputTokens: usage.outputTokens + u.outputTokens, cacheReadTokens: usage.cacheReadTokens + u.cacheReadTokens, cacheWriteTokens: usage.cacheWriteTokens + u.cacheWriteTokens, durationMs: Math.max(usage.durationMs, u.durationMs) }
                  : u;
              }
              sections.push(t(prompt.lang, "tool.dualSection", { label, truncated: result.truncated ? t(prompt.lang, "tool.dualTruncatedMark") : "", content: result.content }));
            } else {
              const reason = isRefusal(result) ? result.message : (result.failure ?? t(prompt.lang, "tool.dualNoContent"));
              attempts.push({ label, ok: false, reason });
              opinions.push({ label, ok: false, content: reason, consultId: isRun(result) ? result.childId : "" });
              sections.push(t(prompt.lang, "tool.dualFailedSection", { label, reason }));
            }
          });
          const okCount = attempts.filter((a) => a.ok).length;
          if (okCount === 0) {
            const hardStop = results.find((r) => isRefusal(r));
            return {
              ...fail(
                t(prompt.lang, "tool.dualAllFailed", {
                  attempts: joinList(prompt.lang, attempts.filter((a) => !a.ok).map((a) => t(prompt.lang, "tool.attemptFailed", { label: a.label, reason: a.reason }))),
                  tail: hardStop && isRefusal(hardStop) ? hardStop.message : t(prompt.lang, "tool.dualProceed"),
                }),
              ),
              consultId: "",
              dual: true,
              attempts,
              notes,
            };
          }
          const failedNote = okCount < attempts.length ? t(prompt.lang, "tool.dualPartialNote") : "";
          const firstChild = results.filter(isRun).find((r) => r.ok)?.childId ?? "";
          // Each half is a normal thread of its own: record its model (so a
          // follow-up can re-check the allowlist) and the parent turn.
          const parentTurn = deps.registry.events?.turnsOf(String(parent.id));
          results.forEach((r, i) => {
            if (isRun(r) && r.ok) deps.registry.record({ childId: r.childId, parentSessionId: String(parent.id), consultId: r.childId, label: ADVISOR_LABEL_PREFIX + "dual", provider: pair[i].provider, model: pair[i].model, dual: true, parentTurn });
          });
          return { advice: sections.join("\n\n———\n\n") + failedNote, model: models.join(" + "), consultId: firstChild, dual: true, truncated: anyTruncated, attempts, notes, parentSessionId: String(parent.id), opinions, mode, ...(prompt.transcript ? { transcript: prompt.transcript } : {}), ...(usage ? { usage } : {}) };
        }

        const attempts: AttemptRecord[] = [];
        for (const entry of cfg.chain) {
          const label = entryName(entry);
          const result = await runEntry(entry, prompt.text);
          if (!isRefusal(result) && result.ok) {
            attempts.push({ label, ok: true });
            // The model could not see that the chain fell through — only the
            // card and the host log knew — so it could not tell the user that
            // their first-choice advisor is down.
            const failedBefore = attempts.filter((a) => !a.ok);
            if (failedBefore.length > 0) {
              notes.push(t(prompt.lang, "tool.fellBack", { failed: joinList(prompt.lang, failedBefore.map((a) => `${a.label}（${(a.reason ?? "").slice(0, 80)}）`)), label }));
            }
            // consult_id IS the winning child's session id: follow-ups address that thread.
            deps.registry.record({ childId: result.childId, parentSessionId: String(parent.id), consultId: result.childId, label: ADVISOR_LABEL_PREFIX + label, provider: entry.provider, model: entry.model });
            return {
              advice: result.content,
              model: `${entry.provider}/${entry.model}`,
              consultId: result.childId,
              dual: false,
              truncated: result.truncated,
              attempts,
              notes,
              parentSessionId: String(parent.id),
              mode,
              ...(prompt.transcript ? { transcript: prompt.transcript } : {}),
              followUpMax: cfg.followup.maxRounds,
              ...(result.usage ? { usage: result.usage } : {}),
            };
          }
          if (isRefusal(result)) {
            // authorization / infrastructure / other: the next entry would hit the same wall.
            attempts.push({ label, ok: false, reason: result.message });
            return { ...fail(result.message), consultId: "", dual: false, attempts, notes };
          }
          attempts.push({ label, ok: false, reason: result.failure });
          log(`advisor: ${label} failed: ${result.failure}`);
        }
        return {
          ...fail(
            t(prompt.lang, "tool.chainFailed", {
              attempts: joinList(prompt.lang, attempts.map((a) => t(prompt.lang, "tool.attemptFailed", { label: a.label, reason: a.reason ?? "" }))),
            }),
          ),
          consultId: "",
          dual: false,
          attempts,
          notes,
        };
      } catch (error) {
        await Promise.allSettled(live.map((a) => a.dispose()));
        cancelled(error);
      } finally {
        // Successful children settle on their own; dispose anything left only on abnormal exits.
        if (exec.signal.aborted) await Promise.allSettled(live.map((a) => a.dispose()));
      }
    },
  });
  // Host-side log lines since the previous consultation ride along on every
  // result (card/diagnostics only; the model never sees them).
  const inner = tool.execute;
  tool.execute = async (args: ToolArgs, exec: ToolRunContext) => {
    const value = await inner(args, exec);
    const lines = deps.hostDiag?.() ?? [];
    return lines.length ? { ...(value as ToolValue), diag: lines } : value;
  };
  return tool;
}

interface BuiltPrompt {
  text: string;
  lang: Lang;
  /** Transcript composition facts for the receipt (inherited mode only). */
  transcript?: TranscriptStats;
}

/** Resolve the call's language from the question, the context and (inherited
 *  mode) the user's latest message, then assemble the advisor prompt. The
 *  transcript's composition goes to the receipt rather than the notes, so the
 *  main model learns what the advisor could see without reading a second copy. */
function buildPrompt(deps: AdvisorDeps, parent: Agent, cfg: AdvisorConfig, mode: "inherited" | "standalone", question: string, context: string | undefined, composition: "lean" | "inherit" = "inherit"): BuiltPrompt {
  if (mode === "standalone") {
    const lang = resolveLanguage(`${question}\n${context ?? ""}`);
    return { lang, text: buildAdvisorPrompt({ mode, lang, composition, advisorPrompt: cfg.advisorPrompt, question, context }) };
  }
  let history: TranscriptMessageLike[] = [];
  try {
    history = parent.session.deriveMessages() as never;
  } catch (error) {
    deps.log?.(`advisor: deriveMessages failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const lang = resolveLanguage(`${lastUserText(history)}\n${question}\n${context ?? ""}`);
  const transcript = buildTranscript(history, {
    maxChars: cfg.limits.transcriptMaxChars,
    perEntryMaxChars: cfg.limits.perEntryMaxChars,
    excludeToolName: TOOL_NAME,
    lang,
  });
  const omittedEntries = Object.entries(transcript.omitted).filter(([, count]) => (count ?? 0) > 0).map(([key, count]) => ({ key, count: count ?? 0 }));
  return {
    lang,
    transcript: {
      kept: transcript.keptCount,
      clipped: transcript.clippedCount,
      dropped: transcript.droppedCount,
      ...(omittedEntries.length ? { omitted: omittedEntries } : {}),
    },
    text: buildAdvisorPrompt({
      mode,
      lang,
      composition,
      advisorPrompt: cfg.advisorPrompt,
      question,
      context,
      transcriptText: transcript.text,
      transcriptDropped: transcript.droppedCount,
      transcriptClipped: transcript.clippedCount,
      transcriptOmitted: summarizeOmitted(transcript.omitted, lang),
    }),
  };
}

function lastUserText(history: readonly TranscriptMessageLike[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message.role !== "user") continue;
    if (message.source?.kind !== undefined && message.source.kind !== "user") continue;
    const text = (message.content ?? [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join(" ");
    if (text.trim()) return text;
  }
  return "";
}

/** Token usage of a finished child from the `usage` records its stream carried (if any). */
function usageOf(observation: { usage?: { requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } } | undefined, durationMs: number): UsageRecord | undefined {
  const usage = observation?.usage;
  if (!usage || usage.requests === 0) return undefined;
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cacheReadTokens, cacheWriteTokens: usage.cacheWriteTokens, durationMs };
}

/** Whether the calling agent is itself an advisor child: its own log's descriptor carries our label prefix. */
function isAdvisorChild(registry: AdvisorRegistry, agent: Agent): boolean {
  const id = String(agent.id);
  const tracked = registry.events?.descriptorOf(id);
  if (tracked !== undefined) return typeof tracked.label === "string" && tracked.label.startsWith(ADVISOR_LABEL_PREFIX);
  const session = agent.session as { snapshotEvents?: () => readonly unknown[] };
  if (typeof session.snapshotEvents !== "function") return false;
  try {
    const descriptor = foldSubagentDescriptor(session.snapshotEvents() as never);
    return typeof descriptor?.label === "string" && descriptor.label.startsWith(ADVISOR_LABEL_PREFIX);
  } catch {
    return false;
  }
}
