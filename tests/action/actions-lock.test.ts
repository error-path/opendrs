import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { actionsLockfile, expectFixedCommit } from "../helpers/actions-lock.js";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** Every workflow file, as `.github/workflows/<name>.yml`. */
const workflowPaths = readdirSync(new URL("../../.github/workflows/", import.meta.url))
  .filter((name) => name.endsWith(".yml"))
  .map((name) => `.github/workflows/${name}`);

/** The dogfood workflow: it runs the base branch's copy of a local action, so it stays out of the lockfile. */
const DOGFOOD_WORKFLOW = ".github/workflows/opendrs.yml";

/** Every `uses:` of every step in a workflow. */
const usesOf = (path: string): string[] =>
  Object.values<{ steps?: Array<{ uses?: string }> }>(parse(read(path)).jobs).flatMap((job) => (job.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : [])));

describe("the Actions lockfile", () => {
  it("covers every workflow but the dogfood one, and every action they use", () => {
    expect(Object.keys(actionsLockfile.workflows).sort()).toEqual(workflowPaths.filter((path) => path !== DOGFOOD_WORKFLOW).sort());
    for (const path of Object.keys(actionsLockfile.workflows)) for (const uses of usesOf(path)) expectFixedCommit(path, uses);
  });

  it("records a full commit for every action, under the tag or commit it was locked from", () => {
    for (const [key, locked] of Object.entries(actionsLockfile.dependencies)) {
      expect(locked.commit, key).toMatch(/^sha1-[0-9a-f]{40}$/);
      // A nested action that another action pins by SHA is keyed by that SHA.
      const keyRef = key.slice(key.lastIndexOf("@") + 1);
      expect([locked.ref, locked.commit.slice("sha1-".length)], key).toContain(keyRef);
    }
  });

  it("leaves the dogfood workflow out: a $/ reference would run the PR's own copy of the opendrs pin", () => {
    expect(actionsLockfile.workflows[DOGFOOD_WORKFLOW]).toBeUndefined();
    const uses = usesOf(DOGFOOD_WORKFLOW);
    expect(uses).toContain("./.github/actions/opendrs-release");
    for (const action of uses.filter((value) => !value.startsWith("./"))) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(read(".github/actions/opendrs-release/action.yml")).toMatch(/error-path\/opendrs@[0-9a-f]{40} # v/);
  });
});
