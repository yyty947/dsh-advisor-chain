import { describe, expect, it } from "vitest";
import { newestAdvisorChild, type CatalogEntry } from "../src/client/catalog";

describe("newestAdvisorChild", () => {
  it("picks the newest continuable child with the advisor label and skips everything else", () => {
    const catalog: CatalogEntry[] = [
      { id: "old", createdAt: 1, mode: "continuable", label: "second-opinion:a" },
      { id: "other", createdAt: 5, mode: "continuable", label: "fact-child" },
      { id: "oneshot", createdAt: 6, mode: "one-shot", label: "second-opinion:x" },
      { id: "newest", createdAt: 3, mode: "continuable", label: "second-opinion:b" },
      { id: 42, createdAt: 9, mode: "continuable", label: "second-opinion:bad" },
      null as unknown as CatalogEntry,
    ];
    expect(newestAdvisorChild(catalog)).toBe("newest");
    expect(newestAdvisorChild([])).toBeUndefined();
    expect(newestAdvisorChild(undefined)).toBeUndefined();
    expect(newestAdvisorChild([{ id: "x", createdAt: 1, mode: "continuable" }])).toBeUndefined(); // no label
  });
});
