import type { Agent } from "@deepseek-ai/dsh-agent";
import type { SessionEvent, SessionId } from "@deepseek-ai/dsh-session";
import { finalAssistantOutput, foldSubagentDescriptor } from "@deepseek-ai/dsh-subagent";
import { ADVISOR_LABEL_PREFIX, type AdvisorRegistry } from "./identify";
import { createdWithFromEvents, threadPolicy } from "./compat";
import type { SessionEventLog } from "./eventlog";
import { contentText, emptyUsage, type ChildObservation } from "./observe";
import { buildFollowUpMessage } from "./preamble";
import { classifySubagentError, settleOutcome, waitWithTimeout, type AbortReason, type AdvisorOutcome, type TimeoutPolicy } from "./result";
import type { Refusal } from "./start";
import { assertRouteAllowed } from "./start";
import type { HostServices } from "./types";
import { t, type Lang } from "../i18n";

/** What the child's own durable log says about the consultation thread. */
export interface ThreadFacts {
  label?: string;
  provider?: string;
  model?: string;
  /** Follow-up rounds already answered (the initial prompt is not one). */
  followUps: number;
  /** Plugin version that created the thread (stamp in the first message); undefined when unstamped. */
  createdWith?: string;
}

type EventLike = { type?: string; data?: unknown };

export function threadFactsFromEvents(events: readonly EventLike[]): ThreadFacts | undefined {
  let descriptor: ReturnType<typeof foldSubagentDescriptor>;
  try {
    descriptor = foldSubagentDescriptor(events as readonly SessionEvent[]);
  } catch {
    return undefined;
  }
  if (!descriptor) return undefined;
  // Count only conversational messages: the host also files its runtime /
  // time snapshots as user-role messages in the child's log, and those are
  // not follow-up rounds (the initial prompt is the first real one).
  const userMessages = events.filter((e) => e.type === "user/message" && isConversational(e)).length;
  return {
    label: descriptor.label,
    provider: "agentProvider" in descriptor ? descriptor.agentProvider : undefined,
    model: "agentModel" in descriptor ? descriptor.agentModel : undefined,
    followUps: Math.max(0, userMessages - 1),
    createdWith: createdWithFromEvents(events as readonly { type?: string; data?: Record<string, unknown> }[]),
  };
}

/** Whether a user-role event is a real conversation message rather than harness context injected into the child. */
function isConversational(event: EventLike): boolean {
  const data = (event.data ?? {}) as { source?: { kind?: string }; message?: { source?: { kind?: string } } };
  const kind = data.source?.kind ?? data.message?.source?.kind;
  return kind === undefined || kind === "user" || kind === "agent-message";
}

interface SessionQueryLike {
  readSession(id: string): Promise<{ events: readonly unknown[] }>;
}

/** The child's log for a live child: the tracker's copy when it is complete, else the deprecated `snapshotEvents()` while it exists. */
function eventsOf(host: HostServices, events: SessionEventLog | undefined, childId: string): { events: readonly EventLike[]; live: boolean } | undefined {
  const live = host.agents.get(childId as SessionId);
  if (!live) return undefined;
  if (events?.has(childId) && events.isComplete(childId)) return { events: events.eventsOf(childId) as readonly EventLike[], live: true };
  const session = live.session as { snapshotEvents?: () => readonly unknown[] };
  if (typeof session.snapshotEvents !== "function") {
    return events?.has(childId) ? { events: events.eventsOf(childId) as readonly EventLike[], live: true } : undefined;
  }
  try {
    return { events: session.snapshotEvents() as readonly EventLike[], live: true };
  } catch {
    return undefined;
  }
}

async function coldEvents(host: HostServices, childId: string): Promise<readonly EventLike[] | undefined> {
  const query = host.optional<SessionQueryLike>("sessionQuery");
  if (!query || typeof query.readSession !== "function") return undefined;
  try {
    const snapshot = await query.readSession(childId);
    return snapshot.events as readonly EventLike[];
  } catch {
    return undefined;
  }
}

export interface FollowupInput {
  parent: Agent;
  signal: AbortSignal;
  consultId: string;
  followUp: string;
  maxRounds: number;
  /** Archive a thread once the main conversation has advanced this many turns since it; 0 disables. */
  maxTurns: number;
  lang?: Lang;
}

