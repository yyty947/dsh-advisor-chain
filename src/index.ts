import { ADVISOR_PRESET_ID, applyAdvisorToolMask, registerAdvisorPreset, type PresetRegistryLike, type RestrictableTools } from "./advisor/preset";
import { SessionEventLog } from "./advisor/eventlog";
import { hostLog, takeRecent } from "./hostlog";
import { setSandboxMode } from "@deepseek-ai/dsh-sandbox-policy";
import { Config, normalizeConfig, type AdvisorConfig } from "./config";
import { detectLanguageStrongly, resolveLanguage, type Lang } from "./i18n";
import { RepeatPressureTracker } from "./pressure";
import { buildSectionText, describeConfigChange, modelRelevantSignature } from "./prompt";
import { createSecondOpinionTool } from "./tool";
import { AdvisorRegistry } from "./advisor/identify";
import type { HostServices, Logger } from "./advisor/types";
import { installLegacyShim } from "./legacy/shim";

export { Config } from "./config";

export const name = "dsh-advisor-chain";

/** `subagents` and `agents` run the advisor; `llm` validates routes and efforts.
 *  Optional services (sandbox policy, model allowlist, session query) are read
 *  through `ctx.get` so a host without them degrades instead of failing. */
export const inject = ["tools", "llm", "subagents", "agents", "systemPrompt"];

interface HostContext {
  fiber: { config: unknown };
  logger?: { (name: string): { info(message: string): void; warn(message: string): void } };
  on(event: string, listener: (...args: unknown[]) => unknown): unknown;
  effect(setup: () => unknown, label?: string): unknown;
  tools: { register: (tool: unknown) => unknown };  systemPrompt?: {
    section: (options: { name: string; order: number; text: (assembly?: { session?: { id?: string } }) => string }) => unknown;
  };
  inject?: (services: string[], callback: (scoped: HostContext & { settings: { configure: (options: { auto: boolean }, fiber: unknown) => unknown } }) => unknown) => unknown;
  get?: (key: string) => unknown;
  subagents: HostServices["subagents"];
  agents: HostServices["agents"];
  llm: HostServices["llm"];
  sandboxPolicy?: { overrideOf(session: unknown): string | undefined };
}

function makeLogger(ctx: HostContext): Logger {
  const named = typeof ctx.logger === "function" ? ctx.logger("dsh-advisor-chain") : undefined;
  // Every line also goes to the plugin's own ring/file (see src/hostlog.ts),
  // which is what the diagnostics report can show.
  return (message) => {
    hostLog(message);
    if (named) named.info(message);
    else console.info(`[dsh-advisor-chain] ${message}`);
  };
}

