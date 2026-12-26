import { git } from "./exec.js";

/** The author and committer a commit names, as git records them. Both are whatever the commit's maker typed. */
export interface CommitIdentity {
  sha: string;
  authorName: string;
  authorEmail: string;
  committerName: string;
  committerEmail: string;
}

const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const FIELDS_PER_COMMIT = 5;

/**
 * Reads the author and committer of every commit on `head` that is not on `base`, merges included:
 * the commits a PR adds.
 *
 * @param repoDir - The repository.
 * @param baseSha - The PR's base commit.
 * @param headSha - The PR's head commit.
 * @returns One identity per commit, newest first.
 * @throws {@link OpendrsError} If git cannot read the commits.
 */
export async function readCommitIdentities(repoDir: string, baseSha: string, headSha: string): Promise<CommitIdentity[]> {
  // NUL separates fields and commits; git never writes one inside a name or email.
  const output = await git(repoDir, ["log", "-z", "--no-show-signature", "--format=%H%x00%an%x00%ae%x00%cn%x00%ce", "--end-of-options", `${baseSha}..${headSha}`]);
  const fields = output.split("\0");
  const identities: CommitIdentity[] = [];
  for (let i = 0; i + FIELDS_PER_COMMIT <= fields.length; i += FIELDS_PER_COMMIT) {
    const [sha = "", authorName = "", authorEmail = "", committerName = "", committerEmail = ""] = fields.slice(i, i + FIELDS_PER_COMMIT);
    const trimmedSha = sha.trim();
    if (SHA.test(trimmedSha)) identities.push({ sha: trimmedSha, authorName, authorEmail, committerName, committerEmail });
  }
  return identities;
}
