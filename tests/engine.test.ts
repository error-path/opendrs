import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, parseConfig } from "../src/domain/config.js";
import type { HistoryIndex, ModelWeights, PolicyOutcome } from "../src/domain/types.js";
import { DEFAULT_WEIGHTS } from "../src/model/defaults.js";
import { scoreSignals } from "../src/model/logistic.js";
import { parseModelWeights } from "../src/model/schema.js";
import { makeRepo, type TestRepo } from "./helpers/repo.js";

const POLICY: PolicyOutcome = { tier: "green", decision: "auto-approve", reasons: [], rules: [], hardBlocked: false, sampled: false, mergeMethod: "queue", suggestedReviewers: [], landingDelayMinutes: 0 };
vi.mock("../src/policy/gate.js", () => ({ decide: vi.fn(() => POLICY) }));
vi.mock("../src/brief/build.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/brief/build.js")>();
  return { ...mod, buildBrief: vi.fn(mod.buildBrief) };
});

const { decide } = await import("../src/policy/gate.js");
const { buildBrief } = await import("../src/brief/build.js");
const { scoreDiff } = await import("../src/engine.js");

const CLAUDE = "feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>";
const DEPENDABOT = { name: "dependabot[bot]", email: "49699333+dependabot[bot]@users.noreply.github.com" };

describe("scoreDiff humanReviewReason", () => {
  it("makes the decision human-review with the reason first, and leaves it alone when absent", async () => {
    const repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "base");
    repo.commit({ "a.ts": "2\n" }, "change");
    const options = { repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config: defaultConfig(), llm: null, graph: null } as const;
    vi.mocked(decide).mockReturnValueOnce({ ...POLICY, reasons: ["low risk"] });
    const plain = await scoreDiff(options);
    expect(plain.policy.decision).toBe("auto-approve");
    vi.mocked(decide).mockReturnValueOnce({ ...POLICY, reasons: ["low risk"] });
    const forced = await scoreDiff({ ...options, humanReviewReason: "fork pull request" });
    expect(forced.policy.decision).toBe("human-review");
    expect(forced.policy.reasons).toEqual(["fork pull request", "low risk"]);
    expect(forced.score).toBe(plain.score);
    repo.cleanup();
  });
});

