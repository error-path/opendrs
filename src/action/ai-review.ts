import { z } from "zod";
import type { AiReviewFindings } from "../domain/types.js";
import { OpendrsError } from "../domain/types.js";
import { describeSchemaIssues } from "../domain/untrusted.js";
import { type GitHubClient, sameLogin } from "./github.js";
import type { WorkflowIO } from "./workflow.js";

/** The most pages of 100 review threads to read; a PR with more has unknown findings. */
export const MAX_REVIEW_THREAD_PAGES = 10;

const threadSchema = z.object({
  isResolved: z.boolean(),
  resolvedBy: z.object({ login: z.string() }).nullable(),
  // A thread whose opener GitHub does not name (a deleted account) could be a reviewer's, so it fails the check.
  comments: z.object({ nodes: z.tuple([z.object({ author: z.object({ __typename: z.string(), login: z.string() }) })]) }),
});
type ReviewThread = z.infer<typeof threadSchema>;

const pageSchema = z.object({
  repository: z.object({
    pullRequest: z.object({
      reviewThreads: z.object({
        totalCount: z.number().int().min(0),
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
        nodes: z.array(threadSchema),
      }),
    }),
  }),
});

/**
 * Reads all of a pull request's review threads.
 *
 * @param client - Reads one page at a time.
 * @param pullNumber - The pull request number.
 * @returns Every thread; a list that may be incomplete is an error, never a shorter list.
 * @throws {@link OpendrsError} If a reply is malformed, threads are missing, or there are too many pages.
 */
async function listReviewThreads(client: Pick<GitHubClient, "readReviewThreadsPage">, pullNumber: number): Promise<ReviewThread[]> {
  const threads: ReviewThread[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_REVIEW_THREAD_PAGES; page++) {
    const parsedPage = pageSchema.safeParse(await client.readReviewThreadsPage(pullNumber, cursor));
    if (!parsedPage.success) throw new OpendrsError(`GitHub's reply is not usable (${describeSchemaIssues(parsedPage.error.issues)})`, "io");
    const { totalCount, pageInfo, nodes } = parsedPage.data.repository.pullRequest.reviewThreads;
    threads.push(...nodes);
    if (!pageInfo.hasNextPage) {
      if (threads.length !== totalCount) throw new OpendrsError(`GitHub listed ${threads.length} of ${totalCount} threads`, "io");
      return threads;
    }
    cursor = pageInfo.endCursor;
  }
  throw new OpendrsError(`there are more than ${MAX_REVIEW_THREAD_PAGES * 100} threads`, "io");
}

/**
 * Whether a person other than the PR's author resolved a thread.
 *
 * GitHub lets the author resolve any thread on their own PR. A bot's resolution does not count
 * either: some reviewers resolve on a comment the author can write, and anyone with write access can
 * run a workflow that resolves as `github-actions[bot]`. GraphQL reports both kinds of resolver as
 * `User`, but only a bot's login ends in `[bot]`.
 *
 * @param thread - The thread.
 * @param authorLogin - The PR author's login, or undefined when GitHub does not name one.
 * @returns True only when the resolver is known and is neither the author nor a bot.
 */
function isClearedByAnotherPerson({ isResolved, resolvedBy }: ReviewThread, authorLogin: string | undefined): boolean {
  if (!isResolved || resolvedBy === null || authorLogin === undefined) return false;
  return !resolvedBy.login.endsWith("[bot]") && !sameLogin(resolvedBy.login, authorLogin);
}

/**
 * Counts the unresolved review threads that the configured AI reviewers opened on a pull request.
 *
 * A reviewer is matched by the bot account GitHub reports for the thread's first comment; the text of
 * a comment is never requested. Any failure gives `unreadable` instead of a count.
 *
 * @param client - Reads the threads.
 * @param io - The workflow log: a warning when the threads cannot be read.
 * @param pullNumber - The pull request number.
 * @param authorLogin - The PR author's login, whose own resolutions do not count.
 * @param reviewers - The app slugs from `aiReviewFindings.reviewers` on the base commit.
 * @returns The counts, or why there are none.
 */
export async function readAiReviewFindings(
  client: Pick<GitHubClient, "readReviewThreadsPage">,
  io: WorkflowIO,
  pullNumber: number,
  authorLogin: string | undefined,
  reviewers: readonly string[],
): Promise<AiReviewFindings> {
  try {
    const findings = (await listReviewThreads(client, pullNumber)).filter((thread) => {
      const { __typename: accountType, login } = thread.comments.nodes[0].author;
      return accountType === "Bot" && reviewers.some((reviewer) => sameLogin(reviewer, login)) && !isClearedByAnotherPerson(thread, authorLogin);
    });
    const openThreads = findings.filter((thread) => !thread.isResolved).length;
    return { openThreads, unconfirmedThreads: findings.length - openThreads };
  } catch (error) {
    io.warning(
      `Could not read the PR's review threads (${error instanceof Error ? error.message : String(error)}): the AI review findings count as unknown, ` +
        "so this PR needs a human. The job needs `pull-requests: read`.",
    );
    return { unreadable: "the PR's review threads could not be read (see the job log)" };
  }
}
