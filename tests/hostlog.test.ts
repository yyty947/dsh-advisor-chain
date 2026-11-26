import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// The host log writes a real file under DSH_HOME; point it at a scratch dir so
// test runs never pollute the maintainer's own log.
beforeAll(() => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), "dsh-advisor-hostlog-"));
});
import { linesAfter, resetHostLogForTests, takeRecent } from "../src/hostlog";
import { buildDiagnosticsMarkdown, clearRecords, diagnosticsEventDefinition, listRecords } from "../src/client/diagnostics";

const labels = {
  title: "Report", generated: "Generated", pluginVersion: "Plugin", uiLanguage: "UI", providers: "Providers", allowlist: "Allowlist", allowlistState: "on", settingsRevision: "Revision", settings: "Settings", mode: "trigger", contextMode: "default mode", composition: "composition", chain: "chain", records: "Consultations", noRecords: "none", call: "call_id", status: "status", running: "running", done: "done", failed: "failed", model: "advisor", followUp: "follow-up", dual: "dual", truncated: "truncated", question: "question", context: "context", followUpText: "follow-up", answer: "answer", usage: "usage", transcript: "transcript", attempts: "attempts", notes: "notes", omitted: "omitted", textOmitted: "{count} chars (omitted)", modeInherited: "inherited", modeStandalone: "blind", modeThread: "follow-up thread", thread: "continues", hostLog: "host log",
};
const env = { uiLanguage: "zh", providerCount: 1, allowlist: { present: true, enabled: true, routes: 1 }, settingsRevision: 0, config: { enabled: true, mode: "auto", contextMode: "inherited", composition: "lean", maxRounds: 8, maxTurns: 10, limits: { defaultTimeoutMs: 1, transcriptMaxChars: 1, perEntryMaxChars: 1 }, repeatThreshold: 3, chain: ["p/m"] } };

describe("host log", () => {
  it("keeps a ring, hands out only lines since the previous take, and bounds each take", () => {
    resetHostLogForTests();
    hostLogLine("a");
    hostLogLine("b");
    expect(takeRecent()).toEqual([expect.stringContaining("] a"), expect.stringContaining("] b")]);
    expect(takeRecent()).toEqual([]);
    for (let i = 0; i < 40; i++) hostLogLine(`line ${i}`);
    const recent = takeRecent(10);
    expect(recent).toHaveLength(10);
    expect(recent.at(-1)).toContain("line 39");
    expect(linesAfter(0).length).toBe(42);
  });
});

import { hostLog } from "../src/hostlog";
function hostLogLine(message: string) { return hostLog(message); }

describe("report privacy", () => {
  it("omits the user's text by default and includes it only on opt-in; links a follow-up to its consultation", () => {
    clearRecords();
    diagnosticsEventDefinition.start({}, { event: { type: "tool/call", time: 1000, data: { callId: "c1", name: "second_opinion", arguments: JSON.stringify({ question: "SECRET QUESTION", context: "SECRET CONTEXT" }) } } });
    diagnosticsEventDefinition.update({}, { event: { type: "tool/result", time: 1500, data: { message: { toolCallId: "c1", content: [{ type: "text", text: "ok" }] }, meta: { model: "p/m", mode: "standalone", opinions: [{ consultId: "t2" }] } } } });
    diagnosticsEventDefinition.start({}, { event: { type: "tool/call", time: 2000, data: { callId: "c2", name: "second_opinion", arguments: JSON.stringify({ consult_id: "t2", follow_up: "SECRET FOLLOW-UP" }) } } });
    diagnosticsEventDefinition.update({}, { event: { type: "tool/result", time: 2500, data: { message: { toolCallId: "c2", content: [{ type: "text", text: "again" }] }, meta: { round: 1, diag: ["[t] advisor preset registered"] } } } });
    const report = buildDiagnosticsMarkdown(env, labels, {}, 5000);
    expect(report).not.toContain("SECRET");
    expect(report).toContain("15 chars (omitted)");
    expect(report).toContain("- continues: `c1`");
    expect(report).toContain("- host log:");
    expect(report).toContain("advisor preset registered");
    const full = buildDiagnosticsMarkdown(env, labels, { includeText: true }, 5000);
    expect(full).toContain("SECRET QUESTION");
    expect(full).toContain("SECRET FOLLOW-UP");
    expect(listRecords()[0].threadIds ?? listRecords()[1].threadIds).toEqual(["t2"]);
  });
});
