// Minimal GitHub REST + GraphQL client over fetch, covering only what the action needs.

export class GitHubError extends Error {
  constructor(
    message: string,
    /** HTTP status; GraphQL FORBIDDEN errors map to 403. */
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/** Run `fn`; on a 403 call `onForbidden` and return undefined. Other errors propagate. */
export async function unlessForbidden<T>(fn: () => Promise<T>, onForbidden: (e: GitHubError) => void): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GitHubError && e.status === 403) {
      onForbidden(e);
      return undefined;
    }
    throw e;
  }
}

export interface GitHubUser {
  login: string;
  /** "Bot" for GitHub App installations such as GITHUB_TOKEN. */
  type?: string;
}

export interface IssueComment {
  id: number;
  body?: string | null;
  created_at?: string;
  user: GitHubUser | null;
  /** The web address that opens this comment on GitHub, such as `https://github.com/o/r/pull/7#issuecomment-2`. */
  comment_page_url?: string;
}

/** A comment as GitHub's REST API returns it, before {@link GitHubClient.listComments} renames `html_url` to `comment_page_url`. */
type IssueCommentFromGitHub = Omit<IssueComment, "comment_page_url"> & { html_url?: string };

export interface Review {
  id: number;
  body?: string | null;
  state: string;
  user: GitHubUser | null;
  commit_id: string;
}

/** GraphQL names GITHUB_TOKEN "github-actions" while REST shows "github-actions[bot]". */
const normaliseLogin = (login: string) => login.toLowerCase().replace(/\[bot\]$/, "");

export const sameLogin = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && normaliseLogin(a) === normaliseLogin(b);

/** The account GITHUB_TOKEN writes comments and reviews as, in REST responses. */
const GITHUB_ACTIONS_BOT = "github-actions[bot]";

/**
 * Whether `user` is this token's account. Callers also require the opendrs marker in the body.
 *
 * @param user - The author of a comment or review.
 * @param viewer - The token's login, or undefined when GitHub did not say.
 * @returns True for this token's account. With the login unknown only `github-actions[bot]` counts,
 *   so another bot's copy of the marker is never taken for opendrs's own.
 */
export function isSelf(user: GitHubUser | null, viewer: string | undefined): boolean {
  if (!user) return false;
  return viewer === undefined ? user.login === GITHUB_ACTIONS_BOT : sameLogin(user.login, viewer);
}

/** An entry of GET /pulls/{n}/commits. `author` is GitHub's verified email-to-account mapping. */
/** One entry of `GET /pulls/{n}/commits`: `author` and `committer` are the accounts GitHub links the commit's emails to. */
export interface PullCommit {
  sha: string;
  author: { login: string } | null;
  committer?: { login: string } | null;
  commit: { author: { email: string } | null; verification?: { verified: boolean } | null };
}

export type MergeMethod = "MERGE" | "SQUASH" | "REBASE";

/** The labels opendrs adds, with the colour and description they get when opendrs creates them. */
const OPENDRS_LABELS: Record<string, { color: string; description: string }> = {
  "risk:green": { color: "2ea44f", description: "opendrs: low-risk change" },
  "risk:yellow": { color: "fbca04", description: "opendrs: medium-risk change" },
  "risk:red": { color: "d73a4a", description: "opendrs: high-risk change" },
  "opendrs:landing": { color: "1d76db", description: "opendrs: approval is waiting out the landing delay" },
  "opendrs:hold": { color: "b60205", description: "opendrs: do not approve until this label is removed" },
  "opendrs:review-after-merge": { color: "5319e7", description: "opendrs: landed, needs a human review after merge" },
  "captain:careful": { color: "d93f0b", description: "opendrs: captain should review carefully" },
  "captain:standard": { color: "fbca04", description: "opendrs: captain standard review" },
  "captain:quick": { color: "0e8a16", description: "opendrs: captain quick confirm" },
};
/** The colour GitHub gives a label it creates on the fly when one is added that does not exist. */
const DEFAULT_LABEL_COLOR = "ededed";

/** How long one GitHub request may take. */
const REQUEST_TIMEOUT_MS = 30_000;

