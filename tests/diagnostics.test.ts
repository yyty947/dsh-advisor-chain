import { describe, expect, it } from "vitest";
import { buildDiagnosticsMarkdown, clearRecords, diagnosticsEventDefinition, listRecords, PLUGIN_VERSION } from "../src/client/diagnostics";
import pkg from "../package.json";

const labels = {
  title: "Report", generated: "Generated", pluginVersion: "Plugin", uiLanguage: "UI", providers: "Providers", allowlist: "Allowlist", allowlistState: "on", settingsRevision: "Revision", settings: "Settings", mode: "trigger", contextMode: "default mode", composition: "composition", chain: "chain", records: "Consultations", noRecords: "none", call: "call_id", status: "status", running: "running", done: "done", failed: "failed", model: "advisor", followUp: "follow-up", dual: "dual", truncated: "truncated", question: "question", context: "context", followUpText: "follow-up", answer: "answer", usage: "usage", transcript: "transcript", attempts: "attempts", notes: "notes", omitted: "omitted", textOmitted: "{count} chars (omitted)", modeInherited: "inherited", modeStandalone: "blind", modeThread: "follow-up thread", thread: "continues", hostLog: "host log",
};

const env = {
  uiLanguage: "zh", providerCount: 2, allowlist: { present: true, enabled: true, routes: 2 }, settingsRevision: 7,
  config: { enabled: true, mode: "auto", contextMode: "inherited", composition: "lean", maxRounds: 8, maxTurns: 10, limits: { defaultTimeoutMs: 300000, transcriptMaxChars: 120000, perEntryMaxChars: 4000 }, repeatThreshold: 3, chain: ["a/1", "b/2"] },
};

describe("diagnostics collection", () => {
  it("records each second_opinion call and enriches it from the result's meta", () => {
    clearRecords();
    const call = { type: "tool/call", time: 1000, data: { turn: 3, callId: "c1", name: "second_opinion", arguments: JSON.stringify({ question: "q?", mode: "standalone" }) } };
    expect(diagnosticsEventDefinition.match(call)).toEqual({ id: "c1", role: "start" });
    diagnosticsEventDefinition.start({}, { event: call });
    expect(listRecords()).toMatchObject([{ callId: "c1", time: 1000, turn: 3, status: "running", args: { question: "q?", mode: "standalone" }, answerChars: 0 }]);
    const result = { type: "tool/result", time: 2000, data: { message: { toolCallId: "c1", content: [{ type: "text", text: "advice" }] }, meta: { model: "p/m", mode: "standalone", attempts: [{ label: "p/m", ok: true }], usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0, durationMs: 1500 }, transcript: { kept: 4, clipped: 1, dropped: 0, omitted: [{ key: "skills", count: 1 }] } } } };
    expect(diagnosticsEventDefinition.match(result)).toEqual({ id: "c1", role: "update" });
    diagnosticsEventDefinition.update({}, { event: result });
    expect(listRecords()[0]).toMatchObject({ status: "done", model: "p/m", answerChars: 6, usage: { inputTokens: 10 }, transcript: { kept: 4, clipped: 1 } });
    // A result for an unknown call is ignored; other tools never match.
    expect(diagnosticsEventDefinition.match({ type: "tool/call", data: { callId: "x", name: "read" } })).toBeNull();
    expect(diagnosticsEventDefinition.match({ type: "tool/result", data: { message: { toolCallId: "nope" } } })).toBeNull();
  });

  it("marks a failed call from isError or an all-failed attempt list", () => {
    clearRecords();
    diagnosticsEventDefinition.start({}, { event: { type: "tool/call", time: 1, data: { callId: "f1", name: "second_opinion", arguments: "{}" } } });
    diagnosticsEventDefinition.update({}, { event: { type: "tool/result", time: 2, data: { message: { toolCallId: "f1", content: [{ type: "text", text: "顾问链全部调用失败" }] }, meta: { attempts: [{ label: "a", ok: false }] } } } });
    expect(listRecords()[0]).toMatchObject({ status: "failed", error: "顾问链全部调用失败" });
  });

  it("renders a Markdown report with the environment and every record, newest first", () => {
    clearRecords();
    diagnosticsEventDefinition.start({}, { event: { type: "tool/call", time: 1, data: { callId: "old", name: "second_opinion", arguments: JSON.stringify({ question: "first" }) } } });
    diagnosticsEventDefinition.start({}, { event: { type: "tool/call", time: 2, data: { callId: "new", name: "second_opinion", arguments: JSON.stringify({ question: "second" }) } } });
    const md = buildDiagnosticsMarkdown(env, labels, { includeText: true }, 5000);
    expect(md).toContain(`- Plugin: ${PLUGIN_VERSION}`);
    expect(PLUGIN_VERSION).toBe(pkg.version);
    expect(md).toContain("- chain: a/1 → b/2");
    expect(md.indexOf("second")).toBeLessThan(md.indexOf("first"));
    expect(md).toContain("## Consultations");
    clearRecords();
    expect(buildDiagnosticsMarkdown(env, labels, { includeText: true }, 5000)).toContain("none");
  });
});