describe("scoreDiff source", () => {
  let repo: TestRepo;
  beforeEach(() => {
    repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "base");
  });
  afterEach(() => {
    repo.cleanup();
    vi.clearAllMocks();
  });

  const score = (head: string, account?: { login: string; type?: string }) =>
    scoreDiff({ repoDir: repo.dir, base: "main", head, config: defaultConfig(), llm: null, graph: null, account });
  const gateInput = () => vi.mocked(decide).mock.calls[0]![0] as unknown as Record<string, unknown>;

  it("classifies the PR from its own commits only and hands the gate the source and the PR's shas", async () => {
    repo.commit({ "a.ts": "2\n" }, CLAUDE); // on the base branch: does not count
    repo.git("checkout", "-q", "-b", "side");
    const s1 = repo.commit({ "a.ts": "3\n" }, "human work");
    repo.git("checkout", "-q", "main");
    repo.commit({ "b.ts": "1\n" }, "more base");
    repo.git("checkout", "-q", "side");
    repo.git("merge", "-q", "--no-edit", "main");
    const s2 = repo.commit({ "a.ts": "4\n" }, CLAUDE);

    const r = await score("side");
    expect(r.source).toEqual({ kind: "agent", name: "Claude Code", evidence: [`commit ${s2.slice(0, 7)}: trailer "Co-Authored-By: Claude <noreply@anthropic.com>"`], verified: false, floor: "human" });
    expect(gateInput().source).toEqual(r.source);
    // Newest first, merges left out.
    expect(gateInput().prCommits).toEqual([s2, s1]);
  });

  it("is human for a plain branch", async () => {
    repo.git("checkout", "-q", "-b", "side");
    repo.commit({ "a.ts": "3\n" }, "human work");
    expect((await score("side")).source).toEqual({ kind: "human", name: "human", evidence: [], verified: false, floor: "human" });
  });

  it("takes the PR account from the Action over the commits", async () => {
    repo.git("checkout", "-q", "-b", "side");
    repo.commit({ "a.ts": "3\n" }, "chore: bump", DEPENDABOT);
    expect((await score("side")).source).toMatchObject({ kind: "bot", name: "dependabot[bot]", verified: false });
    expect((await score("side", { login: "dependabot[bot]", type: "Bot" })).source).toMatchObject({ kind: "bot", verified: true });
  });

  it("hands the gate the Action's unverified bot commits, and none when the caller gives none", async () => {
    repo.git("checkout", "-q", "-b", "side");
    const sha = repo.commit({ "a.ts": "3\n" }, "chore: bump", DEPENDABOT);
    const flagged = [{ sha, claimed: "dependabot[bot]", problem: "GitHub has not verified its signature" }];
    await scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config: defaultConfig(), llm: null, graph: null, unverifiedBotCommits: flagged });
    expect(gateInput().unverifiedBotCommits).toEqual(flagged);
    vi.mocked(decide).mockClear();
    await score("side");
    expect(gateInput().unverifiedBotCommits).toBeUndefined();
  });

  it("gives config and agent changes no weight in the default model or in a model file from before the signals", async () => {
    repo.git("checkout", "-q", "-b", "side");
    repo.commit({ "infra/main.tf": "a = 1\n" }, CLAUDE);
    const oldModel = { ...DEFAULT_WEIGHTS, weights: { ...DEFAULT_WEIGHTS.weights, "size.churn": 0.5 } };
    expect(Object.keys(oldModel.weights).filter((id) => id === "paths.config" || id.startsWith("source."))).toEqual([]);
    expect(parseModelWeights(JSON.stringify(oldModel))).toEqual({ model: oldModel });
    for (const model of [DEFAULT_WEIGHTS, oldModel]) {
      const result = await scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config: defaultConfig(), llm: null, graph: null, model });
      const isNew = (id: string) => id === "paths.config" || id.startsWith("source.");
      const added = result.signals.filter((signal) => isNew(signal.id));
      expect(added.map(({ id, value }) => [id, value])).toEqual([["paths.config", 1], ["source.agent", 1], ["source.bot", 0]]);
      const without = scoreSignals(result.signals.filter((signal) => !isNew(signal.id)), model);
      expect(result.score).toBe(without.score);
      expect(result.contributions).toEqual(without.contributions);
    }
  });

  it("does not list an unknown signal the model has no weight for: it is not counted as risk", async () => {
    repo.git("checkout", "-q", "-b", "side");
    repo.commit({ "a.ts": "3\n" }, "human work");
    const scoreWithoutCommits = (model: ModelWeights) =>
      scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config: defaultConfig(), llm: null, graph: null, model, pullRequestCommits: [] });
    expect((await scoreWithoutCommits(DEFAULT_WEIGHTS)).unknowns).not.toContain("source.agent");
    const weighing = { ...DEFAULT_WEIGHTS, weights: { ...DEFAULT_WEIGHTS.weights, "source.agent": 0.4 } };
    expect((await scoreWithoutCommits(weighing)).unknowns).toContain("source.agent");
  });

  it("scores a root commit against the empty tree", async () => {
    repo.git("checkout", "-q", "--orphan", "fresh");
    const root = repo.commit({ "z.ts": "1\n" }, CLAUDE);
    const { EMPTY_TREE } = await import("../src/git/diff.js");
    const r = await scoreDiff({ repoDir: repo.dir, base: EMPTY_TREE, head: root, config: defaultConfig(), llm: null, graph: null });
    expect(r.source.kind).toBe("agent");
    expect(gateInput().prCommits).toEqual([root]);
  });

  it("bounds the PR's own commits by history.maxCommits when the base is the empty tree", async () => {
    repo.git("checkout", "-q", "--orphan", "fresh");
    repo.commit({ "z.ts": "1\n" }, "first");
    const top = repo.commit({ "z.ts": "2\n" }, "second");
    const { EMPTY_TREE } = await import("../src/git/diff.js");
    const config = parseConfig({ history: { maxCommits: 1 } });
    await scoreDiff({ repoDir: repo.dir, base: EMPTY_TREE, head: top, config, llm: null, graph: null });
    expect(gateInput().prCommits).toEqual([top]);
  });

  describe("per-source history", () => {
    const shas = () => (gateInput().history as HistoryIndex).commits.map((c) => c.sha);

    it("hands the gate the base tip's history when a source counts landed commits", async () => {
      repo.git("checkout", "-q", "-b", "side");
      repo.commit({ "a.ts": "3\n" }, "human work");
      repo.git("checkout", "-q", "main");
      const landedAfter = repo.commit({ "a.ts": "9\n" }, CLAUDE); // on base after the merge-base
      repo.git("checkout", "-q", "side");

      await scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config: defaultConfig(), llm: null, graph: null });
      expect(shas()).not.toContain(landedAfter);
      vi.clearAllMocks();

      const config = parseConfig({ sources: { agent: { dailyCap: 1 } } });
      await scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config, llm: null, graph: null });
      expect(shas()).toContain(landedAfter);
    });

    it("uses a given baseHistory as is", async () => {
      repo.git("checkout", "-q", "-b", "side");
      repo.commit({ "a.ts": "3\n" }, "human work");
      const baseHistory = { commits: [], fileCommits: () => [], fileCreator: () => undefined, authorCommitCount: () => 0 } satisfies HistoryIndex;
      const config = parseConfig({ sources: { agent: { dailyCap: 1 } } });
      await scoreDiff({ repoDir: repo.dir, base: "main", head: "side", config, llm: null, graph: null, baseHistory });
      expect(gateInput().history).toBe(baseHistory);
    });
  });
});

