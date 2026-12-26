import { describe, expect, it, vi } from "vitest";
import { run } from "./run-harness.js";

vi.mock("../../src/engine.js", () => ({ scoreDiff: vi.fn() }));
vi.mock("../../src/report/markdown.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/report/markdown.js")>()),
  renderMarkdown: vi.fn(() => "<!-- opendrs -->\n## Risk report"),
}));

const RENOVATE = { name: "renovate[bot]", email: "29139614+renovate[bot]@users.noreply.github.com" };
const renovateCommit = (sha: string, isVerified: boolean) => ({
  sha,
  author: { login: "renovate[bot]" },
  committer: { login: "renovate[bot]" },
  commit: { author: { email: RENOVATE.email }, verification: { verified: isVerified } },
});

describe("unverified bot identity (rule identity.unverified-bot)", () => {
  it("passes a renovate[bot] commit GitHub has not verified to the gate", async () => {
    const t = await run({ headAuthor: RENOVATE, gh: { commits: [] } });
    t.gh.commits = [renovateCommit(t.headSha, false)];
    await t.promise;
    expect(t.scoreArgs().unverifiedBotCommits).toEqual([{ sha: t.headSha, claimed: "renovate[bot]", problem: "GitHub has not verified its signature" }]);
  });

  it("passes nothing when GitHub confirms the bot", async () => {
    const t = await run({ headAuthor: RENOVATE, gh: { commits: [] } });
    t.gh.commits = [renovateCommit(t.headSha, true)];
    await t.promise;
    expect(t.scoreArgs().unverifiedBotCommits).toEqual([]);
  });

  it("passes nothing for a PR whose commits claim no bot", async () => {
    const t = await run();
    await t.promise;
    expect(t.scoreArgs().unverifiedBotCommits).toEqual([]);
  });

  it("flags a bot claim when the PR's commits cannot be read from GitHub", async () => {
    const t = await run({ headAuthor: RENOVATE, gh: { forbid: new Set(["listCommits"]) } });
    await t.promise;
    expect(t.scoreArgs().unverifiedBotCommits).toEqual([{ sha: t.headSha, claimed: "renovate[bot]", problem: "the PR's commits could not be read from GitHub" }]);
  });

  it("skips the check when the base branch's config turns it off", async () => {
    const t = await run({ baseConfig: { autoApprove: { enabled: true }, supplyChain: { botIdentity: "off" } }, headAuthor: RENOVATE, gh: { commits: [] } });
    t.gh.commits = [renovateCommit(t.headSha, false)];
    await t.promise;
    expect(t.scoreArgs().unverifiedBotCommits).toEqual([]);
  });
});
