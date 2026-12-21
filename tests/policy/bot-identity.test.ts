import { describe, expect, it } from "vitest";
import type { CommitIdentity } from "../../src/git/identities.js";
import { claimedBotLogins, findUnverifiedBotCommits, type GitHubCommitView } from "../../src/policy/bot-identity.js";

const RENOVATE = { name: "renovate[bot]", email: "29139614+renovate[bot]@users.noreply.github.com" };
const DEPENDABOT = { name: "dependabot[bot]", email: "49699333+dependabot[bot]@users.noreply.github.com" };
const GITHUB = { name: "GitHub", email: "noreply@github.com" };
const PERSON = { name: "Mallory", email: "mallory@example.com" };

const commit = (sha: string, author: { name: string; email: string }, committer = author): CommitIdentity => ({
  sha,
  authorName: author.name,
  authorEmail: author.email,
  committerName: committer.name,
  committerEmail: committer.email,
});
const views = (...list: GitHubCommitView[]) => new Map(list.map((view) => [view.sha, view]));
const sha = (character: string) => character.repeat(40);

describe("claimedBotLogins", () => {
  it.each([
    ["renovate[bot]", "29139614+renovate[bot]@users.noreply.github.com", ["renovate[bot]"]],
    ["dependabot[bot]", "x@example.com", ["dependabot[bot]"]],
    ["Someone", "49699333+dependabot[bot]@users.noreply.github.com", ["dependabot[bot]"]],
    ["dependabot", "x@example.com", ["dependabot[bot]"]],
    ["Renovate", "x@example.com", ["renovate[bot]"]],
    ["evil[bot]", "29139614+renovate[bot]@users.noreply.github.com", ["evil[bot]", "renovate[bot]"]],
  ])("reads the bot that %s <%s> claims", (name, email, expected) => {
    expect(claimedBotLogins(name, email)).toEqual(expected);
  });

  it.each([
    ["Mallory", "mallory@example.com"],
    ["GitHub", "noreply@github.com"],
    ["Renovate Bot", "bot@renovateapp.com"],
    ["robot", "1+robot@users.noreply.github.com"],
  ])("finds no claim in %s <%s>", (name, email) => {
    expect(claimedBotLogins(name, email)).toEqual([]);
  });
});

describe("findUnverifiedBotCommits", () => {
  it("confirms a Dependabot commit that GitHub signed and links to the bot", () => {
    const found = findUnverifiedBotCommits(
      [commit(sha("a"), DEPENDABOT, GITHUB)],
      views({ sha: sha("a"), authorLogin: "dependabot[bot]", committerLogin: "web-flow", isVerified: true }),
    );
    expect(found).toEqual([]);
  });

  it("confirms a bot commit that the bot both authored and committed", () => {
    const found = findUnverifiedBotCommits([commit(sha("a"), RENOVATE)], views({ sha: sha("a"), authorLogin: "renovate[bot]", committerLogin: "renovate[bot]", isVerified: true }));
    expect(found).toEqual([]);
  });

  it("ignores commits that claim no bot, whatever GitHub says", () => {
    expect(findUnverifiedBotCommits([commit(sha("a"), PERSON)], undefined)).toEqual([]);
    expect(findUnverifiedBotCommits([commit(sha("a"), PERSON)], views())).toEqual([]);
  });

  it("flags the tj-actions commit: renovate[bot] by name and email, but not signed", () => {
    // GitHub links the noreply email to the bot's account whoever typed it, so only the signature tells.
    const found = findUnverifiedBotCommits([commit(sha("a"), RENOVATE)], views({ sha: sha("a"), authorLogin: "renovate[bot]", committerLogin: "renovate[bot]", isVerified: false }));
    expect(found).toEqual([{ sha: sha("a"), claimed: "renovate[bot]", problem: "GitHub has not verified its signature" }]);
  });

  it("flags a bot name that GitHub links to another account, or to none", () => {
    const fake = { name: "dependabot[bot]", email: "mallory@example.com" };
    const commits = [commit(sha("a"), fake, GITHUB), commit(sha("b"), fake, GITHUB)];
    const found = findUnverifiedBotCommits(
      commits,
      views(
        { sha: sha("a"), authorLogin: "mallory", committerLogin: "web-flow", isVerified: true },
        { sha: sha("b"), committerLogin: "web-flow", isVerified: true },
      ),
    );
    expect(found.map((finding) => finding.problem)).toEqual(["GitHub links its author to another account", "GitHub links its author to no account"]);
  });

  it("flags a bot commit signed by a person with their own key", () => {
    // Verified, but as Mallory, the committer: the bot made no part of it.
    const found = findUnverifiedBotCommits(
      [commit(sha("a"), RENOVATE, PERSON)],
      views({ sha: sha("a"), authorLogin: "renovate[bot]", committerLogin: "mallory", isVerified: true }),
    );
    expect(found).toEqual([{ sha: sha("a"), claimed: "renovate[bot]", problem: "it was committed by an account other than the bot or GitHub" }]);
  });

  it("flags a committer that claims a bot GitHub does not link it to", () => {
    const found = findUnverifiedBotCommits(
      [commit(sha("a"), PERSON, { name: "github-actions[bot]", email: "41898282+github-actions[bot]@users.noreply.github.com" })],
      views({ sha: sha("a"), authorLogin: "mallory", committerLogin: undefined, isVerified: false }),
    );
    expect(found).toEqual([{ sha: sha("a"), claimed: "github-actions[bot]", problem: "GitHub links its committer to no account" }]);
  });

  it("flags a commit that names two different bots", () => {
    const found = findUnverifiedBotCommits(
      [commit(sha("a"), { name: "dependabot[bot]", email: RENOVATE.email })],
      views({ sha: sha("a"), authorLogin: "renovate[bot]", committerLogin: "renovate[bot]", isVerified: true }),
    );
    expect(found).toEqual([{ sha: sha("a"), claimed: "a bot", problem: "it names more than one bot" }]);
  });

  it("flags a bot claim GitHub does not list (it lists at most 250 commits), or when the list could not be read", () => {
    expect(findUnverifiedBotCommits([commit(sha("a"), DEPENDABOT, GITHUB)], views())[0]!.problem).toBe("GitHub does not list it among the PR's commits");
    expect(findUnverifiedBotCommits([commit(sha("a"), DEPENDABOT, GITHUB)], undefined)[0]!.problem).toBe("the PR's commits could not be read from GitHub");
  });

  it("never repeats a claimed name that is not a well-formed bot login", () => {
    const odd = { name: "@everyone <b>hi</b> [bot]", email: "x@example.com" };
    const found = findUnverifiedBotCommits([commit(sha("a"), odd)], views({ sha: sha("a"), isVerified: false }));
    expect(found[0]!.claimed).toBe("a bot");
  });

  it("compares logins without regard to case", () => {
    const found = findUnverifiedBotCommits(
      [commit(sha("a"), { name: "Dependabot[bot]", email: "x@example.com" }, GITHUB)],
      views({ sha: sha("a"), authorLogin: "dependabot[bot]", committerLogin: "web-flow", isVerified: true }),
    );
    expect(found).toEqual([]);
  });
});
