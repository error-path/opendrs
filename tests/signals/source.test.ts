import { describe, expect, it } from "vitest";
import { defaultConfig } from "../../src/domain/config.js";
import type { DetectedSources, ScoringContext } from "../../src/domain/types.js";
import { sourceSignals } from "../../src/signals/source.js";

/**
 * Runs the source signals on an empty diff.
 * @param source - What the engine detected, or undefined when a caller detected nothing.
 * @returns Each signal's value and status by id.
 */
async function readSignals(source?: DetectedSources) {
  const context: ScoringContext = {
    repoDir: "/unused",
    trust: { authorVerified: true, historyComplete: true },
    diff: { base: "base", head: "head", files: [] },
    config: defaultConfig(),
    history: { commits: [], fileCommits: () => [], fileCreator: () => undefined, authorCommitCount: () => 0 },
    source,
    readBase: async () => undefined,
    readHead: async () => undefined,
  };
  return sourceSignals(context);
}

describe("source signals", () => {
  it("are 1 with evidence for a detected kind and 0 for one that is absent", async () => {
    const signals = await readSignals({ agent: { isPresent: true, evidence: ["commit abc1234: trailer"] }, bot: { isPresent: false, evidence: [] } });
    expect(signals).toEqual([
      { id: "source.agent", value: 1, status: "derived", summary: "An AI coding agent wrote part of this change", evidence: [{ detail: "commit abc1234: trailer" }] },
      { id: "source.bot", value: 0, status: "derived", summary: "No bot account wrote this change", evidence: [] },
    ]);
  });

  it("are unknown, not 0, when the commits could not be read", async () => {
    const unread = { isPresent: undefined, evidence: [] };
    for (const signals of [await readSignals(), await readSignals({ agent: unread, bot: unread })]) {
      expect(signals.map(({ id, status }) => [id, status])).toEqual([["source.agent", "unknown"], ["source.bot", "unknown"]]);
    }
  });
});
