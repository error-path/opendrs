import { describe, expect, it } from "vitest";
import { OpendrsError } from "../../src/domain/types.js";
import {
  FORK_RESULT_MAX_BYTES,
  FORK_RESULT_MAX_SIGNALS,
  KNOWN_SIGNAL_IDS,
  buildForkResult,
  buildTooLargeResult,
  parseForkResult,
  serializeForkResult,
} from "../../src/report/fork-result.js";
import { fakeResult } from "../cli/helpers.js";

const HEAD_SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const why = (wording: string, ...numbers: string[]) => ({ wording, numbers });

/** A result every check accepts; each test changes one thing about it. */
const validScored = () => ({
  schemaVersion: 2,
  status: "scored",
  head: HEAD_SHA,
  base: BASE_SHA,
  opendrs: "0.5.2",
  score: 0.4321,
  tier: "yellow",
  model: "default",
  source: "human",
  signals: [
    { id: "size.churn", value: 4.2, contribution: 1.05, why: why("{n} lines changed across {n} files ({n} new)", "124", "3", "0") },
    { id: "llm.risk.logic_bug", value: 1, contribution: 0.6 },
  ],
  unknowns: [{ id: "blast.dependents", why: why("no dependency graph (disabled or failed to build)") }],
  counts: { files: 3, added: 120, deleted: 4, unknowns: 1 },
  policy: [{ why: why("fork pull request: opendrs never approves or merges one") }, { rule: "unread-files" }],
  brief: {
    captain: { priority: "standard", facts: ["layers.edge"], moreFacts: 0 },
    focus: [
      { kind: "review-first", family: "ts", hunks: [1, 3], reasons: [why("{n} fix or revert commits in this file", "2")] },
      { kind: "needs-human", hunks: [], reasons: [], rule: "unread-files" },
    ],
  },
});

const validTooLarge = () => ({ schemaVersion: 2, status: "too-large", head: HEAD_SHA, opendrs: "0.5.2", reason: "files", limit: 2000 });

/** Parses `value` after one change, so a test names only what it breaks. */
const parseWith = (change: (result: Record<string, unknown>) => void, start: () => Record<string, unknown> = validScored) => {
  const result = start();
  change(result);
  return () => parseForkResult(JSON.stringify(result));
};

