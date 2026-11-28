/**
 * Host-side diagnostic log: a bounded in-memory ring plus a best-effort
 * file, so plugin behavior can be investigated after the fact.
 *
 * The host itself writes no log files (the desktop build logs to its
 * console), and a browser plugin has no channel to host state — so every
 * line the plugin logs also lands here, and each consultation's result
 * carries the lines logged since the previous consultation (`takeRecent`),
 * which is how host-side context reaches the diagnostics report. Lines never
 * contain user text: questions, answers and transcripts stay out on purpose.
 *
 * File: `<DSH_HOME>/dsh-advisor-chain/host.log` (the per-plugin directory
 * convention other plugins follow), rotated to `host.1.log` at 1 MB. Writing
 * is best-effort — a read-only home must never affect the plugin.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MAX_LINES = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ATTACHED = 30;

export interface HostLogLine {
  /** Index in the log; marks are indices. */
  index: number;
  /** ISO timestamp with the local offset kept, so a user reads their own clock. */
  time: string;
  message: string;
}

const ring: HostLogLine[] = [];
let counter = 0;
let lastAttached = 0;
let filePath: string | undefined | null = null;
/** Bytes written since the last rotation check; avoids a statSync on every line. */
let fileBytes = -1;
/** Set when a rotation failed (e.g. the rotated file is locked on Windows): keep logging to the ring, stop touching the file. */
let fileDisabled = false;

/** Resolve the log file path once; undefined when the home cannot be determined. */
function resolveFilePath(): string | undefined {
  if (filePath !== null) return filePath;
  try {
    const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
    filePath = join(home, "dsh-advisor-chain", "host.log");
  } catch {
    filePath = undefined;
  }
  return filePath;
}

function localIso(now: Date): string {
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${sign}${pad(Math.floor(offset / 60))}:${pad(offset % 60)}`;
}

/** Append one line to the ring and (unless disabled) the file. */
export function hostLog(message: string, now = new Date()): HostLogLine {
  const line: HostLogLine = { index: ++counter, time: localIso(now), message };
  ring.push(line);
  while (ring.length > MAX_LINES) ring.shift();
  const file = resolveFilePath();
  const text = `[${line.time}] ${message}\n`;
  if (file && !fileDisabled) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (fileBytes < 0) {
        try {
          fileBytes = statSync(file).size;
        } catch {
          fileBytes = 0;
        }
      }
      if (fileBytes > MAX_FILE_BYTES) {
        // Rotation is the one step that can fail on a locked file; if it does,
        // stop writing rather than grow the file without bound.
        renameSync(file, file.replace(/\.log$/, ".1.log"));
        fileBytes = 0;
      }
      appendFileSync(file, text, "utf8");
      fileBytes += Buffer.byteLength(text, "utf8");
    } catch {
      fileDisabled = true;
    }
  }
  return line;
}

/** The log file path (for the settings page to tell the user), or undefined. */
export function hostLogFile(): string | undefined {
  return resolveFilePath();
}

/** Lines logged after `mark`, oldest first. */
export function linesAfter(mark: number): HostLogLine[] {
  return ring.filter((line) => line.index > mark);
}

/** Lines logged since the previous call (bounded), for the next result's diagnostics. */
export function takeRecent(max = MAX_ATTACHED): string[] {
  const lines = linesAfter(lastAttached);
  if (lines.length > 0) lastAttached = lines[lines.length - 1].index;
  return (lines.length > max ? lines.slice(lines.length - max) : lines).map((line) => `[${line.time}] ${line.message}`);
}

/** Test hook: reset the ring and the attach mark. */
export function resetHostLogForTests(): void {
  ring.length = 0;
  counter = 0;
  lastAttached = 0;
  filePath = null;
  fileBytes = -1;
  fileDisabled = false;
}
