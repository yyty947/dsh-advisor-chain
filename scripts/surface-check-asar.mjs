// Surface check against the RUNNING host's own packages (inside the ASAR).
//
// Two questions, in order of reliability:
//   1. Every event name the plugin SUBSCRIBES to (derived from src/**/*.ts) is
//      still dispatched by the host — this is the check that would have caught
//      `agent/request-error` being removed: a listener registered by a string
//      literal compiles and passes every test while never being called again.
//   2. Every API, slot and address the plugin uses (the hand-kept table below)
//      still exists. Each needle carries enough context to mean that one thing;
//   a bare word that any file would contain proves nothing.
//
// Run with the Electron runtime: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/surface-check-asar.mjs
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const srcRoot = path.join(here, "..", "src");
const scope = path.join(process.env.DSH_INSTALL_DIR, "..");

// ---------- 1. subscribed event names ----------
const sourceFiles = [];
const walkSrc = (d) => {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walkSrc(p);
    else if (/\.ts$/.test(n)) sourceFiles.push(p);
  }
};
walkSrc(srcRoot);
/** An event-like string literal used as the first argument of a call: `on("a/b"`, `("tools/change", apply)` after a cast. */
const EVENT_ARG = /\(\s*["']([a-z][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9/_.-]*)["']\s*,/g;
const subscribed = new Map(); // name -> file
for (const f of sourceFiles) {
  const t = fs.readFileSync(f, "utf8");
  for (const m of t.matchAll(EVENT_ARG)) if (!subscribed.has(m[1])) subscribed.set(m[1], path.relative(srcRoot, f));
}

// ---------- 2. hand-kept surfaces ----------
const cache = new Map();
const textOf = (pkg) => {
  if (cache.has(pkg)) return cache.get(pkg);
  let text = "";
  const base = path.join(scope, pkg);
  // Sources and type declarations for API names; the bundled client for Remote
  // namespaces, which are generated (a method name never appears as `name(` there).
  for (const sub of ["src", "lib/types", "lib"]) {
    const root = path.join(base, sub);
    const walk = (d, depth) => {
      if (depth > 7) return;
      let names = [];
      try { names = fs.readdirSync(d); } catch { return; }
      for (const name of names) {
        if (name === "node_modules" || name.endsWith(".map")) continue;
        const p = path.join(d, name);
        let st;
        try { st = fs.statSync(p); } catch { continue; }
        if (st.isDirectory()) walk(p, depth + 1);
        else if (/\.(ts|tsx)$/.test(name) && st.size < 2_000_000) text += `\n${fs.readFileSync(p, "utf8")}`;
      }
    };
    walk(root, 0);
  }
  cache.set(pkg, text);
  return text;
};
/** [package, label, needle, isEvent] */
const rows = [
  ["dsh-tools", "event tools/change", "'tools/change'", true],
  ["dsh-tools", "event tools/result", "'tools/result'", true],
  ["dsh-tools", "restrict(filter)", "restrict(filter"],
  ["dsh-tools", "getAll(scope)", "getAll(scope"],
  ["dsh-tools", "register(tool)", "register(tool"],
  ["dsh-tools", "guard(guard) + checkGuards over the agent's scope chain", "checkGuards(exec"],
  ["dsh-sandbox-policy", "setSandboxMode export", "export function setSandboxMode"],
  ["dsh-sandbox-policy", "overrideOf(session)", "overrideOf(session"],
  ["dsh-session", "KNOWN_SESSION_EVENT_TYPES", "KNOWN_SESSION_EVENT_TYPES"],
  ["dsh-session", "snapshotEvents()", "snapshotEvents(fromSeq"],
  ["dsh-session", "deriveMessages()", "deriveMessages()"],
  ["dsh-session", "requestHeader()", "requestHeader()"],
  ["dsh-session", "event agent-preset/selected", "'agent-preset/selected'", true],
  ["dsh-session", "event session/event", "'session/event'", true],
  ["dsh-session", "event turn/end", "'turn/end'", true],
  ["dsh-subagent", "foldSubagentDescriptor", "export function foldSubagentDescriptor"],
  ["dsh-subagent", "delegationDepthOf", "export function delegationDepthOf"],
  ["dsh-subagent", "event subagent/start", "'subagent/start'", true],
  ["dsh-subagent", "event subagent/end", "'subagent/end'", true],
  ["dsh-subagent", "startActivation", "startActivation("],
  ["dsh-subagent", "sendMessage", "sendMessage("],
  ["dsh-subagent", "result.diagnostic", "readonly diagnostic"],
  ["dsh-agent", "event agent/request-finish (after 0.3.0-rc.4; replaced agent/request-error)", "'agent/request-finish'", true],
  ["dsh-agent", "RequestFinishPayload.reason carries the failure", "reason: FinishReason"],
  ["dsh-agent", "event agent/assistant-stream", "'agent/assistant-stream'", true],
  ["dsh-agent", "agents.get(id)", "get(id: SessionId"],
  ["dsh-llm", "FinishReasonMap: aborted and error carry a failure", "'aborted': { kind: 'aborted'; failure: LlmFailure }"],
  ["dsh-settings", "configure", "configure("],
  ["dsh-tool-subagent", "allowedRoutes", "allowedRoutes"],
  ["dsh-tool-subagent", "service subagentModelSelection", "subagentModelSelection"],
  ["dsh-client-locale", "locale.register over LocaleNamespaceMap", "LocaleNamespaceMap"],
  ["dsh-client-ui-renderer", "slots.inject / register (renderSlot composer)", "renderSlot"],
  ["dsh-client-ui-tool", "slot tool.call.toolview", "'tool.call.toolview'"],
  ["dsh-client-ui-tool", "slot conversation.chat.node", "'conversation.chat.node'"],
  ["dsh-client-ui-settings", "slot settings.section", "'settings.section'"],
  ["dsh-client-ui-subagent", "查看过程 address scheme", "subagentchat/session/"],
  ["dsh-client-ui-subagent", "mode=continuable accepted", "mode !== 'one-shot' && mode !== 'continuable'"],
  ["dsh-client-ui-sidebar-right", "openResource(address)", "openResource(address"],
  ["dsh-llm", "llm Remote namespace (selected by the client assembly)", "discoverModels"],
  ["dsh-agent-preset-registry", "presetForSession", "presetForSession(session"],
  ["dsh-session-query", "readSession", "readSession(sessionId"],
  ["dsh-system-prompt", "section({ name, order, text }) assembled for AssembleContext", "AssembleContext"],
];

let bad = 0;
console.log(`subscribed event names found in src: ${subscribed.size}`);
for (const [name, file] of [...subscribed].sort()) {
  const row = rows.find(([, , needle, isEvent]) => isEvent && needle === `'${name}'`);
  let present = false;
  if (row) present = textOf(row[0]).includes(row[2]);
  if (!row || !present) bad++;
  console.log(`${row && present ? "ok     " : "MISSING"}  ${name.padEnd(28)} subscribed in ${file}${row ? `  [${row[0]}]` : "  (not in the surface table — add it)"}`);
}
console.log("\nhand-kept surfaces:");
for (const [pkg, label, needle] of rows) {
  let ok;
  try { ok = textOf(pkg).includes(needle); } catch { ok = false; }
  if (!ok) bad++;
  console.log(`${ok ? "ok     " : "MISSING"}  ${pkg.padEnd(30)} ${label}`);
}
const manifest = JSON.parse(fs.readFileSync(path.join(scope, "dsh-subagent", "package.json"), "utf8"));
console.log(bad ? `\n${bad} MISSING (host ${manifest.version})` : `\nall ${subscribed.size} subscribed events and ${rows.length} surfaces present (host ${manifest.version})`);
process.exitCode = bad ? 1 : 0;