export type FollowupBegin =
  | { ok: true; childId: string; round: number; gate: { minEpoch: number; minTurnEnds: number }; fromSeq: number; lang: Lang }
  | Refusal;

/** Validate the thread, count rounds, deliver the follow-up to the existing advisor child. */
export async function beginFollowUp(host: HostServices, registry: AdvisorRegistry, input: FollowupInput): Promise<FollowupBegin> {
  const childId = input.consultId;
  const lang = input.lang ?? "zh";
  const live = eventsOf(host, registry.events, childId);
  const events = live?.events ?? (await coldEvents(host, childId));
  if (!events) return { ok: false, kind: "other", message: t(lang, "followup.notFound") };
  const facts = threadFactsFromEvents(events);
  if (!facts || typeof facts.label !== "string" || !facts.label.startsWith(ADVISOR_LABEL_PREFIX)) {
    return { ok: false, kind: "other", message: t(lang, "followup.foreign") };
  }
  let record = registry.get(childId);
  if (!record) {
    record = registry.record({
      childId,
      parentSessionId: String(input.parent.id),
      consultId: childId,
      label: facts.label,
      provider: facts.provider ?? "",
      model: facts.model ?? "",
    });
  }
  // Lifecycle: an archived thread stays closed, whichever limit archived it.
  if (record.archived) return { ok: false, kind: "other", message: record.archived };
  // Compatibility watermark: a thread created by a plugin version this one
  // no longer follows up is archived (read-only record) with a clear reason;
  // a thread from a NEWER version means the plugin was downgraded.
  const policy = threadPolicy(facts.createdWith);
  if (!policy.ok) {
    const message =
      policy.reason === "below"
        ? t(lang, "followup.belowWatermark", { created: policy.createdWith, current: policy.current, min: policy.min })
        : t(lang, "followup.aheadOfPlugin", { created: policy.createdWith, current: policy.current });
    if (policy.reason === "below") {
      registry.archive(childId, message);
    } else {
      registry.note(`advisor: thread ${childId} was created by plugin ${policy.createdWith}, newer than the running ${policy.current}; follow-up refused`);
    }
    return { ok: false, kind: "other", message };
  }
  registry.note(`advisor: follow-up on thread ${childId} created by plugin ${policy.createdWith}${facts.createdWith ? "" : " (unstamped; pre-watermark thread)"}`);
  // The thread keeps the model it was created with; that model must still be
  // allowed for subagents, or the host would refuse the resume with a
  // misleading error. (Settings may have changed since the consultation.)
  const provider = facts.provider || record.provider;
  const model = facts.model || record.model;
  if (provider && model) {
    const route = assertRouteAllowed(host, input.parent, { provider, model }, lang);
    if (!route.ok) return route;
  }
  const observation = registry.observation(childId);
  const liveAgent = live ? host.agents.get(childId as SessionId) : undefined;
  // A running child would fold the follow-up into its current turn as steering;
  // wait for it to go idle instead (warm follow-ups are rare — the host
  // usually settles an idle child's activation right after its answer).
  if (liveAgent && (liveAgent.status !== "idle" || (observation && observation.turnEnds === 0 && !observation.ended))) {
    return { ok: false, kind: "other", message: t(lang, "followup.busy") };
  }
  // A follow-up already in flight for this thread (delivered, turn not yet
  // read) would otherwise be folded into the same turn as steering and both
  // callers would read the same answer.
  if (record.followUpInFlight) return { ok: false, kind: "other", message: t(lang, "followup.busy") };
  const parentId = String(input.parent.id);
  // Limits archive only from the thread's own session: a forked parent (which
  // the host refuses anyway) must not close the shared thread.
  const ownThread = record.parentSessionId === parentId;
  const round = facts.followUps + 1;
  if (round > input.maxRounds) {
    const message = t(lang, "followup.archivedRounds", { max: input.maxRounds });
    if (ownThread) registry.archive(childId, message);
    return { ok: false, kind: "other", message };
  }
  // Turn-based archiving: once the main conversation has moved on, the thread's
  // context is stale. Only threads created in this host run know their
  // starting turn; older ones are governed by the rounds limit alone.
  if (input.maxTurns > 0 && record.parentTurn !== undefined && ownThread) {
    const elapsed = (registry.events?.turnsOf(parentId) ?? record.parentTurn) - record.parentTurn;
    if (elapsed > input.maxTurns) {
      const message = t(lang, "followup.archivedTurns", { elapsed, max: input.maxTurns });
      registry.archive(childId, message);
      return { ok: false, kind: "other", message };
    }
  }
  const gate =
    live && observation
      ? { minEpoch: record.epoch, minTurnEnds: observation.turnEnds + 1 }
      : { minEpoch: record.epoch + 1, minTurnEnds: 1 };

  record.followUpInFlight = true;
  try {
    await host.subagents.sendMessage(
      input.parent,
      childId as SessionId,
      [{ type: "text", text: buildFollowUpMessage(input.followUp, round, lang) }],
      { signal: input.signal },
    );
  } catch (error) {
    record.followUpInFlight = false;
    const classified = classifySubagentError(error);
    if (classified.code === "UNAUTHORIZED") return { ok: false, kind: "authorization", message: t(lang, "followup.otherTree") };
    return { ok: false, kind: classified.kind, message: t(lang, "followup.sendFailed", { message: classified.message }) };
  }
  return { ok: true, childId, round, gate, fromSeq: events.length, lang };
}

