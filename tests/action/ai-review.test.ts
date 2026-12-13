import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_REVIEW_THREAD_PAGES, readAiReviewFindings } from "../../src/action/ai-review.js";
import { FORK_COMMENT_CLIENT_METHODS } from "../../src/action/fork-comment.js";
import { FORK_SCORE_CLIENT_METHODS } from "../../src/action/fork-score.js";
import { GitHubClient, GitHubError } from "../../src/action/github.js";
import { createWorkflowIO } from "../../src/action/workflow.js";
import { API, reviewThread, reviewThreadsPage } from "./fake-github.js";

const AUTHOR = "octocat";
const REVIEWERS = ["coderabbitai", "chatgpt-codex-connector[bot]"];

/**
 * Reads the findings from canned GraphQL replies.
 *
 * @param replies - One reply per page, in order; an Error is thrown instead of returned.
 * @param author - The pull request author's login, or null when GitHub reports none.
 * @returns The findings, the log, and the client method that was called.
 */
async function readFindings(replies: unknown[], author: string | null = AUTHOR) {
  const pending = [...replies];
  const readReviewThreadsPage = vi.fn(async (_pullNumber: number, _cursor: string | null): Promise<unknown> => {
    const reply = pending.length > 1 ? pending.shift() : pending[0];
    if (reply instanceof Error) throw reply;
    return reply;
  });
  let log = "";
  const io = createWorkflowIO({}, (text) => void (log += text));
  const findings = await readAiReviewFindings({ readReviewThreadsPage }, io, 7, author ?? undefined, REVIEWERS);
  return { findings, log, readReviewThreadsPage };
}

const bot = (login: string) => ({ __typename: "Bot", login });
const user = (login: string) => ({ __typename: "User", login });

afterEach(() => vi.unstubAllGlobals());

describe("which threads count", () => {
  it("counts open threads from the named bots, with or without [bot] in the config", async () => {
    const { findings } = await readFindings([
      reviewThreadsPage([reviewThread(bot("coderabbitai")), reviewThread(bot("chatgpt-codex-connector")), reviewThread(bot("some-linter"))]),
    ]);
    expect(findings).toEqual({ openThreads: 2, unconfirmedThreads: 0 });
  });

  it("never matches a human account, even one with the reviewer's exact name", async () => {
    const { findings } = await readFindings([
      reviewThreadsPage([reviewThread(user("coderabbitai")), reviewThread(user("CodeRabbitAI")), reviewThread({ __typename: "Organization", login: "coderabbitai" })]),
    ]);
    expect(findings).toEqual({ openThreads: 0, unconfirmedThreads: 0 });
  });

  it("never matches a bot with a similar name", async () => {
    const { findings } = await readFindings([reviewThreadsPage(["coderabbitai2", "my-coderabbitai", "coderabbit-ai"].map((login) => reviewThread(bot(login))))]);
    expect(findings).toEqual({ openThreads: 0, unconfirmedThreads: 0 });
  });
});

describe("who can clear a thread", () => {
  const resolvedBy = (login: string | null) => reviewThreadsPage([reviewThread(bot("coderabbitai"), { isResolved: true, resolvedBy: login === null ? null : { login } })]);

  it("clears a thread that a person other than the PR author resolved", async () => {
    expect((await readFindings([resolvedBy("maintainer")])).findings).toEqual({ openThreads: 0, unconfirmedThreads: 0 });
  });

  it.each([
    ["the PR author", AUTHOR],
    ["the PR author in other letter case", "OctoCat"],
    ["the reviewer itself, which an author can ask to resolve", "coderabbitai[bot]"],
    ["a workflow token, which anyone with write access can use", "github-actions[bot]"],
    ["nobody GitHub names", null],
  ])("still counts a thread resolved by %s", async (_, login) => {
    expect((await readFindings([resolvedBy(login)])).findings).toEqual({ openThreads: 0, unconfirmedThreads: 1 });
  });

  it("counts every resolved thread when GitHub does not name the PR's author", async () => {
    expect((await readFindings([resolvedBy("maintainer")], null)).findings).toEqual({ openThreads: 0, unconfirmedThreads: 1 });
  });
});

describe("pages", () => {
  it("follows the cursor and adds the pages up", async () => {
    const threads = Array.from({ length: 2 }, () => reviewThread(bot("coderabbitai")));
    const { findings, readReviewThreadsPage } = await readFindings([
      reviewThreadsPage([threads[0]], { totalCount: 2, endCursor: "CURSOR" }),
      reviewThreadsPage([threads[1]], { totalCount: 2 }),
    ]);
    expect(findings).toEqual({ openThreads: 2, unconfirmedThreads: 0 });
    expect(readReviewThreadsPage.mock.calls).toEqual([[7, null], [7, "CURSOR"]]);
  });

  it("stops at the page limit and reports unknown, never a partial count", async () => {
    const { findings, readReviewThreadsPage } = await readFindings([reviewThreadsPage([reviewThread(bot("coderabbitai"))], { totalCount: 99_999, endCursor: "AGAIN" })]);
    expect(findings).toHaveProperty("unreadable");
    expect(readReviewThreadsPage).toHaveBeenCalledTimes(MAX_REVIEW_THREAD_PAGES);
  });
});

describe("replies that cannot be trusted as complete", () => {
  const openThread = reviewThread(bot("coderabbitai"));
  it.each([
    ["a refused request", new GitHubError("Resource not accessible by integration", 403)],
    ["a server error", new GitHubError("Server Error", 502)],
    ["a timeout", new DOMException("timed out", "TimeoutError")],
    ["no data", undefined],
    ["null data", null],
    ["a pull request GitHub hides", { repository: { pullRequest: null } }],
    ["fewer threads than GitHub counted", reviewThreadsPage([], { totalCount: 3 })],
    ["a null thread", reviewThreadsPage([null])],
    ["a thread without its resolver field", reviewThreadsPage([{ isResolved: true, comments: openThread.comments }])],
    ["a thread without comments", reviewThreadsPage([{ ...openThread, comments: { nodes: [] } }])],
    ["a thread opened by a deleted account", reviewThreadsPage([reviewThread(null)])],
  ])("reports unknown, not zero, on %s", async (_, reply) => {
    const { findings, log } = await readFindings([reply]);
    expect(findings).toEqual({ unreadable: expect.any(String) });
    expect(log).toContain("::warning::");
    expect(log).toContain("pull-requests: read");
  });
});

describe("GitHubClient.readReviewThreadsPage", () => {
  it("asks for the opener and the resolver but never for the text of a comment", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: reviewThreadsPage([]) })));
    vi.stubGlobal("fetch", fetch);
    const client = new GitHubClient({ token: "t", apiUrl: API, graphqlUrl: `${API}/graphql`, owner: "o", repo: "r" });
    expect(await client.readReviewThreadsPage(7, "CURSOR")).toEqual(reviewThreadsPage([]));
    const { query, variables } = JSON.parse(String(fetch.mock.calls[0]![1].body)) as { query: string; variables: unknown };
    expect(variables).toEqual({ owner: "o", name: "r", number: 7, after: "CURSOR" });
    expect(query).toContain("resolvedBy");
    expect(query).not.toMatch(/\bbody|mutation/);
  });

  it("is not among the calls the fork modes can make", () => {
    expect([...FORK_SCORE_CLIENT_METHODS, ...FORK_COMMENT_CLIENT_METHODS]).not.toContain("readReviewThreadsPage");
  });
});
