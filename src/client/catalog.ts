/**
 * Client-side read of the parent's `subagentCatalog` projection, to find the
 * advisor child of a consultation that is still running (its result meta,
 * which carries the consult id, does not exist yet).
 */

/** Mirrors `ADVISOR_LABEL_PREFIX` in `src/advisor/identify.ts` (host half; not importable into the browser bundle). */
export const ADVISOR_LABEL_PREFIX = "second-opinion:";

/** One row of the catalog (the client-safe vocabulary of dsh-subagent). */
export interface CatalogEntry {
  id?: unknown;
  createdAt?: unknown;
  mode?: unknown;
  label?: unknown;
  /** The catalog may hold malformed rows; the reader skips them. */
  [key: string]: unknown;
}

/**
 * The newest continuable child carrying our label prefix. A consultation
 * always creates its child before it runs, so while a call is in flight that
 * is this call's advisor; malformed rows are skipped.
 */
export function newestAdvisorChild(catalog: readonly CatalogEntry[] | undefined): string | undefined {
  if (!Array.isArray(catalog)) return undefined;
  let newest: { id: string; createdAt: number } | undefined;
  for (const entry of catalog) {
    if (!entry || typeof entry.id !== "string" || entry.mode !== "continuable") continue;
    if (typeof entry.label !== "string" || !entry.label.startsWith(ADVISOR_LABEL_PREFIX)) continue;
    const createdAt = typeof entry.createdAt === "number" ? entry.createdAt : 0;
    if (!newest || createdAt > newest.createdAt) newest = { id: entry.id, createdAt };
  }
  return newest?.id;
}
