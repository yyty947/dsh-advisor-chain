import type { AdvisorConfig } from "./config";
import { joinList, t, type HostKey, type Lang } from "./i18n";
import type { RepeatPressure } from "./pressure";

/**
 * The system-prompt section that teaches the main model when and how to call
 * second_opinion. Concise by design: it is injected into every model step.
 *
 * DSH adaptation notes: the advisor is a read-only subagent that receives a
 * bounded transcript of this conversation (or nothing, in blind mode), so the
 * instructions tell the model NOT to restate background but to point the
 * advisor at files and to supply out-of-transcript facts in `context`.
 *
 * `changes` lists the model-relevant setting changes made during this
 * conversation (see `describeConfigChange`), newest last: the model's memory
 * of earlier results would otherwise contradict the current settings.
 */
export function buildSectionText(config: AdvisorConfig, pressure: RepeatPressure | undefined, threshold: number, lang: Lang = "zh", changes: readonly string[] = []): string {
  if (!config.enabled || config.chain.length === 0) return "";
  const lines: string[] = [t(lang, "prompt.header")];
  if (config.mode === "manual") {
    lines.push(t(lang, "prompt.manual"));
  } else {
    lines.push(
      t(lang, "prompt.autoIntro"),
      t(lang, "prompt.rule1"),
      t(lang, "prompt.rule2"),
      t(lang, "prompt.rule3"),
      t(lang, "prompt.rule4"),
      t(lang, "prompt.rule5"),
    );
    if (pressure && pressure.count >= threshold) {
      lines.push("", t(lang, "prompt.forced", { count: pressure.count }));
    } else if (pressure && pressure.count > 1) {
      lines.push("", t(lang, "prompt.reminder", { count: pressure.count }));
    }
  }
  for (const change of changes.slice(-3)) lines.push("", t(lang, "prompt.changed", { summary: change }));
  return lines.join("\n");
}

const MODE_KEYS: Record<string, HostKey> = { auto: "change.valueAuto", manual: "change.valueManual", inherited: "change.valueInherited", standalone: "change.valueStandalone" };

function valueLabel(lang: Lang, key: HostKey, value: string): string {
  return t(lang, key, { from: "", to: value }).split("→").pop() ?? value;
}

/**
 * The settings that change how the model should call the tool, as a string
 * the section builder can compare between steps. Everything else (language,
 * budgets, composition, timeouts) is invisible to the model and left out on
 * purpose, so a change note never mentions something the model cannot act on.
 */
export function modelRelevantSignature(config: AdvisorConfig): string {
  return JSON.stringify({
    mode: config.mode,
    contextMode: config.contextMode,
    maxRounds: config.followup.maxRounds,
    maxTurns: config.followup.maxTurns,
    chain: config.chain.map((e) => `${e.provider}/${e.model}`),
  });
}

/** One-line description of what changed between two configurations; undefined when nothing model-relevant did. */
export function describeConfigChange(previous: AdvisorConfig, next: AdvisorConfig, lang: Lang): string | undefined {
  const parts: string[] = [];
  if (previous.mode !== next.mode) parts.push(t(lang, "change.mode", { from: valueLabel(lang, MODE_KEYS[previous.mode], previous.mode), to: valueLabel(lang, MODE_KEYS[next.mode], next.mode) }));
  if (previous.contextMode !== next.contextMode) parts.push(t(lang, "change.contextMode", { from: valueLabel(lang, MODE_KEYS[previous.contextMode], previous.contextMode), to: valueLabel(lang, MODE_KEYS[next.contextMode], next.contextMode) }));
  if (previous.followup.maxRounds !== next.followup.maxRounds) parts.push(t(lang, "change.maxRounds", { from: previous.followup.maxRounds, to: next.followup.maxRounds }));
  if (previous.followup.maxTurns !== next.followup.maxTurns) parts.push(t(lang, "change.maxTurns", { from: previous.followup.maxTurns === 0 ? t(lang, "change.never") : previous.followup.maxTurns, to: next.followup.maxTurns === 0 ? t(lang, "change.never") : next.followup.maxTurns }));
  const before = previous.chain.map((e) => `${e.provider}/${e.model}`).join(" → ");
  const after = next.chain.map((e) => `${e.provider}/${e.model}`).join(" → ");
  // Each chain is set apart: the arrow between two entries must not read as
  // one long chain ("a → b→c" was mistaken for a three-entry chain).
  if (before !== after) parts.push(t(lang, "change.chain", { from: before || t(lang, "change.emptyChain"), to: after || t(lang, "change.emptyChain") }));
  return parts.length ? joinList(lang, parts) : undefined;
}
