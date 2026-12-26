import type { CommitIdentity } from "../git/identities.js";

/**
 * Supply-chain rule R7, `identity.unverified-bot`: a commit that claims to be made by a bot, which
 * GitHub does not confirm. Anyone can write `renovate[bot]` as a commit's author; the tj-actions
 * compromise (CVE-2025-30066) used exactly such a commit. Only GitHub knows which account made a
 * commit, so the check needs the PR's commits from the GitHub API, and runs only in the Action.
 */

/** What GitHub's `GET /pulls/{n}/commits` says about one commit. */
export interface GitHubCommitView {
  sha: string;
  /** The account GitHub links the author's email to; undefined when it links none. */
  authorLogin?: string;
  /** The account GitHub links the committer's email to; undefined when it links none. */
  committerLogin?: string;
  /** GitHub's `commit.verification.verified`: the commit is signed, and the key belongs to its committer. */
  isVerified: boolean;
}

/** A commit that claims a bot identity GitHub does not confirm. */
export interface UnverifiedBotCommit {
  sha: string;
  /** The bot login claimed, when it is a well-formed login; else "a bot". Safe to show: never free text. */
  claimed: string;
  /** Why GitHub does not confirm it, in opendrs's own words. */
  problem: string;
}

const BOT_NAME = /\[bot\]$/i;
const BOT_EMAIL = /^(?:\d+\+)?([^@]*\[bot\])@users\.noreply\.github\.com$/i;
/** Dependabot and Renovate also commit under their bare names. */
const BARE_BOT_NAME = /^(dependabot|renovate)$/i;
/** A GitHub App's bot login: what a claimed name must look like before opendrs repeats it. */
const WELL_FORMED_LOGIN = /^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/i;
/** GitHub's own committer for commits it signs (web edits, merges, and API commits by apps). */
const GITHUB_COMMITTER = "web-flow";

/**
 * Lists the bot logins that a name and email claim.
 *
 * @param name - The author's or committer's name.
 * @param email - The author's or committer's email.
 * @returns The claimed logins, lower-case; empty when neither claims a bot.
 */
export function claimedBotLogins(name: string, email: string): string[] {
  const claims = new Set<string>();
  const trimmedName = name.trim();
  if (BOT_NAME.test(trimmedName)) claims.add(trimmedName.toLowerCase());
  if (BARE_BOT_NAME.test(trimmedName)) claims.add(`${trimmedName.toLowerCase()}[bot]`);
  const emailLogin = BOT_EMAIL.exec(email.trim())?.[1];
  if (emailLogin !== undefined) claims.add(emailLogin.toLowerCase());
  return [...claims];
}

const sameLogin = (login: string | undefined, claimed: string) => login !== undefined && login.toLowerCase() === claimed;

/**
 * Finds the PR's commits that claim a bot identity which GitHub does not confirm. A claim holds when
 * GitHub links the claimed role to that bot's account, the commit is verified, and its committer is
 * the bot or GitHub itself (a person who signs a commit with their own key, under a bot's name, is
 * verified as themselves, not as the bot).
 *
 * @param commits - Every commit the PR adds, as git records it.
 * @param github - GitHub's view of the PR's commits by sha, or undefined when they could not be listed.
 * GitHub lists at most 250, so a commit can be missing from it.
 * @returns One entry per commit that claims a bot GitHub does not confirm, in the order given.
 */
export function findUnverifiedBotCommits(commits: readonly CommitIdentity[], github: ReadonlyMap<string, GitHubCommitView> | undefined): UnverifiedBotCommit[] {
  const findings: UnverifiedBotCommit[] = [];
  for (const commit of commits) {
    const authorClaims = claimedBotLogins(commit.authorName, commit.authorEmail);
    const committerClaims = claimedBotLogins(commit.committerName, commit.committerEmail);
    const claims = [...new Set([...authorClaims, ...committerClaims])];
    if (claims.length === 0) continue;
    const claimed = claims.length === 1 && WELL_FORMED_LOGIN.test(claims[0]!) ? claims[0]! : "a bot";
    const problem = whyUnconfirmed(authorClaims, committerClaims, github === undefined ? undefined : github.get(commit.sha), github !== undefined);
    if (problem !== undefined) findings.push({ sha: commit.sha, claimed, problem });
  }
  return findings;
}

/**
 * Says why GitHub does not confirm a commit's bot claims.
 *
 * @param authorClaims - The bot logins the author's name and email claim.
 * @param committerClaims - The bot logins the committer's name and email claim.
 * @param view - GitHub's view of the commit, if it listed it.
 * @param couldList - Whether GitHub's list of the PR's commits could be read at all.
 * @returns The reason, or undefined when GitHub confirms every claim.
 */
function whyUnconfirmed(authorClaims: string[], committerClaims: string[], view: GitHubCommitView | undefined, couldList: boolean): string | undefined {
  if (!couldList) return "the PR's commits could not be read from GitHub";
  if (view === undefined) return "GitHub does not list it among the PR's commits";
  if (authorClaims.length > 1 || committerClaims.length > 1) return "it names more than one bot";
  const [authorClaim] = authorClaims;
  const [committerClaim] = committerClaims;
  if (authorClaim !== undefined && !sameLogin(view.authorLogin, authorClaim)) {
    return view.authorLogin === undefined ? "GitHub links its author to no account" : "GitHub links its author to another account";
  }
  if (committerClaim !== undefined && !sameLogin(view.committerLogin, committerClaim)) {
    return view.committerLogin === undefined ? "GitHub links its committer to no account" : "GitHub links its committer to another account";
  }
  if (!view.isVerified) return "GitHub has not verified its signature";
  const bot = authorClaim ?? committerClaim!;
  if (!sameLogin(view.committerLogin, bot) && !sameLogin(view.committerLogin, GITHUB_COMMITTER)) {
    return "it was committed by an account other than the bot or GitHub";
  }
  return undefined;
}