export function apply(ctx: HostContext, _config: unknown) {
  const liveConfig = () => normalizeConfig(ctx.fiber.config);
  const log = makeLogger(ctx);

  // Inside the advisor preset this instance only masks host-level tools: every
  // global tool (host MCP tools, second_opinion, …) is kept out of the
  // advisor's view, while the preset's own read-only registrations stay.
  if (normalizeConfig(ctx.fiber.config).presetRole) {
    const mask = applyAdvisorToolMask(ctx.tools as unknown as RestrictableTools, (apply) => (ctx.on as (name: string, listener: () => unknown) => unknown)("tools/change", apply) as never);
    ctx.effect(() => () => mask.dispose(), "dsh-advisor-chain: advisor tool mask");
    log(`advisor preset tool mask: denying ${mask.state().denied.length} host-level tools`);
    return;
  }

  // Read-only compatibility for sessions written by versions <= 0.3.9.
  installLegacyShim(undefined, log);

  const pressureTracker = new RepeatPressureTracker();
  const eventLog = new SessionEventLog();
  ctx.on("session/event", (session, event) => {
    const sessionId = (session as { id?: string } | undefined)?.id ?? "";
    eventLog.handleEvent(sessionId, event as Parameters<typeof eventLog.handleEvent>[1]);
    pressureTracker.handleEvent(sessionId, event as Parameters<typeof pressureTracker.handleEvent>[1]);
  });

  const host: HostServices = {
    subagents: ctx.subagents,
    agents: ctx.agents,
    llm: ctx.llm,
    optional: <T>(name: string) => ctx.get?.(name) as T | undefined,
    log,
    on: ((name: string, listener: (payload: never) => void) => ctx.on(name, listener as (...args: unknown[]) => unknown)) as HostServices["on"],
  };
  const registry = new AdvisorRegistry({
    host,
    events: eventLog,
    sandbox: {
      setSandboxMode: (session, mode) => setSandboxMode(session as never, mode),
      overrideOf: (session) => ctx.sandboxPolicy?.overrideOf(session),
    },
    log,
  });
  ctx.effect(() => registry.install(), "dsh-advisor-chain: advisor child watcher");
  ctx.effect(() => ctx.tools.register(createSecondOpinionTool({ host, registry, getConfig: liveConfig, log, hostDiag: takeRecent })), "dsh-advisor-chain: second_opinion tool");

  // The lean advisor composition (read / grep / glob / shell only). Registered
  // best-effort: without the preset service, or when its mount fails, advisor
  // children inherit the parent's composition and each result says so.
  const presets = typeof ctx.get === "function" ? ((ctx.get("agentPresets") as PresetRegistryLike | undefined) ?? undefined) : undefined;
  if (presets) {
    ctx.effect(() => {
      let dispose: (() => Promise<void>) | undefined;
      void registerAdvisorPreset(presets, log).then((d) => {
        dispose = d;
      });
      return () => void dispose?.();
    }, "dsh-advisor-chain: advisor preset");
  } else {
    log("agentPresets service unavailable; advisors will inherit the parent composition");
  }

  const systemPrompt = ctx.systemPrompt ?? (typeof ctx.get === "function" ? (ctx.get("systemPrompt") as HostContext["systemPrompt"]) : undefined);
  if (systemPrompt) {
    // Observability for the hard trigger: log once per streak when it reaches
    // the threshold, so the behavior can be verified without inspecting prompts.
    const loggedStreaks = new Map<string, number>();
    // Per session: the language the section has settled on (a mixed-language
    // message must not flip it), the last model-relevant settings, and the
    // change notes the model has been shown.
    const languageLatch = new Map<string, Lang>();
    const lastConfig = new Map<string, AdvisorConfig>();
    const changeNotes = new Map<string, string[]>();
    ctx.effect(
      () =>
        systemPrompt.section({
          name: "dsh-advisor-chain-boundary",
          order: 151,
          // `session` is the documented field of AssembleContext; the optional
          // `agent` augmentation is not relied upon. The section's language
          // follows the user's latest message: inferred once, then latched per
          // session and switched only by a clearly one-language message.
          text: (assembly) => {
            const cfg = liveConfig();
            // An advisor child must not see the usage boundary of the tool it is forbidden to call.
            if (presets?.presetForSession?.(assembly?.session as never) === ADVISOR_PRESET_ID) return "";
            const sessionId = assembly?.session?.id;
            const pressure = pressureTracker.get(sessionId);
            if (sessionId && pressure && pressure.count >= cfg.trigger.repeatThreshold && loggedStreaks.get(sessionId) !== pressure.count) {
              loggedStreaks.set(sessionId, pressure.count);
              log(`hard trigger engaged: session ${sessionId} has repeated the same question ${pressure.count} times`);
            }
            // Setting changes the model acts on are announced here on the next
            // step, so its memory of earlier results cannot contradict them.
            let changes: string[] = [];
            if (sessionId) {
              const previous = lastConfig.get(sessionId);
              if (previous && modelRelevantSignature(previous) !== modelRelevantSignature(cfg)) {
                const note = describeConfigChange(previous, cfg, latchedLang(sessionId, pressure?.text ?? ""));
                if (note) {
                  changes = [...(changeNotes.get(sessionId) ?? []), note].slice(-3);
                  changeNotes.set(sessionId, changes);
                  log(`settings changed mid-session (${sessionId}): ${note}`);
                }
              }
              lastConfig.set(sessionId, cfg);
              changes = changeNotes.get(sessionId) ?? [];
            }
            const lang = latchedLang(sessionId, pressure?.text ?? "");
            return buildSectionText(cfg, pressure, cfg.trigger.repeatThreshold, lang, changes);
          },
        }),
      "dsh-advisor-chain: system prompt section",
    );
    /** Resolve and latch the section language: a clear message sets it, an ambiguous one keeps it. */
    function latchedLang(sessionId: string | undefined, sample: string): Lang {
      const strong = detectLanguageStrongly(sample);
      if (sessionId && strong) languageLatch.set(sessionId, strong);
      return (sessionId && languageLatch.get(sessionId)) || strong || resolveLanguage(sample);
    }
  }

  // We ship our own settings tab, so opt out of the auto-generated generic
  // form; reads/writes through the settings service stay available.
  if (typeof ctx.inject === "function") {
    ctx.inject(["settings"], (scoped) => {
      const dispose = scoped.settings.configure({ auto: false }, ctx.fiber);
      return () => {
        if (typeof dispose === "function") dispose();
      };
    });
  }
}
