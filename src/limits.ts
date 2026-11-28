/**
 * Settings bounds, declared once.
 *
 * The schema (config.ts), the normalizer's clamps (config.ts) and the settings
 * page's number inputs (client.ts) all draw on these; a bound changed here is
 * changed everywhere. Pure constants: the browser bundle imports this module,
 * so it must not pull in schemastery or any host package.
 */

export const BOUNDS = {
  followup: {
    maxRounds: { min: 1, max: 20, default: 8 },
    maxTurns: { min: 0, max: 200, default: 10 },
  },
  limits: {
    defaultTimeoutMs: { min: 1000, max: 600_000, default: 300_000 },
    transcriptMaxChars: { min: 2000, max: 400_000, default: 120_000 },
    perEntryMaxChars: { min: 200, max: 20_000, default: 4000 },
  },
  trigger: {
    repeatThreshold: { min: 2, max: 10, default: 3 },
  },
  /** Per-entry overrides in the chain. */
  entry: {
    timeoutMs: { min: 1000, max: 600_000, default: 0 }, // 0 = unset, fall back to limits.defaultTimeoutMs
    maxTokens: { min: 1, max: 1_000_000, default: 0 }, // 0 = unset, model default
  },
} as const;

export type Bound = { readonly min: number; readonly max: number; readonly default: number };

/** Clamp an optional user value into a bound, falling back to the default when absent or not a number. */
export function clampInt(value: unknown, bound: Bound): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : bound.default;
  return Math.min(bound.max, Math.max(bound.min, n));
}
