import Schema from "@deepseek-ai/schemastery";
import { BOUNDS, clampInt } from "./limits";

/**
 * Chain-level advisor persona, edited by the user. The default persona lives
 * in `src/i18n.ts` and is chosen per call by language; an empty value here
 * means "use the default" (older installs that never saved a prompt).
 */

/**
 * One entry of the advisor fallback chain, tried in order.
 *
 * `reasoningEffort` is deliberately a free string: stored configs from earlier
 * releases carry literal ids that may or may not be declared by the model, and
 * a closed union here would make those configs fail validation at load time —
 * which would keep the legacy shim from running and leave old sessions
 * unopenable. The tool validates the id against the live model at call time.
 */
export const ChainEntryConfig = Schema.object({
  label: Schema.string().description("显示名称（卡片与设置页用）；留空则显示 provider/model。"),
  provider: Schema.string().required().description("DSH provider 路由 key，例如 deepseek-official。"),
  model: Schema.string().required().description("该路由下的模型 id。"),
  reasoningEffort: Schema.string().description("推理档位 id；模型未声明该档位时忽略并沿用模型默认。"),
  maxTokens: Schema.number().min(BOUNDS.entry.maxTokens.min).max(BOUNDS.entry.maxTokens.max).description("单次回答的 maxTokens 上限；不设置则用模型默认。"),
  timeoutMs: Schema.number().min(BOUNDS.entry.timeoutMs.min).max(BOUNDS.entry.timeoutMs.max).description("该条目的静默超时毫秒数（连续无任何输出多久才中止）；不设置则用 limits.defaultTimeoutMs。"),
});

export const FollowupConfig = Schema.object({
  /** Hard cap on follow-up rounds per consultation thread. */
  maxRounds: Schema.natural().min(BOUNDS.followup.maxRounds.min).max(BOUNDS.followup.maxRounds.max).default(BOUNDS.followup.maxRounds.default).description("每个咨询线程最多可追问多少轮。"),
  /** A thread is archived once the main conversation has started this many turns since the consultation; 0 never archives by turns. */
  maxTurns: Schema.natural().min(BOUNDS.followup.maxTurns.min).max(BOUNDS.followup.maxTurns.max).default(BOUNDS.followup.maxTurns.default).description("主对话自咨询以来推进多少轮后，该顾问线程归档、不再可追问；0 表示不按轮数归档。"),
});

export const TriggerConfig = Schema.object({
  /** Hard trigger: after the same user text repeats this many times, the
   *  system-prompt section escalates to a mandatory-consult instruction. */
  repeatThreshold: Schema.natural().min(BOUNDS.trigger.repeatThreshold.min).max(BOUNDS.trigger.repeatThreshold.max).default(BOUNDS.trigger.repeatThreshold.default).description("同一用户问题重复出现多少次后，强制提醒主模型咨询顾问。"),
});

export const LimitsConfig = Schema.object({
  defaultTimeoutMs: Schema.number().min(BOUNDS.limits.defaultTimeoutMs.min).max(BOUNDS.limits.defaultTimeoutMs.max).default(BOUNDS.limits.defaultTimeoutMs.default).description("链上条目未单独配置时的默认静默超时（毫秒）：顾问连续这么久没有任何输出（推理、正文、工具调用都算输出）才中止。"),
  transcriptMaxChars: Schema.natural().min(BOUNDS.limits.transcriptMaxChars.min).max(BOUNDS.limits.transcriptMaxChars.max).default(BOUNDS.limits.transcriptMaxChars.default).description("发送给顾问的对话抄本字符预算；超出时保留最新部分并标注省略。"),
  perEntryMaxChars: Schema.natural().min(BOUNDS.limits.perEntryMaxChars.min).max(BOUNDS.limits.perEntryMaxChars.max).default(BOUNDS.limits.perEntryMaxChars.default).description("抄本中单条消息（含工具结果）的最大字符数。"),
});

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile(),
  mode: Schema.union([Schema.const("auto"), Schema.const("manual")]).default("auto").volatile().description("auto：主模型按提示规则自主咨询；manual：仅用户明确要求时咨询。"),
  contextMode: Schema.union([Schema.const("inherited"), Schema.const("standalone")]).default("inherited").volatile().description("默认咨询模式：inherited 顾问获得会话抄本；standalone 盲审，顾问只看问题与补充背景。可被工具的 mode 参数按次覆盖。"),
  advisorPrompt: Schema.string().default("").volatile().description("顾问的回答要求（整条链共用）；留空则按语言使用内置默认。"),
  advisorComposition: Schema.union([Schema.const("lean"), Schema.const("inherit")]).default("lean").volatile().description("顾问子代理的组成：lean 挂载精简的只读工具集（read / grep / glob / 只读命令），输入更小；inherit 继承主对话的全部工具与提示。精简组成不可用时自动回退为 inherit。"),
  /** True when this instance is mounted inside the advisor preset (see `src/advisor/preset.ts`): it then only applies the tool allow-list. */
  presetRole: Schema.boolean().default(false),
  chain: Schema.array(ChainEntryConfig).default([]).volatile().description("顾问模型链，按顺序尝试；前面的失败时顺延到下一个。"),
  followup: FollowupConfig.volatile(),
  /** Set once the user dismissed the one-time legacy-sessions banner. */
  legacyNoticeDismissed: Schema.boolean().default(false).volatile(),
  trigger: TriggerConfig.volatile(),
  limits: LimitsConfig.volatile(),
});