export interface GitHubClientOptions {
  token: string;
  apiUrl: string;
  graphqlUrl: string;
  owner: string;
  repo: string;
}

export class GitHubClient {
  /** opendrs labels already checked by `ensureLabel` in this run. */
  private readonly ensuredLabels = new Set<string>();

  constructor(private readonly opts: GitHubClientOptions) {}

  /**
   * Sends one request to GitHub with the token.
   *
   * @param method - The HTTP method.
   * @param url - The full URL.
   * @param body - A value to send as JSON, if any.
   * @param acceptedMediaType - The `accept` header; GitHub's JSON unless a caller needs raw bytes.
   * @returns The response, when its status is 2xx.
   * @throws {@link GitHubError} On any other status, with GitHub's message.
   * @throws A `TimeoutError` when GitHub does not answer within 30 seconds.
   */
  private async send(method: string, url: string, body?: unknown, acceptedMediaType = "application/vnd.github+json"): Promise<Response> {
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${this.opts.token}`,
        accept: acceptedMediaType,
        "x-github-api-version": "2022-11-28",
        "user-agent": "opendrs-action",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A hung request must fail the run (which then fails closed), not stall it until the job times out.
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = await res.json().then((d: { message?: string }) => d.message, () => undefined);
      throw new GitHubError(`GitHub ${method} ${new URL(url).pathname} failed: ${res.status} ${detail ?? res.statusText}`, res.status);
    }
    return res;
  }

  private rest<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.send(method, this.opts.apiUrl + path, body).then((r) => r.json() as Promise<T>);
  }

  private async paginate<T>(path: string, pick: (page: unknown) => T[] = (p) => p as T[]): Promise<T[]> {
    const all: T[] = [];
    let url: string | undefined = `${this.opts.apiUrl}${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    while (url) {
      const res = await this.send("GET", url);
      all.push(...pick(await res.json()));
      url = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return all;
  }

  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await this.send("POST", this.opts.graphqlUrl, { query, variables });
    const out = (await res.json()) as { data?: T; errors?: Array<{ type?: string; message: string }> };
    if (out.errors?.length) {
      const status = out.errors.some((e) => e.type === "FORBIDDEN") ? 403 : res.status;
      throw new GitHubError(`GitHub GraphQL failed: ${out.errors.map((e) => e.message).join("; ")}`, status);
    }
    return out.data as T;
  }

  private get repoPath() {
    return `/repos/${this.opts.owner}/${this.opts.repo}`;
  }

  /** Login of the token's own user, or undefined when neither GraphQL nor GET /user tells. */
  async viewerLogin(): Promise<string | undefined> {
    try {
      return (await this.graphql<{ viewer: { login: string } }>("query { viewer { login } }")).viewer.login;
    } catch {
      return this.rest<{ login: string }>("GET", "/user").then(
        (u) => u.login,
        () => undefined,
      );
    }
  }

  /**
   * Lists every comment on a pull request, oldest first.
   *
   * @param pr - The pull request number.
   * @returns The comments, with GitHub's `html_url` renamed to `comment_page_url`.
   */
  async listComments(pr: number): Promise<IssueComment[]> {
    const commentsFromGitHub = await this.paginate<IssueCommentFromGitHub>(`${this.repoPath}/issues/${pr}/comments`);
    return commentsFromGitHub.map(({ html_url: comment_page_url, ...commentFields }) => ({ ...commentFields, comment_page_url }));
  }
  async createComment(pr: number, body: string) {
    await this.rest("POST", `${this.repoPath}/issues/${pr}/comments`, { body });
  }
  async updateComment(id: number, body: string) {
    await this.rest("PATCH", `${this.repoPath}/issues/comments/${id}`, { body });
  }

  /**
   * Create a missing opendrs label with its colour, or recolour one GitHub auto-created in default
   * grey; a colour the user chose stays. Best-effort: adding the label works without it.
   */
  private async ensureLabel(name: string): Promise<void> {
    const want = OPENDRS_LABELS[name];
    if (!want || this.ensuredLabels.has(name)) return;
    this.ensuredLabels.add(name);
    const path = `${this.repoPath}/labels/${encodeURIComponent(name)}`;
    try {
      const existing = await this.rest<{ color: string }>("GET", path).catch((e: unknown) => {
        if (e instanceof GitHubError && e.status === 404) return undefined;
        throw e;
      });
      if (!existing) await this.rest("POST", `${this.repoPath}/labels`, { name, ...want });
      else if (existing.color.toLowerCase() === DEFAULT_LABEL_COLOR) await this.rest("PATCH", path, want);
    } catch (e) {
      if (!(e instanceof GitHubError)) throw e;
    }
  }

  async addLabels(pr: number, labels: string[]) {
    for (const label of labels) await this.ensureLabel(label);
    await this.rest("POST", `${this.repoPath}/issues/${pr}/labels`, { labels });
  }
  /** Removing a label the PR does not have (404) is not an error. */
  async removeLabel(pr: number, label: string) {
    try {
      await this.rest("DELETE", `${this.repoPath}/issues/${pr}/labels/${encodeURIComponent(label)}`);
    } catch (e) {
      if (!(e instanceof GitHubError && e.status === 404)) throw e;
    }
  }

  /** The PR's current head sha. */
  async pullHeadSha(pr: number): Promise<string> {
    return (await this.rest<{ head: { sha: string } }>("GET", `${this.repoPath}/pulls/${pr}`)).head.sha;
  }

  /**
   * Reads a list endpoint page by page, stopping at a page limit.
   *
   * @param path - The endpoint's path, with any query.
   * @param maxPages - The most pages (100 entries each) to request.
   * @returns The entries read, and whether that was the whole list.
   */
  private async paginateUpTo<Entry>(path: string, maxPages: number): Promise<{ entries: Entry[]; isComplete: boolean }> {
    const entries: Entry[] = [];
    let url: string | undefined = `${this.opts.apiUrl}${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    for (let page = 0; url && page < maxPages; page++) {
      const response = await this.send("GET", url);
      entries.push(...((await response.json()) as Entry[]));
      url = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return { entries, isComplete: url === undefined };
  }

  /**
   * Lists a pull request's comments, oldest first, up to a page limit.
   *
   * @param pullNumber - The pull request number.
   * @param maxPages - The most pages (100 comments each) to request.
   * @returns The comments read, and whether that was all of them.
   */
  async listPullRequestComments(pullNumber: number, maxPages: number): Promise<{ comments: IssueComment[]; isComplete: boolean }> {
    const { entries, isComplete } = await this.paginateUpTo<IssueCommentFromGitHub>(`${this.repoPath}/issues/${pullNumber}/comments`, maxPages);
    return { comments: entries.map(({ html_url: comment_page_url, ...commentFields }) => ({ ...commentFields, comment_page_url })), isComplete };
  }

  /**
   * Lists the open pull requests whose head is one branch of one account, up to a page limit.
   *
   * @param headOwner - The login that owns the head repository.
   * @param headBranch - The head branch name. A fork chooses it, so it is only ever sent URL-encoded.
   * @param maxPages - The most pages (100 pull requests each) to request.
   * @returns The pull requests as GitHub returns them, unchecked, and whether that was the whole list.
   */
  listOpenPullRequestsByHeadBranch(headOwner: string, headBranch: string, maxPages: number): Promise<{ entries: unknown[]; isComplete: boolean }> {
    const headFilter = encodeURIComponent(`${headOwner}:${headBranch}`);
    return this.paginateUpTo<unknown>(`${this.repoPath}/pulls?state=open&head=${headFilter}`, maxPages);
  }

  /**
   * Reads one pull request.
   *
   * @param pullNumber - The pull request number.
   * @returns The pull request as GitHub returns it, unchecked: the caller validates it.
   */
  readPullRequest(pullNumber: number): Promise<unknown> {
    return this.rest<unknown>("GET", `${this.repoPath}/pulls/${pullNumber}`);
  }

  /**
   * Compares two commits to find where the head's history left the base's.
   *
   * @param baseSha - The base commit hash.
   * @param headSha - The head commit hash.
   * @returns The comparison as GitHub returns it (`merge_base_commit` among it), unchecked.
   */
  compareBaseAndHeadCommits(baseSha: string, headSha: string): Promise<unknown> {
    return this.rest<unknown>("GET", `${this.repoPath}/compare/${baseSha}...${headSha}?per_page=1`);
  }

  /**
   * Lists the files a pull request changes, with each file's patch, stopping early on a huge one.
   *
   * @param pullNumber - The pull request number.
   * @param maxFiles - Stop asking for more pages once more than this many files have arrived.
   * @returns The files as GitHub returns them, unchecked. More than `maxFiles` entries means the list is incomplete.
   */
  async listPullRequestFiles(pullNumber: number, maxFiles: number): Promise<unknown[]> {
    const files: unknown[] = [];
    let url: string | undefined = `${this.opts.apiUrl}${this.repoPath}/pulls/${pullNumber}/files?per_page=100`;
    while (url && files.length <= maxFiles) {
      const response = await this.send("GET", url);
      files.push(...((await response.json()) as unknown[]));
      url = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    }
    return files;
  }

  /**
   * Downloads a git blob's bytes, giving up on one that is too big.
   *
   * @param blobSha - The blob's hash. The caller has checked that it is a hash.
   * @param maxBytes - The largest blob to download.
   * @returns The bytes, or undefined when the blob is larger than `maxBytes`.
   */
  async readBlobContent(blobSha: string, maxBytes: number): Promise<Buffer | undefined> {
    const response = await this.send("GET", `${this.opts.apiUrl}${this.repoPath}/git/blobs/${blobSha}`, undefined, "application/vnd.github.raw+json");
    const bodyReader = response.body?.getReader();
    if (!bodyReader) return undefined;
    if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await bodyReader.cancel();
      return undefined;
    }
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    for (;;) {
      const { done: isDone, value } = await bodyReader.read();
      if (isDone) break;
      receivedBytes += value.length;
      // The size header can be missing, so the stream is cut off at the cap as well.
      if (receivedBytes > maxBytes) {
        await bodyReader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }

  /** The PR's commits, oldest first (GitHub lists at most 250). */
  listPullCommits(pr: number) {
    return this.paginate<PullCommit>(`${this.repoPath}/pulls/${pr}/commits`);
  }

  /**
   * Reads one page of 100 review threads: who opened and who resolved each. Never asks for a comment's text.
   *
   * @param pullNumber - The pull request number.
   * @param cursor - The previous page's `endCursor`, or null for the first page.
   * @returns The reply as GitHub returns it, unchecked: the caller validates it.
   */
  readReviewThreadsPage(pullNumber: number, cursor: string | null): Promise<unknown> {
    return this.graphql<unknown>(
      `query($owner: String!, $name: String!, $number: Int!, $after: String) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            reviewThreads(first: 100, after: $after) {
              totalCount
              pageInfo { hasNextPage endCursor }
              nodes { isResolved resolvedBy { login } comments(first: 1) { nodes { author { __typename login } } } }
            }
          }
        }
      }`,
      { owner: this.opts.owner, name: this.opts.repo, number: pullNumber, after: cursor },
    );
  }

  listReviews(pr: number) {
    return this.paginate<Review>(`${this.repoPath}/pulls/${pr}/reviews`);
  }
  async approve(pr: number, commitId: string, body: string) {
    await this.rest("POST", `${this.repoPath}/pulls/${pr}/reviews`, { event: "APPROVE", commit_id: commitId, body });
  }
  async dismissReview(pr: number, reviewId: number, message: string) {
    await this.rest("PUT", `${this.repoPath}/pulls/${pr}/reviews/${reviewId}/dismissals`, { message, event: "DISMISS" });
  }
  /** GitHub answers 422 when a login is not a collaborator or is the PR's author. */
  async requestReviewers(pr: number, logins: string[]) {
    await this.rest("POST", `${this.repoPath}/pulls/${pr}/requested_reviewers`, { reviewers: logins });
  }

  /**
   * Name and app slug of the latest check runs that concluded success on exactly `sha`. Never counts
   * opendrs's own job: the names of this workflow run's (`ownRunId`) unfinished Actions jobs, opendrs
   * among them, are left out, in this run and in earlier ones.
   */
  async successfulChecks(sha: string, ownRunId?: string): Promise<Array<{ name: string; app?: string }>> {
    type Run = { name: string; head_sha: string; status: string; conclusion: string | null; details_url?: string | null; app?: { slug: string } | null };
    const runs = await this.paginate<Run>(`${this.repoPath}/commits/${sha}/check-runs?filter=latest`, (p) => (p as { check_runs: Run[] }).check_runs);
    const own = new Set(
      runs
        .filter((r) => ownRunId && r.status !== "completed" && r.app?.slug === "github-actions" && r.details_url?.includes(`/actions/runs/${ownRunId}/`))
        .map((r) => r.name),
    );
    return runs
      .filter((r) => r.head_sha === sha && r.conclusion === "success" && !own.has(r.name))
      .map((r) => ({ name: r.name, app: r.app?.slug }));
  }

  /** Parameters of the active ruleset `pull_request` rules on `branch` (readable with the default token). */
  async pullRequestRules(branch: string): Promise<Array<{ required_approving_review_count?: number; dismiss_stale_reviews_on_push?: boolean }>> {
    type Rule = { type: string; parameters?: { required_approving_review_count?: number; dismiss_stale_reviews_on_push?: boolean } };
    const rules = await this.paginate<Rule>(`${this.repoPath}/rules/branches/${encodeURIComponent(branch)}`);
    return rules.filter((r) => r.type === "pull_request").map((r) => r.parameters ?? {});
  }

  /** Classic branch protection's review settings; reading them needs administration read, which GITHUB_TOKEN lacks. */
  async classicReviewProtection(branch: string): Promise<{ dismiss_stale_reviews?: boolean; required_approving_review_count?: number } | undefined> {
    type Protection = { required_pull_request_reviews?: { dismiss_stale_reviews?: boolean; required_approving_review_count?: number } };
    return (await this.rest<Protection>("GET", `${this.repoPath}/branches/${encodeURIComponent(branch)}/protection`)).required_pull_request_reviews;
  }

  /** Whether `branch` has a merge queue, and the first merge method the repo allows. */
  async mergeSettings(branch: string): Promise<{ hasMergeQueue: boolean; method: MergeMethod }> {
    const { repository: r } = await this.graphql<{
      repository: { mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean; mergeQueue: { id: string } | null };
    }>(
      `query($owner: String!, $name: String!, $branch: String!) {
        repository(owner: $owner, name: $name) {
          mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
          mergeQueue(branch: $branch) { id }
        }
      }`,
      { owner: this.opts.owner, name: this.opts.repo, branch },
    );
    const method: MergeMethod = r.mergeCommitAllowed ? "MERGE" : r.squashMergeAllowed ? "SQUASH" : "REBASE";
    return { hasMergeQueue: r.mergeQueue !== null, method };
  }

  /** GitHub refuses both mutations when the PR head is no longer `expectedHeadOid`. */
  async enableAutoMerge(pullRequestId: string, mergeMethod: MergeMethod, expectedHeadOid: string) {
    await this.graphql(
      `mutation($id: ID!, $method: PullRequestMergeMethod, $head: GitObjectID!) {
        enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $head }) { clientMutationId }
      }`,
      { id: pullRequestId, method: mergeMethod, head: expectedHeadOid },
    );
  }

  async disableAutoMerge(pullRequestId: string) {
    await this.graphql(
      `mutation($id: ID!) {
        disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId }
      }`,
      { id: pullRequestId },
    );
  }

  async dequeue(pullRequestId: string) {
    await this.graphql(
      `mutation($id: ID!) {
        dequeuePullRequest(input: { id: $id }) { clientMutationId }
      }`,
      { id: pullRequestId },
    );
  }

  async enqueue(pullRequestId: string, expectedHeadOid: string) {
    await this.graphql(
      `mutation($id: ID!, $head: GitObjectID!) {
        enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { mergeQueueEntry { position } }
      }`,
      { id: pullRequestId, head: expectedHeadOid },
    );
  }
}
