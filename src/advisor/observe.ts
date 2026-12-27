import type { Agent } from "@deepseek-ai/dsh-agent";
import type { LlmFailure } from "@deepseek-ai/dsh-llm";
import type { SubagentRunEndInfo } from "@deepseek-ai/dsh-subagent";

/**
 * Live observation of one advisor child over one activation epoch.
 *
 * Local subagent results carry no failure diagnostic, so the real reasons are
 * collected from the child's own `agent/request-finish` events (the `error`
 * attempts). The timeout
 * rule needs to know whether the child is still DOING anything — any stream
 * frame (reasoning, text, tool-call deltas, usage, block boundaries) or a
 * tool result counts as activity, and a tool call in flight counts too —
 * because models differ in how long they reason before the first answer
 * token, and only silence is evidence of a stuck stream.
 */
export interface ChildObservation {
  readonly childId: string;
  /** Normalized provider failures raised by the child's model requests (`error` attempts). */
  readonly failures: LlmFailure[];
  /**
   * Failures of `aborted` attempts, kept apart: the host files `aborted` for
   * our own timeout signal, a parent cancel, a user stop and an adapter-thrown
   * `ABORTED` alike, so only the outcome — which knows whether WE aborted —
   * can tell which of them explains the run.
   */
  readonly abortedFailures: LlmFailure[];
  /** Answer text has been emitted in the child's current step (reset by a tool call). */
  answerTextStarted: boolean;
  /** Timestamp of the last answer text delta; 0 until the first one. */
  lastAnswerTextAt: number;
  /** Timestamp of the last stream frame or tool result; 0 until the first one. Drives the silence rule. */
  lastActivityAt: number;
  /** Tool calls whose result has not been seen yet; a call in flight is activity even though the stream is quiet. */
  toolsPending: number;
  /** Accumulated answer text of the current step, for partial output on abort. */
  text: string;
  /** Number of tool-call streams the child started in this epoch. */
  toolCalls: number;
  /** `turn/end` events seen on the child's session since this observation attached. */
  turnEnds: number;
  /** Data of the most recent `turn/end`, for diagnostics. */
  lastTurnEnd?: unknown;
  /** Token usage summed over the model requests of this epoch (`usage` stream chunks). */
  usage: UsageTotals;
  /** Subscribe to `turn/end` on this child's session; returns an unsubscriber. */
  onTurnEnd(listener: () => void): () => void;
  ended: boolean;
  endInfo?: SubagentRunEndInfo;
  dispose(): void;
}

/** Sum of the `TokenUsage` records the child's model requests reported.
 *  `inputTokens` is uncached input only; cache reads/writes are separate. */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  /** Model requests that reported usage. */
  requests: number;
}

export function emptyUsage(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, requests: 0 };
}

function addUsage(total: UsageTotals, usage: { inputTokens?: unknown; outputTokens?: unknown; cacheReadTokens?: unknown; cacheWriteTokens?: unknown; reasoningTokens?: unknown }): void {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  total.inputTokens += num(usage.inputTokens);
  total.outputTokens += num(usage.outputTokens);
  total.cacheReadTokens += num(usage.cacheReadTokens);
  total.cacheWriteTokens += num(usage.cacheWriteTokens);
  total.reasoningTokens += num(usage.reasoningTokens);
  total.requests += 1;
}

/** Partial text is only a fallback when the settled result carries none. */
const TEXT_CAP = 64 * 1024;

type ListenerContext = { on(name: string, listener: (...args: never[]) => unknown): () => unknown };