export type ChainEntry = {
  label?: string;
  provider: string;
  model: string;
  reasoningEffort?: string;
  maxTokens?: number;
  timeoutMs?: number;
};

export type AdvisorConfig = {
  enabled: boolean;
  mode: "auto" | "manual";
  /** Default consultation mode; overridable per call via the tool's mode param. */
  contextMode: "inherited" | "standalone";
  /** User-edited answer requirements for the advisor; empty = built-in default by language. */
  advisorPrompt: string;
  /** Advisor subagent composition: the lean read-only preset, or the parent's full composition. */
  advisorComposition: "lean" | "inherit";
  /** This instance sits inside the advisor preset and only applies the tool allow-list. */
  presetRole: boolean;
  chain: ChainEntry[];
  followup: { maxRounds: number; maxTurns: number };
  legacyNoticeDismissed: boolean;
  trigger: { repeatThreshold: number };
  limits: { defaultTimeoutMs: number; transcriptMaxChars: number; perEntryMaxChars: number };
};

/** Read through schemastery volatile observables so live settings edits apply
 *  without a plugin restart. Plain values pass through unchanged. */
export function unwrapVolatile(value: unknown): unknown {
  if (value && typeof value === "object" && "get" in value && typeof (value as { get: unknown }).get === "function") {
    return unwrapVolatile((value as { get: () => unknown }).get());
  }
  if (Array.isArray(value)) return value.map(unwrapVolatile);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, unwrapVolatile(v)]));
  }
  return value;
}

/** Best-effort live config snapshot; falls back to schema defaults when a
 *  field is missing so callers never see undefined sub-objects. Tolerates
 *  configs written by earlier releases (unknown keys ignored, effort ids
 *  kept verbatim). */
export function normalizeConfig(raw: unknown): AdvisorConfig {
  const cfg = (unwrapVolatile(raw) ?? {}) as Partial<AdvisorConfig> & Record<string, unknown>;
  return {
    enabled: cfg.enabled !== false,
    mode: cfg.mode === "manual" ? "manual" : "auto",
    contextMode: cfg.contextMode === "standalone" ? "standalone" : "inherited",
    advisorPrompt: typeof cfg.advisorPrompt === "string" ? cfg.advisorPrompt.trim() : "",
    advisorComposition: cfg.advisorComposition === "inherit" ? "inherit" : "lean",
    presetRole: cfg.presetRole === true,
    chain: Array.isArray(cfg.chain)
      ? cfg.chain
          .filter((e): e is ChainEntry & Record<string, unknown> => !!e && typeof e === "object" && typeof (e as ChainEntry).provider === "string" && (e as ChainEntry).provider.length > 0 && typeof (e as ChainEntry).model === "string" && (e as ChainEntry).model.length > 0)
          // Rebuild each entry from the known fields only: keys written by
          // earlier releases (temperature, …) are dropped here rather than
          // carried into the new engine.
          .map((e) => ({
            ...(typeof e.label === "string" && e.label.trim() ? { label: e.label } : {}),
            provider: e.provider,
            model: e.model,
            ...(typeof e.reasoningEffort === "string" && e.reasoningEffort.trim() ? { reasoningEffort: e.reasoningEffort } : {}),
            ...(typeof e.maxTokens === "number" ? { maxTokens: e.maxTokens } : {}),
            ...(typeof e.timeoutMs === "number" ? { timeoutMs: e.timeoutMs } : {}),
          }))
      : [],
    followup: { maxRounds: clampInt(cfg.followup?.maxRounds, BOUNDS.followup.maxRounds), maxTurns: clampInt(cfg.followup?.maxTurns, BOUNDS.followup.maxTurns) },
    legacyNoticeDismissed: cfg.legacyNoticeDismissed === true,
    trigger: { repeatThreshold: clampInt(cfg.trigger?.repeatThreshold, BOUNDS.trigger.repeatThreshold) },
    limits: {
      defaultTimeoutMs: clampInt(cfg.limits?.defaultTimeoutMs, BOUNDS.limits.defaultTimeoutMs),
      transcriptMaxChars: clampInt(cfg.limits?.transcriptMaxChars, BOUNDS.limits.transcriptMaxChars),
      perEntryMaxChars: clampInt(cfg.limits?.perEntryMaxChars, BOUNDS.limits.perEntryMaxChars),
    },
  };
}
