import { afterEach, describe, expect, it } from "vitest";
import { readCommitIdentities } from "../../src/git/identities.js";
import { makeRepo, type TestRepo } from "../helpers/repo.js";

const ALICE = { name: "Alice", email: "alice@example.com" };
const RENOVATE = { name: "renovate[bot]", email: "29139614+renovate[bot]@users.noreply.github.com" };

describe("readCommitIdentities", () => {
  let repo: TestRepo;
  afterEach(() => repo?.cleanup());

  it("reads the author and committer of each commit the head adds, newest first", async () => {
    repo = makeRepo();
    const base = repo.commit({ "a.ts": "1\n" }, "base", ALICE);
    const first = repo.commit({ "a.ts": "2\n" }, "bump", RENOVATE);
    repo.git("-c", "user.name=Mallory", "-c", "user.email=mallory@example.com", "commit", "-q", "--allow-empty", "--author=renovate[bot] <x@example.com>", "-m", "second");
    const second = repo.git("rev-parse", "HEAD").trim();
    expect(await readCommitIdentities(repo.dir, base, second)).toEqual([
      { sha: second, authorName: "renovate[bot]", authorEmail: "x@example.com", committerName: "Mallory", committerEmail: "mallory@example.com" },
      { sha: first, authorName: RENOVATE.name, authorEmail: RENOVATE.email, committerName: RENOVATE.name, committerEmail: RENOVATE.email },
    ]);
  });

  it("includes merge commits, which a forged bot identity can hide in too", async () => {
    repo = makeRepo();
    const base = repo.commit({ "a.ts": "1\n" }, "base", ALICE);
    repo.git("checkout", "-q", "-b", "side");
    repo.commit({ "b.ts": "1\n" }, "side", ALICE);
    repo.git("checkout", "-q", "-");
    repo.commit({ "c.ts": "1\n" }, "main", ALICE);
    repo.git("-c", "user.name=dependabot[bot]", "-c", "user.email=x@example.com", "merge", "-q", "--no-edit", "side");
    const head = repo.git("rev-parse", "HEAD").trim();
    const identities = await readCommitIdentities(repo.dir, base, head);
    expect(identities).toHaveLength(3);
    expect(identities[0]).toMatchObject({ sha: head, authorName: "dependabot[bot]", committerName: "dependabot[bot]" });
  });

  it("returns nothing when the head adds no commits", async () => {
    repo = makeRepo();
    const base = repo.commit({ "a.ts": "1\n" }, "base", ALICE);
    expect(await readCommitIdentities(repo.dir, base, base)).toEqual([]);
  });
});
