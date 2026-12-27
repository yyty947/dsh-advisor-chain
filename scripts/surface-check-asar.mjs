// Surface check against the RUNNING host's own packages (inside the ASAR).
// Run with the Electron runtime: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/surface-check-asar.mjs
import fs from "node:fs";
import path from "node:path";

const scope = path.join(process.env.DSH_INSTALL_DIR, "..");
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
const rows = [
  ["dsh-tools", "event tools/change", "'tools/change'"],
  ["dsh-tools", "event tools/result", "'tools/result'"],
  ["dsh-tools", "restrict(filter)", "restrict(filter"],
  ["dsh-tools", "getAll(scope)", "getAll(scope"],
  ["dsh-tools", "register(tool)", "register(tool"],
  ["dsh-tools", "guard(guard) + checkGuards over the agent's scope chain", "checkGuards(exec"],
  ["dsh-sandbox-policy", "setSandboxMode export", "setSandboxMode"],
  ["dsh-sandbox-policy", "overrideOf(session)", "overrideOf(session"],
  ["dsh-session", "KNOWN_SESSION_EVENT_TYPES", "KNOWN_SESSION_EVENT_TYPES"],
  ["dsh-session", "snapshotEvents()", "snapshotEvents"],
  ["dsh-session", "deriveMessages()", "deriveMessages"],
  ["dsh-session", "requestHeader()", "requestHeader"],
  ["dsh-session", "event agent-preset/selected", "'agent-preset/selected'"],
  ["dsh-session", "event session/event", "'session/event'"],
  ["dsh-subagent", "foldSubagentDescriptor", "foldSubagentDescriptor"],
  ["dsh-subagent", "delegationDepthOf", "delegationDepthOf"],
  ["dsh-subagent", "event subagent/start", "'subagent/start'"],
  ["dsh-subagent", "event subagent/end", "'subagent/end'"],
  ["dsh-subagent", "startActivation", "startActivation"],
  ["dsh-subagent", "sendMessage", "sendMessage"],
  ["dsh-agent", "event agent/request-finish (0.3.0-rc.4; replaced agent/request-error)", "'agent/request-finish'"],
  ["dsh-agent", "event agent/assistant-stream", "'agent/assistant-stream'"],
  ["dsh-agent", "agents.get(id)", "get(id"],
  ["dsh-settings", "configure", "configure("],
  ["dsh-tool-subagent", "allowedRoutes", "allowedRoutes"],
  ["dsh-tool-subagent", "service subagentModelSelection", "subagentModelSelection"],
  ["dsh-client-locale", "locale.register / bind", "register("],
  ["dsh-client-ui-renderer", "slots.inject / register", "inject("],
  ["dsh-client-ui-tool", "slot tool.call.toolview", "'tool.call.toolview'"],
  ["dsh-client-ui-tool", "slot conversation.chat.node", "'conversation.chat.node'"],
  ["dsh-client-ui-settings", "slot settings.section", "'settings.section'"],
  ["dsh-client-ui-subagent", "查看过程 address scheme", "subagentchat/session/"],
  ["dsh-client-ui-subagent", "mode=continuable accepted", "'continuable'"],
  ["dsh-client-ui-sidebar-right", "openResource(address)", "openResource("],
  ["dsh-llm", "llm Remote namespace (selected by the client assembly)", "discoverModels"],
  ["dsh-agent-preset-registry", "presetForSession", "presetForSession"],
  ["dsh-session-query", "readSession", "readSession("],
  ["dsh-system-prompt", "section({ name, order, text })", "order"],
];
let bad = 0;
for (const [pkg, label, needle] of rows) {
  let ok;
  try { ok = textOf(pkg).includes(needle); } catch { ok = false; }
  if (!ok) bad++;
  console.log(`${ok ? "ok     " : "MISSING"}  ${pkg.padEnd(30)} ${label}`);
}
const manifest = JSON.parse(fs.readFileSync(path.join(scope, "dsh-subagent", "package.json"), "utf8"));
console.log(bad ? `\n${bad} missing (host ${manifest.version})` : `\nall ${rows.length} present (host ${manifest.version})`);