/** Wait for the follow-up turn under the timeout rule and read the child's answer. */
export async function finishFollowUp(
  host: HostServices,
  registry: AdvisorRegistry,
  begin: Extract<FollowupBegin, { ok: true }>,
  policy: TimeoutPolicy,
  parent: Agent,
  signal: AbortSignal,
): Promise<AdvisorOutcome> {
  // Whatever happens (answer, timeout, abort, thrown error), the thread's
  // in-flight mark is released so it can be followed up again.
  try {
    return await finishFollowUpRound(host, registry, begin, policy, parent, signal);
  } finally {
    const record = registry.get(begin.childId);
    if (record) record.followUpInFlight = false;
  }
}

async function finishFollowUpRound(
  host: HostServices,
  registry: AdvisorRegistry,
  begin: Extract<FollowupBegin, { ok: true }>,
  policy: TimeoutPolicy,
  parent: Agent,
  signal: AbortSignal,
): Promise<AdvisorOutcome> {
  const { childId, lang } = begin;
  const turnDone = registry.waitForTurnEnd(childId, begin.gate, signal);
  const interrupt = () => {
    try {
      host.subagents.interrupt(childId as SessionId, { kind: "ancestor", agent: parent });
    } catch {
      // Interruption is best-effort; the bounded settle wait in waitWithTimeout covers a child that ignores it.
    }
  };
  const onAbort = () => interrupt();
  signal.addEventListener("abort", onAbort, { once: true });
  let abortedBy: AbortReason | undefined;
  try {
    abortedBy = (
      await waitWithTimeout({ run: turnDone, observation: () => registry.observation(childId), policy, abort: interrupt, signal, lang })
    ).abortedBy;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  // The child is live again after the turn; read the answer from its own log.
  const observation = registry.observation(childId);
  const live = host.agents.get(childId as SessionId);
  let text = "";
  if (live) {
    try {
      const since = registry.events?.has(childId) ? registry.events.since(childId, begin.fromSeq) : undefined;
      const session = live.session as { snapshotEvents?: () => readonly unknown[] };
      const tail = since && since.length > 0 ? since : session.snapshotEvents ? (session.snapshotEvents().slice(begin.fromSeq) as readonly EventLike[]) : [];
      text = contentText(finalAssistantOutput(tail as never));
    } catch {
      text = "";
    }
  } else if (observation?.endInfo) {
    text = contentText(observation.endInfo.lastAssistantMessage);
  }
  const obs: ChildObservation = observation ?? {
    childId,
    failures: [],
    abortedFailures: [],
    answerTextStarted: false,
    lastAnswerTextAt: 0,
    lastActivityAt: 0,
    toolsPending: 0,
    text,
    toolCalls: 0,
    turnEnds: 0,
    usage: emptyUsage(),
    onTurnEnd: () => () => {},
    ended: true,
    dispose: () => {},
  };
  const outcome = settleOutcome({ observation: obs, abortedBy, lang, silenceMs: policy.timeoutMs });
  // A warm follow-up ends its turn without a `subagent/end` record, so no
  // stop reason exists; a turn that ended on its own with answer text is a
  // success.
  if (!abortedBy && text && !outcome.ok) return { ...outcome, ok: true, content: text, failure: undefined };
  return outcome;
}