export function attachObservation(child: Agent, now: () => number = Date.now): ChildObservation {
  const obs: ChildObservation = {
    childId: String(child.id),
    failures: [],
    abortedFailures: [],
    answerTextStarted: false,
    lastAnswerTextAt: 0,
    lastActivityAt: 0,
    toolsPending: 0,
    text: "",
    toolCalls: 0,
    turnEnds: 0,
    usage: emptyUsage(),
    onTurnEnd: (listener) => {
      turnEndListeners.push(listener);
      return () => {
        const i = turnEndListeners.indexOf(listener);
        if (i >= 0) turnEndListeners.splice(i, 1);
      };
    },
    ended: false,
    dispose: () => {},
  };
  const turnEndListeners: Array<() => void> = [];
  const ctx = (child as unknown as { ctx: ListenerContext }).ctx;
  const disposers: Array<() => void> = [];
  const listen = (name: string, listener: (...args: never[]) => unknown) => {
    const off = ctx.on(name, listener);
    disposers.push(() => void off());
  };

  // `agent/request-finish` (after 0.3.0-rc.4; it replaced `agent/request-error`,
  // which ran for failed attempts only) is a WATERFALL dispatched after EVERY
  // model-request attempt: a listener that does not call `next()` vetoes the
  // rest of the chain (the retry plugin relies on it). Delegate first, then
  // record the failure only when the settled action is terminal — a failure
  // that some listener recovered from is not a reason. A finished attempt
  // carries no failure; `error` and `aborted` ones do, and go to separate lists.
  listen("agent/request-finish", (payload: unknown, next: () => Promise<unknown>) => {
    const p = payload as { agent?: Agent; reason?: { kind?: string; failure?: LlmFailure } };
    const mine = !p.agent || p.agent === child;
    const kind = p.reason?.kind;
    const failure = kind === "error" || kind === "aborted" ? p.reason?.failure : undefined;
    return Promise.resolve(next()).then(
      (action) => {
        if (mine && failure && action === undefined) {
          if (kind === "error") obs.failures.push(failure);
          else obs.abortedFailures.push(failure);
        }
        return action;
      },
      (error) => {
        throw error;
      },
    );
  });
  listen("agent/assistant-stream", (payload) => {
    const p = payload as { agent?: Agent; frame?: { type?: string; chunk?: { type?: string; text?: string; blockType?: string; block?: { type?: string } } } };
    if (p.agent && p.agent !== child) return;
    const frame = p.frame;
    if (!frame || frame.type !== "chunk" || !frame.chunk) return;
    // Every frame is proof of life for the silence rule.
    obs.lastActivityAt = now();
    if (frame.chunk.type === "block-start") {
      // A new step begins: every tool call of the previous step has completed
      // (its results preceded this step), so a result we never saw cannot linger.
      obs.toolsPending = 0;
    } else if (frame.chunk.type === "block-end" && frame.chunk.block?.type === "tool-call") {
      obs.toolsPending += 1;
    } else if (frame.chunk.type === "usage") {
      addUsage(obs.usage, (frame.chunk as { usage?: Parameters<typeof addUsage>[1] }).usage ?? {});
    } else if (frame.chunk.type === "text-delta" && typeof frame.chunk.text === "string") {
      obs.answerTextStarted = true;
      obs.lastAnswerTextAt = now();
      if (obs.text.length < TEXT_CAP) obs.text += frame.chunk.text;
    } else if (frame.chunk.type === "tool-call-delta") {
      obs.toolCalls += 1;
      // A tool call ends the current answer: only later text counts again.
      obs.answerTextStarted = false;
      obs.lastAnswerTextAt = 0;
    }
  });
  // A tool result ends the "call in flight" state. (Scoped dispatch: this
  // listener sits in the child's scope, so it sees the child's calls only.)
  listen("tools/result", () => {
    obs.toolsPending = Math.max(0, obs.toolsPending - 1);
    obs.lastActivityAt = now();
  });

  // `session/event` is the two-argument host event (session, event); it is the
  // completion signal shared by warm follow-ups (same activation epoch) and
  // cold resumes (new `subagent/start` epoch), so it is registered directly.
  const offSession = ctx.on("session/event", (session: unknown, event: { type?: string; data?: unknown }) => {    if (session !== child.session || event?.type !== "turn/end") return;
    obs.turnEnds += 1;
    obs.lastTurnEnd = event.data;
    obs.answerTextStarted = false;
    for (const listener of [...turnEndListeners]) listener();
  });
  disposers.push(() => void offSession());

  obs.dispose = () => {
    for (const off of disposers.splice(0)) off();
  };
  return obs;
}

/** Text of a subagent's final output blocks. */
export function contentText(blocks: readonly unknown[] | undefined): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((b) => (b as { type?: string; text?: string })?.type === "text" && typeof (b as { text?: string }).text === "string" ? (b as { text: string }).text : "")
    .join("")
    .trim();
}
