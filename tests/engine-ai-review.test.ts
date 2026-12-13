import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/domain/config.js";
import type { AiReviewFindings, ModelWeights } from "../src/domain/types.js";
import { scoreDiff } from "../src/engine.js";
import { DEFAULT_WEIGHTS } from "../src/model/defaults.js";
import { makeRepo, type TestRepo } from "./helpers/repo.js";

const SIGNAL_ID = "ai_review.unresolved";
/** Thresholds no small change reaches, so only the findings can stop an auto-approval. */
const LENIENT = { thresholds: { green: 0.9, yellow: 0.95, red: 0.99 }, autoApprove: { sampleRate: 0 } };
const NAMED = { ...LENIENT, aiReviewFindings: { reviewers: ["coderabbitai"] } };

describe("scoreDiff with AI review findings", () => {
  let repo: TestRepo;
  let base: string;
  beforeAll(() => {
    repo = makeRepo();
    base = repo.commit({ "src/a.ts": "export const a = 1;\n" }, "base");
    repo.commit({ "src/a.ts": "export const a = 2;\n" }, "change");
  });
  afterAll(() => repo.cleanup());

  const score = (config: object, aiReviewFindings?: AiReviewFindings, model: ModelWeights = DEFAULT_WEIGHTS) =>
    scoreDiff({ repoDir: repo.dir, base, head: "HEAD", config: parseConfig(config), llm: null, model, aiReviewFindings });
  const none = { openThreads: 0, unconfirmedThreads: 0 };

  it("changes nothing when no reviewer is named, even if findings are passed", async () => {
    const before = await score(LENIENT);
    expect(await score(LENIENT, { openThreads: 9, unconfirmedThreads: 9 })).toEqual(before);
    expect(before.signals.map((signal) => signal.id)).not.toContain(SIGNAL_ID);
  });

  it("leaves the score alone at zero findings and raises it with each one", async () => {
    const off = await score(LENIENT);
    const clean = await score(NAMED, none);
    const one = await score(NAMED, { openThreads: 1, unconfirmedThreads: 0 });
    const three = await score(NAMED, { openThreads: 1, unconfirmedThreads: 2 });
    expect(clean.score).toBe(off.score);
    expect(clean.policy.decision).toBe("auto-approve");
    expect(one.score).toBeGreaterThan(clean.score);
    expect(three.score).toBeGreaterThan(one.score);
    expect(three.signals.find((signal) => signal.id === SIGNAL_ID)!.summary).toBe(
      "3 unresolved AI review threads (coderabbitai), 2 of them resolved only by the PR author or a bot",
    );
  });

  it.each([["GitHub could not be read", { unreadable: "no permission" }], ["there is no GitHub token, as in the CLI", undefined]])(
    "is unknown, raises the score and needs a human when %s",
    async (_, findings) => {
      const unknown = await score(NAMED, findings);
      expect(unknown.unknowns).toContain(SIGNAL_ID);
      expect(unknown.score).toBeGreaterThan((await score(LENIENT)).score);
      expect(unknown.policy.decision).toBe("human-review");
    },
  );

  it("needs a human on unknown even when the model gives the signal no weight", async () => {
    const weightless = { ...DEFAULT_WEIGHTS, weights: { ...DEFAULT_WEIGHTS.weights, [SIGNAL_ID]: 0 } };
    expect((await score(NAMED, { unreadable: "no permission" }, weightless)).policy.decision).toBe("human-review");
  });

  it("uses the prior weight with a model calibrated before the signal existed", async () => {
    const oldModel: ModelWeights = { version: 1, intercept: -2, weights: { "size.churn": 0.3 } };
    expect((await score(NAMED, { openThreads: 5, unconfirmedThreads: 0 }, oldModel)).score).toBeGreaterThan((await score(NAMED, none, oldModel)).score);
  });

  it("never lowers the score, whatever weight a model object carries", async () => {
    const hostile = { ...DEFAULT_WEIGHTS, weights: { ...DEFAULT_WEIGHTS.weights, [SIGNAL_ID]: -20 } };
    expect((await score(NAMED, { openThreads: 50, unconfirmedThreads: 0 }, hostile)).score).toBe((await score(LENIENT)).score);
  });
});
