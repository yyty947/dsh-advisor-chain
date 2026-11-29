import { describe, expect, it } from "vitest";
import { PLUGIN_VERSION, compareVersions, createdWithFromEvents, parseVersion, threadPolicy, threadStamp } from "../src/advisor/compat";
import pkg from "../package.json";

const relay = (text: string) => ({ type: "user/message", seq: 1, time: 0, data: { source: { kind: "agent-message", form: "relay" }, content: [{ type: "text", text }] } });

describe("thread compatibility watermark", () => {
  it("embeds the running version from package.json and stamps every task prompt with it", () => {
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(threadStamp("zh")).toMatch(new RegExp(`^\\[dsh-advisor-chain ${PLUGIN_VERSION.replace(/\./g, "\\.")}\\]`));
    expect(threadStamp("en", "1.2.3")).toContain("[dsh-advisor-chain 1.2.3]");
  });

  it("compares versions numerically and sorts malformed ones lowest", () => {
    expect(parseVersion("0.5.10")).toEqual([0, 5, 10]);
    expect(parseVersion("v0.5")).toBeUndefined();
    expect(compareVersions("0.5.10", "0.5.9")).toBeGreaterThan(0);
    expect(compareVersions("0.5.1", "0.5.1")).toBe(0);
    expect(compareVersions("garbage", "0.0.1")).toBeLessThan(0);
  });

  it("reads the creating version from the first conversational message of the child log", () => {
    const events = [
      { type: "subagent/descriptor", data: {} },
      relay("[dsh-advisor-chain 0.5.1] 本咨询由 … 创建\n\n【你是谁】…"),
      { type: "user/message", data: { source: { kind: "runtime-context", form: "snapshot" }, content: [{ type: "text", text: "[dsh-advisor-chain 9.9.9] not the first message" }] } },
      relay("【追问 1】…"),
    ];
    expect(createdWithFromEvents(events as never)).toBe("0.5.1");
    // The form the host actually stores: a relay prefix line, then our stamp (verified against a real child log).
    expect(createdWithFromEvents([relay("Agent lead sent a message: \n[dsh-advisor-chain 0.5.1] 本咨询由 …\n\n【你是谁】…")] as never)).toBe("0.5.1");
    // Unstamped (older) threads: the first message has no marker.
    expect(createdWithFromEvents([relay("【你是谁】…")])).toBeUndefined();
    expect(createdWithFromEvents([relay("Agent lead sent a message: \n【你是谁】…")])).toBeUndefined();
    expect(createdWithFromEvents([])).toBeUndefined();
  });

  it("allows threads at or above the watermark, archives below, refuses ahead (downgrade)", () => {
    expect(threadPolicy("0.5.1", "0.5.1", "0.5.1")).toEqual({ ok: true, createdWith: "0.5.1" });
    expect(threadPolicy(undefined, "0.5.1", "0.5.1")).toEqual({ ok: true, createdWith: "0.5.1" }); // unstamped counts as the introducing version
    expect(threadPolicy("0.6.2", "0.6.3", "0.5.1")).toEqual({ ok: true, createdWith: "0.6.2" });
    expect(threadPolicy("0.4.0", "0.6.0", "0.5.0")).toMatchObject({ ok: false, reason: "below", createdWith: "0.4.0" });
    expect(threadPolicy("0.6.1", "0.6.0", "0.5.0")).toMatchObject({ ok: false, reason: "ahead", createdWith: "0.6.1" });
  });
});