describe("scoreDiff brief option", () => {
  it("passes headInCheckout through to the brief builder", async () => {
    const repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "base");
    repo.commit({ "a.ts": "2\n" }, "change");
    await scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config: defaultConfig(), llm: null, graph: null, brief: { headInCheckout: false } });
    expect(vi.mocked(buildBrief).mock.lastCall?.[2]).toMatchObject({ headInCheckout: false });
    repo.cleanup();
  });

  it("omits .brief by default, and attaches a v1 ReviewBrief when opts.brief is set, without changing the score", async () => {
    const repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "base");
    repo.commit({ "a.ts": "2\n" }, "change");
    const config = defaultConfig();
    const plain = await scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config, llm: null, graph: null });
    expect(plain.brief).toBeUndefined();
    expect("brief" in plain).toBe(false);

    const withBrief = await scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config, llm: null, graph: null, brief: { maxTokens: 500 } });
    expect(withBrief.brief?.version).toBe(1);
    expect(withBrief.brief?.budget.maxTokens).toBe(500);
    expect(withBrief.score).toBe(plain.score);

    const fromConfig = await scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config: parseConfig({ brief: { maxTokens: 900 } }), llm: null, graph: null, brief: {} });
    expect(fromConfig.brief?.budget.maxTokens).toBe(900);
    repo.cleanup();
  });

  it("hands a brief failure to opts.brief.onError and returns the scored result without a brief; without onError it propagates", async () => {
    const repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "base");
    repo.commit({ "a.ts": "2\n" }, "change");
    const config = defaultConfig();
    const onError = vi.fn();
    vi.mocked(buildBrief).mockRejectedValueOnce(new Error("boom"));
    const degraded = await scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config, llm: null, graph: null, brief: { onError } });
    expect(degraded.brief).toBeUndefined();
    expect(degraded.tier).toBe("green");
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("boom"));

    vi.mocked(buildBrief).mockRejectedValueOnce(new Error("boom"));
    await expect(scoreDiff({ repoDir: repo.dir, base: "HEAD~1", head: "HEAD", config, llm: null, graph: null, brief: {} })).rejects.toThrow("boom");
    repo.cleanup();
  });
});
