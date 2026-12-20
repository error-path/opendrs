import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { WORKFLOW_TEMPLATE } from "../../src/cli/templates.js";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

/** The pages that teach adopters how to write the workflow, and what `opendrs init` writes. */
const DOC_FILES = ["README.md", "docs/github-action.md", "docs/auto-approve.md", "docs/llm-reviewers.md"];

/** Every YAML block in a page. `\r?`: a Windows checkout uses CRLF. */
const yamlBlocks = (text: string) => [...text.matchAll(/```yaml\r?\n([\s\S]*?)```/g)].map((match) => match[1]!);

/** Each source's name, with its YAML: every block of each page, then the init template. */
const sources: Array<[string, string]> = [
  ...DOC_FILES.flatMap((path) => yamlBlocks(read(path)).map((yamlText, index): [string, string] => [`${path} block ${index + 1}`, yamlText])),
  ["opendrs init template", WORKFLOW_TEMPLATE],
];

/** The `uses:` value of every step that runs opendrs or actions/checkout, from the raw text. */
const pinnedUses = (yamlText: string) =>
  [...yamlText.matchAll(/uses: ((?:error-path\/opendrs|actions\/checkout)@.*)$/gm)].map((match) => match[1]!.trim());

/** The fork workflow keeps a placeholder on purpose: it does not run until the reader pins a release. */
const FORK_PLACEHOLDER = "error-path/opendrs@REPLACE_WITH_RELEASE_COMMIT_SHA";

/** A full commit SHA, then the release tag as a comment. */
const SHA_PIN = /^(error-path\/opendrs|actions\/checkout)@([0-9a-f]{40}) # v\d+\.\d+\.\d+$/;

/** The release this repository's own opendrs step runs: the docs pin the same one. */
const dogfoodPin = /error-path\/opendrs@([0-9a-f]{40}) # (v\S+)/.exec(read(".github/actions/opendrs-release/action.yml"))!;

describe("workflows the docs and opendrs init teach", () => {
  it("pin opendrs and actions/checkout to a full commit SHA with the version as a comment, never a moving tag", () => {
    let pins = 0;
    for (const [name, yamlText] of sources) {
      for (const uses of pinnedUses(yamlText)) {
        if (uses.startsWith(FORK_PLACEHOLDER)) continue;
        pins++;
        expect(uses, name).toMatch(SHA_PIN);
      }
    }
    expect(pins).toBeGreaterThanOrEqual(10);
  });

  it("pin the release this repository runs itself, which the release pins PR moves", () => {
    for (const [name, yamlText] of sources) {
      for (const uses of pinnedUses(yamlText).filter((value) => value.startsWith("error-path/opendrs@") && !value.startsWith(FORK_PLACEHOLDER))) {
        expect(uses, name).toBe(`error-path/opendrs@${dogfoodPin[1]} # ${dogfoodPin[2]}`);
      }
    }
  });

  it("check out without storing the token in .git/config, except where a sweep fetches PRs with git", () => {
    let checked = 0;
    for (const [name, yamlText] of sources) {
      if (!/^jobs:/m.test(yamlText)) continue;
      const workflow = parse(yamlText);
      // A sweep runs `git fetch` for each labelled PR, which needs the token in a private repository.
      const sweeps = "schedule" in (workflow.on ?? {});
      for (const job of Object.values<{ steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }>(workflow.jobs)) {
        const steps = job.steps ?? [];
        if (!steps.some((step) => step.uses?.startsWith("error-path/opendrs@"))) continue;
        // A job that shares its checkout with another action is that action's to decide: it may push.
        const otherAction = steps.some((step) => step.uses && !/^(error-path\/opendrs|actions\/checkout)@/.test(step.uses));
        if (otherAction) continue;
        for (const step of steps.filter((candidate) => candidate.uses?.startsWith("actions/checkout@"))) {
          checked++;
          if (sweeps) expect(step.with?.["persist-credentials"], name).toBeUndefined();
          else expect(step.with?.["persist-credentials"], name).toBe(false);
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  it("call @v0 a moving tag wherever they mention it", () => {
    for (const path of ["README.md", "docs/github-action.md", "docs/auto-approve.md", "docs/llm-reviewers.md"]) {
      const text = read(path);
      expect(text, path).toMatch(/`@v0`[^.]*moving tag/);
    }
  });
});
