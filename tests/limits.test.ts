import { describe, expect, it } from "vitest";
import { BOUNDS, clampInt } from "../src/limits";
import { normalizeConfig } from "../src/config";

describe("settings bounds", () => {
  it("clamp an absent or malformed value to the default and a stray one into range", () => {
    expect(clampInt(undefined, BOUNDS.followup.maxRounds)).toBe(8);
    expect(clampInt("x", BOUNDS.followup.maxRounds)).toBe(8);
    expect(clampInt(99, BOUNDS.followup.maxRounds)).toBe(20);
    expect(clampInt(0, BOUNDS.followup.maxRounds)).toBe(1);
    expect(clampInt(4.6, BOUNDS.followup.maxRounds)).toBe(5);
    expect(clampInt(0, BOUNDS.followup.maxTurns)).toBe(0); // 0 is a legal value (never archive by turns)
  });

  it("the normalizer uses the same bounds as the settings page", () => {
    const cfg = normalizeConfig({ followup: { maxRounds: 999, maxTurns: -5 }, trigger: { repeatThreshold: 0 }, limits: { defaultTimeoutMs: 1, transcriptMaxChars: 10, perEntryMaxChars: 1 } });
    expect(cfg.followup).toEqual({ maxRounds: BOUNDS.followup.maxRounds.max, maxTurns: BOUNDS.followup.maxTurns.min });
    expect(cfg.trigger.repeatThreshold).toBe(BOUNDS.trigger.repeatThreshold.min);
    expect(cfg.limits).toEqual({ defaultTimeoutMs: BOUNDS.limits.defaultTimeoutMs.min, transcriptMaxChars: BOUNDS.limits.transcriptMaxChars.min, perEntryMaxChars: BOUNDS.limits.perEntryMaxChars.min });
  });
});