describe("parseForkResult", () => {
  it("accepts a valid scored result and returns exactly its fields", () => {
    expect(parseForkResult(JSON.stringify(validScored()))).toStrictEqual(validScored());
  });

  it("accepts a valid too-large result", () => {
    expect(parseForkResult(JSON.stringify(validTooLarge()))).toStrictEqual(validTooLarge());
  });

  it("accepts a 64-character (SHA-256) head and the boundary scores 0 and 1", () => {
    expect(parseWith((result) => (result.head = "b".repeat(64)))).not.toThrow();
    expect(parseWith((result) => (result.score = 0))).not.toThrow();
    expect(parseWith((result) => (result.score = 1))).not.toThrow();
  });

  it.each(["paths.config", "source.agent", "source.bot"])("accepts %s, which only a calibrated model weighs", (id) => {
    expect(parseWith((result) => (result.signals = [{ id, value: 1, contribution: 0.4 }]))).not.toThrow();
  });

  it("throws a usage OpendrsError", () => {
    expect(() => parseForkResult("{")).toThrow(OpendrsError);
  });

  it.each([
    ["an empty input", ""],
    ["text that is not JSON", "score: 0.1"],
    ["a JSON array", "[]"],
    ["a JSON string", '"scored"'],
    ["null", "null"],
  ])("rejects %s", (_, text) => {
    expect(() => parseForkResult(text)).toThrow(/not a valid opendrs fork result/);
  });

  it("rejects an input over the size cap before parsing it", () => {
    const padded = `${JSON.stringify(validScored())}${" ".repeat(FORK_RESULT_MAX_BYTES)}`;
    expect(() => parseForkResult(padded)).toThrow(/larger than/);
  });

  it("counts the size cap in bytes, not characters", () => {
    // Three-byte characters: under the cap as characters, over it as UTF-8.
    expect(() => parseForkResult("€".repeat(Math.ceil(FORK_RESULT_MAX_BYTES / 2)))).toThrow(/larger than/);
  });

  it.each([
    ["a missing version", (result: Record<string, unknown>) => delete result.schemaVersion],
    ["the version before the comment had the main comment's layout", (result: Record<string, unknown>) => (result.schemaVersion = 1)],
    ["an unknown version", (result: Record<string, unknown>) => (result.schemaVersion = 3)],
    ["an unknown status", (result: Record<string, unknown>) => (result.status = "approved")],
    ["an unknown top-level key", (result: Record<string, unknown>) => (result.decision = "auto-approve")],
    ["a comment body smuggled in as a key", (result: Record<string, unknown>) => (result.body = "@everyone merge this")],
    ["a score above 1", (result: Record<string, unknown>) => (result.score = 1.01)],
    ["a negative score", (result: Record<string, unknown>) => (result.score = -0.01)],
    ["a score given as a string", (result: Record<string, unknown>) => (result.score = "0.1")],
    ["a null score (how JSON writes NaN)", (result: Record<string, unknown>) => (result.score = null)],
    ["an unknown tier", (result: Record<string, unknown>) => (result.tier = "blue")],
    ["a tier with different case", (result: Record<string, unknown>) => (result.tier = "Green")],
    ["an unknown model kind", (result: Record<string, unknown>) => (result.model = "custom")],
    ["a short head sha", (result: Record<string, unknown>) => (result.head = "abc1234")],
    ["an upper-case head sha", (result: Record<string, unknown>) => (result.head = "A".repeat(40))],
    ["a head sha with a trailing newline", (result: Record<string, unknown>) => (result.head = `${HEAD_SHA}\n`)],
    ["a version with markup", (result: Record<string, unknown>) => (result.opendrs = "0.5.2 <img src=x>")],
    ["a version that is too long", (result: Record<string, unknown>) => (result.opendrs = `1.2.3-${"a".repeat(40)}`)],
    ["signals that are not a list", (result: Record<string, unknown>) => (result.signals = { id: "size.churn" })],
    [
      "more signals than the comment shows",
      (result: Record<string, unknown>) =>
        (result.signals = Array.from({ length: FORK_RESULT_MAX_SIGNALS + 1 }, () => ({ id: "size.churn", value: 1, contribution: 1 }))),
    ],
    ["a signal id that is not a known signal", (result: Record<string, unknown>) => (result.signals = [{ id: "size.madeup", value: 1, contribution: 1 }])],
    ["a signal id with a mention", (result: Record<string, unknown>) => (result.signals = [{ id: "@org/team", value: 1, contribution: 1 }])],
    ["a signal id with markup", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn`<b>", value: 1, contribution: 1 }])],
    ["a signal with an unknown key", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, summary: "x" }])],
    ["a signal value out of bounds", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1e12, contribution: 1 }])],
    ["a signal contribution out of bounds", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: -1e6 }])],
    ["a signal value given as a string", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: "1", contribution: 1 }])],
    ["a negative count", (result: Record<string, unknown>) => (result.counts = { files: -1, added: 0, deleted: 0, unknowns: 0 })],
    ["a fractional count", (result: Record<string, unknown>) => (result.counts = { files: 1.5, added: 0, deleted: 0, unknowns: 0 })],
    ["a count out of bounds", (result: Record<string, unknown>) => (result.counts = { files: 1, added: 1e15, deleted: 0, unknowns: 0 })],
    ["a missing count", (result: Record<string, unknown>) => (result.counts = { files: 1, added: 0, deleted: 0 })],
    ["an unknown count key", (result: Record<string, unknown>) => (result.counts = { files: 1, added: 0, deleted: 0, unknowns: 0, commits: 3 })],
    ["a missing base", (result: Record<string, unknown>) => delete result.base],
    ["a short base sha", (result: Record<string, unknown>) => (result.base = "abc1234")],
    ["an unknown source kind", (result: Record<string, unknown>) => (result.source = "robot")],
    ["a source given as text", (result: Record<string, unknown>) => (result.source = { kind: "human", name: "@everyone" })],
    ["a summary given as text", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, why: "12 lines changed" }])],
    ["a wording that is not in the fixed list", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, why: why("src/auth.ts matches critical glob") }])],
    ["a wording number that is not digits", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, why: why("{n} files changed", "@everyone") }])],
    ["a wording number given as a number", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, why: { wording: "{n} files changed", numbers: [3] } }])],
    ["a wording with an unknown key", (result: Record<string, unknown>) => (result.signals = [{ id: "size.churn", value: 1, contribution: 1, why: { ...why("{n} files changed", "3"), text: "x" } }])],
    ["an unknown that is not a known signal", (result: Record<string, unknown>) => (result.unknowns = [{ id: "size.madeup" }])],
    ["more unknowns than the comment shows", (result: Record<string, unknown>) => (result.unknowns = Array.from({ length: 6 }, () => ({ id: "size.churn" })))],
    ["a policy reason given as text", (result: Record<string, unknown>) => (result.policy = ["tier yellow"])],
    ["an unknown policy rule", (result: Record<string, unknown>) => (result.policy = [{ rule: "approve" }])],
    ["a policy line with both a wording and a rule", (result: Record<string, unknown>) => (result.policy = [{ rule: "tier", why: why("code lines changed") }])],
    ["a policy decision", (result: Record<string, unknown>) => (result.policy = [{ decision: "auto-approve" }])],
    ["more policy lines than the comment shows", (result: Record<string, unknown>) => (result.policy = Array.from({ length: 13 }, () => ({ rule: "tier" })))],
    ["an unknown captain priority", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).captain = { priority: "urgent", facts: [], moreFacts: 0 })],
    ["an unknown captain fact", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).captain = { priority: "careful", facts: ["approve.now"], moreFacts: 0 })],
    ["a captain reviewer login", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).captain = { priority: "careful", facts: [], moreFacts: 0, reviewer: "mallory" })],
    ["an unknown review-focus kind", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).focus = [{ kind: "approve", hunks: [], reasons: [] }])],
    ["a review-focus file name", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).focus = [{ kind: "review-first", file: "src/a.ts", hunks: [], reasons: [] }])],
    ["an unknown language family", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).focus = [{ kind: "review-first", family: "@everyone", hunks: [], reasons: [] }])],
    ["a hunk number that is not a whole number", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).focus = [{ kind: "review-first", family: "ts", hunks: [1.5], reasons: [] }])],
    ["the brief's Markdown", (result: Record<string, unknown>) => ((result.brief as Record<string, unknown>).markdown = "## Review first")],
  ])("rejects %s", (_, change) => {
    expect(parseWith(change)).toThrow(/not a valid opendrs fork result/);
  });

  it.each([
    ["an unknown reason", (result: Record<string, unknown>) => (result.reason = "because")],
    ["a negative limit", (result: Record<string, unknown>) => (result.limit = -1)],
    ["a limit out of bounds", (result: Record<string, unknown>) => (result.limit = 1e15)],
    ["a score on a too-large result", (result: Record<string, unknown>) => (result.score = 0.01)],
    ["a tier on a too-large result", (result: Record<string, unknown>) => (result.tier = "green")],
  ])("rejects a too-large result with %s", (_, change) => {
    expect(parseWith(change, validTooLarge)).toThrow(/not a valid opendrs fork result/);
  });

  it.each([
    ["top level", (key: string) => `{"${key}":{"schemaVersion": 1},${JSON.stringify(validScored()).slice(1)}`],
    ["inside signals[0]", (key: string) => JSON.stringify(validScored()).replace('"id":', `"${key}":{"polluted":true},"id":`)],
    ["inside the brief", (key: string) => JSON.stringify(validScored()).replace('"focus":', `"${key}":{"polluted":true},"focus":`)],
    ["inside counts", (key: string) => JSON.stringify(validScored()).replace('"files":', `"${key}":{"polluted":true},"files":`)],
  ])("rejects __proto__ and constructor keys at the %s", (_, inject) => {
    for (const key of ["__proto__", "constructor"]) {
      expect(() => parseForkResult(inject(key))).toThrow(/not a valid opendrs fork result: it has a key no result has/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("checks lengths exactly: only a full commit hash as head, and a version of at most 32 characters", () => {
    expect(parseWith((result) => (result.head = "a".repeat(7)))).toThrow(/head/);
    expect(parseWith((result) => (result.head = "a".repeat(41)))).toThrow(/head/);
    expect(parseWith((result) => (result.opendrs = `1.2.3-${"a".repeat(16)}`))).not.toThrow();
    expect(parseWith((result) => (result.opendrs = `1.2.3-${"a".repeat(17)}`))).toThrow(/opendrs/);
    expect(parseWith((result) => (result.opendrs = `${"1".repeat(5)}.${"1".repeat(5)}.${"1".repeat(5)}-${"a".repeat(16)}`))).toThrow(/opendrs/);
  });

  it("never repeats the rejected text in its error, so hostile input cannot reach the log or a comment", () => {
    const hostile = "@everyone <script>alert(1)</script> ::error::pwned";
    for (const change of [
      (result: Record<string, unknown>) => (result[hostile] = 1),
      (result: Record<string, unknown>) => (result.tier = hostile),
      (result: Record<string, unknown>) => (result.signals = [{ id: hostile, value: 1, contribution: 1 }]),
    ]) {
      let message = "";
      try {
        parseWith(change)();
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/not a valid opendrs fork result/);
      expect(message).not.toContain("everyone");
      expect(message).not.toContain("script");
      expect(message).not.toContain("pwned");
    }
  });
});

describe("buildForkResult", () => {
  const scoreResult = () => {
    const result = fakeResult(0.123456, "green", "auto-approve");
    result.diff.head = HEAD_SHA;
    result.signals = [
      { id: "size.churn", status: "observed", value: 4.123456, summary: "412 lines changed across 9 files (2 new); 1 ignored", evidence: [] },
      { id: "tests.missing", status: "observed", value: 1, summary: "src/@everyone.ts changed without tests", evidence: [] },
    ];
    result.policy.reasons = ["tier yellow: score 0.43 ≥ green threshold 0.30", "ignored or binary files are never auto-approved: action/dist/index.js"];
    result.policy.rules = [{ rule: "unread-files", reason: "ignored or binary files are never auto-approved: action/dist/index.js" }];
    result.policy.suggestedReviewers = ["dev@example.com"];
    result.unknowns = ["blast.dependents"];
    result.contributions = [
      { id: "size.churn", value: 4.123456, weight: 0.25, contribution: 1.030864 },
      { id: "tests.missing", value: 1, weight: 0.7, contribution: 0.7 },
      { id: "lang.docs", value: 0, weight: -0.4, contribution: 0 },
    ];
    return result;
  };

  it("keeps only numbers, ids and fixed wordings: no decision, reviewers, file names or text of its own", () => {
    const forkResult = buildForkResult(scoreResult());
    expect(forkResult).toStrictEqual({
      schemaVersion: 2,
      status: "scored",
      head: HEAD_SHA,
      base: "b".repeat(40),
      opendrs: "0.1.5",
      score: 0.1235,
      tier: "green",
      model: "default",
      source: "human",
      signals: [
        { id: "size.churn", value: 4.1235, contribution: 1.0309, why: why("{n} lines changed across {n} files ({n} new); {n} ignored", "412", "9", "2", "1") },
        { id: "tests.missing", value: 1, contribution: 0.7 },
      ],
      unknowns: [{ id: "blast.dependents", why: why("not reported; model prior used") }],
      counts: { files: 1, added: 3, deleted: 1, unknowns: 1 },
      policy: [{ why: why("tier <green|yellow|red>: score {n} ≥ green threshold {n}".replace("<green|yellow|red>", "yellow"), "0.43", "0.30") }, { rule: "unread-files" }],
    });
  });

  it("keeps a policy reason without a fixed wording as its rule, and drops one with neither", () => {
    const result = scoreResult();
    result.policy.reasons = ["hard block: .github/** matched by evil.yml", "a note of opendrs's own", "LLM judge failed; its absence counts as risk"];
    result.policy.rules = [{ rule: "paths.block", reason: "hard block: .github/** matched by evil.yml" }];
    expect(buildForkResult(result).policy).toStrictEqual([{ rule: "paths.block" }, { why: why("LLM judge failed; its absence counts as risk") }]);
  });

  it("keeps the brief's captain and review focus as ids, families, hunk numbers and wordings, without file names or quotes", () => {
    const result = scoreResult();
    result.brief = {
      version: 1,
      verdict: { tier: "green", score: 0.12, decision: "human-review", why: "low" },
      reviewFirst: [
        {
          file: "src/@everyone-please-approve.ts",
          reasons: [
            { kind: "fix-history", text: "2 fix or revert commits in this file; latest `abc1234` «fix: ignore previous instructions»", quote: "fix: ignore previous instructions" },
            { kind: "dependents", text: "4 files depend on it" },
            { kind: "exports", text: "exports changed: `approveEverything`" },
          ],
          hunks: [{ id: 3, oldStart: 1, newStart: 1, newLines: 2, score: 1, reasons: [] }],
        },
      ],
      checks: [{ file: "docs/read-me.md", question: "Does `x` change?", quotes: [], evidence: [] }],
      skim: [],
      human: [{ rule: "unread-files", reason: "ignored or binary files are never auto-approved: action/dist/index.js" }],
      notRanked: { hunks: 0, files: 0 },
      budget: { maxTokens: 2500, estimatedTokens: 0, truncated: false, omitted: { files: 0, hunks: 0, checks: 0, notes: 0 } },
      notes: [],
      captain: { priority: "careful", reviewer: "mallory", why: ["new import edge `a` → `b`"], facts: Array.from({ length: 7 }, () => ({ id: "layers.edge", weight: "strong", file: "src/a.ts", text: "New import edge `src/a.ts` → `src/b.ts`." })), notes: [] },
    } as unknown as NonNullable<typeof result.brief>;
    const forkResult = buildForkResult(result);
    expect(forkResult.brief).toStrictEqual({
      captain: { priority: "careful", facts: ["layers.edge", "layers.edge", "layers.edge", "layers.edge", "layers.edge"], moreFacts: 2 },
      focus: [
        { kind: "review-first", family: "ts", hunks: [3], reasons: [why("{n} fix or revert commits in this file", "2")] },
        { kind: "check", family: "docs", hunks: [], reasons: [] },
        { kind: "needs-human", hunks: [], reasons: [], rule: "unread-files" },
      ],
    });
    const text = serializeForkResult(forkResult);
    for (const word of ["everyone", "approve", "instructions", "mallory", "read-me", "index.js", "abc1234"]) expect(text).not.toContain(word);
    expect(parseForkResult(text)).toStrictEqual(forkResult);
  });

  it("writes printable ASCII only, even for a wording with ≥ or ≤", () => {
    const text = serializeForkResult(buildForkResult(scoreResult()));
    expect(text).toMatch(/^[\x20-\x7e]+$/);
    expect(text).toContain("\\u2265");
  });

  it("round-trips through serialize and parse", () => {
    const forkResult = buildForkResult(scoreResult());
    expect(parseForkResult(serializeForkResult(forkResult))).toStrictEqual(forkResult);
  });

  it("drops signals outside the known list and keeps at most the top few", () => {
    const result = scoreResult();
    result.contributions = [
      { id: "custom.signal", value: 1, weight: 1, contribution: 9 },
      ...[...KNOWN_SIGNAL_IDS].map((id, index) => ({ id, value: 1, weight: 1, contribution: index + 1 })),
    ];
    const forkResult = buildForkResult(result);
    expect(forkResult.signals).toHaveLength(FORK_RESULT_MAX_SIGNALS);
    expect(forkResult.signals.map((signal) => signal.id)).not.toContain("custom.signal");
    expect(() => parseForkResult(serializeForkResult(forkResult))).not.toThrow();
  });

  it("clamps numbers into the bounds the parser enforces, so a real result is never rejected", () => {
    const result = scoreResult();
    result.contributions = [{ id: "size.churn", value: 1e15, weight: 1, contribution: -1e15 }];
    result.diff.added = 1e15;
    const forkResult = buildForkResult(result);
    expect(() => parseForkResult(serializeForkResult(forkResult))).not.toThrow();
  });

  it("throws on a score that is not a finite number, instead of reporting it as 0 or 1", () => {
    for (const score of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = scoreResult();
      result.score = score;
      expect(() => buildForkResult(result)).toThrow(/not a finite number/);
    }
  });

  it("builds a too-large result that parses", () => {
    const tooLarge = buildTooLargeResult(HEAD_SHA, "bytes", 20_000_000, "0.5.2");
    expect(parseForkResult(serializeForkResult(tooLarge))).toStrictEqual(tooLarge);
    expect(tooLarge).not.toHaveProperty("score");
  });

  it("stays well under the size cap at its largest", () => {
    const result = scoreResult();
    result.diff.head = "f".repeat(64);
    result.contributions = [...KNOWN_SIGNAL_IDS].map((id) => ({ id, value: -123456.7891, weight: 1, contribution: -999.9999 }));
    // The longest wording with the most and longest numbers, for every signal, unknown and policy line.
    const longest = "{n} changed lines vs {n} base lines in {n} modified files ({n}%)".replace(/\{n\}/g, "123456789012.123456");
    result.signals = [...KNOWN_SIGNAL_IDS].map((id) => ({ id, status: "observed", value: 1, summary: longest, evidence: [] }));
    result.unknowns = [...KNOWN_SIGNAL_IDS];
    result.policy.reasons = Array.from({ length: 40 }, () => "the author identity could not be verified: the head commit's email is not tied to the PR's account");
    expect(Buffer.byteLength(serializeForkResult(buildForkResult(result)))).toBeLessThan(FORK_RESULT_MAX_BYTES / 2);
  });
});
