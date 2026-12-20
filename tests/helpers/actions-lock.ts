import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { parse } from "yaml";

/** One action in `.github/workflows/actions.lock`: the tag it was locked from and the commit Actions runs. */
export interface LockedAction {
  ref: string;
  commit: string;
  owner_id: number;
  repo_id: number;
}

/** `.github/workflows/actions.lock`, written by GitHub's `gh actions-lock`. */
export interface ActionsLockfile {
  version: string;
  workflows: Record<string, string[]>;
  dependencies: Record<string, LockedAction>;
}

/** The repository's Actions lockfile, parsed. */
export const actionsLockfile: ActionsLockfile = parse(readFileSync(new URL("../../.github/workflows/actions.lock", import.meta.url), "utf8"));

/**
 * Checks that a step's `uses:` runs one fixed, reviewed commit: either a full commit SHA, or a tag
 * that the lockfile records for this workflow, with its commit. Actions runs the locked commit even
 * if the tag moves, and refuses to start a workflow that uses an action the lockfile does not list.
 *
 * @param workflowPath - The workflow's path from the repository root, as the lockfile names it.
 * @param uses - The step's `uses:` value, such as `actions/checkout@v7.0.1`.
 */
export function expectFixedCommit(workflowPath: string, uses: string): void {
  if (/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/.test(uses)) return;
  const match = /^([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@(v\d+\.\d+\.\d+)$/.exec(uses);
  expect(match, `${workflowPath}: ${uses} is neither a full commit SHA nor a full version tag`).not.toBeNull();
  const key = `${match![1]}@${match![2]}`;
  expect(actionsLockfile.workflows[workflowPath] ?? [], `${workflowPath}: ${key} is not in actions.lock`).toContain(key);
  expect(actionsLockfile.dependencies[key]?.commit, `${key} has no locked commit`).toMatch(/^sha1-[0-9a-f]{40}$/);
}
