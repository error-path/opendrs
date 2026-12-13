import { describe, expect, it, vi } from "vitest";
import { reviewThread } from "./fake-github.js";
import { run, type Options } from "./run-harness.js";

vi.mock("../../src/engine.js", () => ({ scoreDiff: vi.fn() }));
vi.mock("../../src/report/markdown.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/report/markdown.js")>()),
  renderMarkdown: vi.fn(() => "<!-- opendrs -->\n## Risk report"),
}));
const { scoreDiff: realScoreDiff } = await vi.importActual<typeof import("../../src/engine.js")>("../../src/engine.js");

const REVIEWERS_NAMED = { aiReviewFindings: { reviewers: ["coderabbitai"] } };
/** Every other rule passes, so the AI review findings alone decide whether the PR is approved. */
const APPROVING = { autoApprove: { enabled: true, sampleRate: 0, mergeMethod: "none" }, thresholds: { green: 0.7, yellow: 0.8, red: 0.9 } };
const openThread = reviewThread({ __typename: "Bot", login: "coderabbitai" });

/** Runs the Action with the real engine in place of the harness's fake score. */
const runWithRealEngine = (options: Options) => run({ scoreDiffImpl: realScoreDiff, ...options });

describe("AI review findings in the Action", () => {
  it("makes no call and hands the engine nothing when no reviewer is named", async () => {
    const actionRun = await run({ gh: { reviewThreads: [openThread] } });
    await actionRun.promise;
    expect(actionRun.gh.ops("reviewThreads")).toEqual([]);
    expect(actionRun.scoreArgs().aiReviewFindings).toBeUndefined();
  });

  it("counts the threads of a reviewer the base branch names", async () => {
    const actionRun = await run({ baseConfig: REVIEWERS_NAMED, gh: { reviewThreads: [openThread] } });
    await actionRun.promise;
    expect(actionRun.gh.ops("reviewThreads")).toHaveLength(1);
    expect(actionRun.scoreArgs().aiReviewFindings).toEqual({ openThreads: 1, unconfirmedThreads: 0 });
  });

  it("keeps the base branch's reviewers when base-config is false and the PR removes them", async () => {
    const actionRun = await run({ baseConfig: REVIEWERS_NAMED, headFiles: { ".opendrs.yml": "aiReviewFindings: { reviewers: [] }\n" }, inputs: { baseConfig: false }, gh: { reviewThreads: [openThread] } });
    await actionRun.promise;
    expect(actionRun.scoreArgs().config.aiReviewFindings.reviewers).toEqual(["coderabbitai"]);
    expect(actionRun.scoreArgs().aiReviewFindings).toEqual({ openThreads: 1, unconfirmedThreads: 0 });
  });

  it("approves a clean PR, so the two refusals below come from the findings", async () => {
    const actionRun = await runWithRealEngine({ baseConfig: { ...APPROVING, ...REVIEWERS_NAMED } });
    expect((await actionRun.promise).approved).toBe(true);
  });

  it.each(["forbid", "fail"] as const)("does not approve, and does not crash, when the threads cannot be read (%s)", async (failure) => {
    const actionRun = await runWithRealEngine({ baseConfig: { ...APPROVING, ...REVIEWERS_NAMED }, gh: { [failure]: new Set(["reviewThreads"]) } });
    expect(await actionRun.promise).toMatchObject({ approved: false, decision: "human-review" });
    expect(actionRun.gh.ops("createReview")).toEqual([]);
  });

  it("still waits for a required AI review when there is no finding", async () => {
    const autoApprove = { ...APPROVING.autoApprove, requireAiReview: { checks: ["claude-review"] } };
    const actionRun = await runWithRealEngine({ baseConfig: { ...APPROVING, ...REVIEWERS_NAMED, autoApprove } });
    expect(await actionRun.promise).toMatchObject({ approved: false, decision: "waiting-ai-review" });
  });

  it("never approves a fork PR, whatever the findings say", async () => {
    const actionRun = await runWithRealEngine({ baseConfig: { ...APPROVING, ...REVIEWERS_NAMED }, fork: true });
    expect((await actionRun.promise).approved).toBe(false);
  });
});
