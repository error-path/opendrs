import type { ArchitectureFactId, PolicyRule } from "../domain/types.js";
import { LANGUAGE_FAMILIES, type LanguageFamily } from "../signals/language.js";

// The only words the fork comment prints besides its own template. The scoring job reads a fork's
// file names, so no text of its own reaches the commenting job: a summary or reason crosses only
// as one of the wordings below plus its numbers (digits only), and the commenting job prints the
// wording from this table. A text with no wording here is not shown. So a fork cannot put a word
// of its own into the comment, not even one that escaping would leave inert, such as an
// instruction aimed at an AI reviewer that reads the comment.

/** Where a number stands in a wording. */
const NUMBER_SLOT = "{n}";
/** A number as it crosses: digits, and at most one decimal point. */
export const WORDING_NUMBER = /^\d{1,12}(?:\.\d{1,6})?$/;
/** Every number in a text, as {@link WORDING_NUMBER} reads it. */
const NUMBERS_IN_TEXT = /\d{1,12}(?:\.\d{1,6})?/g;

/**
 * Expands a wording written with alternatives, `<a|b>`, into every text it stands for.
 *
 * @param template - The wording, such as `{n} file<|s> changed`.
 * @returns Each combination of the alternatives, such as `{n} file changed` and `{n} files changed`.
 */
function expand(template: string): string[] {
  const alternatives = /<([^<>]*)>/.exec(template);
  if (!alternatives) return [template];
  const [whole, choices] = alternatives;
  return choices!.split("|").flatMap((choice) => expand(template.replace(whole!, choice)));
}

const FAMILY_WORDS = LANGUAGE_FAMILIES.join("|");

/** The wordings of signal summaries, unknown reasons, policy reasons and brief reasons that the fork comment may print. */
export const WORDINGS: readonly string[] = [
  // history
  "{n} fix or revert commit<|s> touched these files in the last {n} day<|s>",
  "{n} commit<|s> touched these files in the last {n} day<|s>",
  "a past incident or revert touched {n} changed file<|s>",
  "no recorded incident or revert touched these files",
  "no commit history before this change",
  // blast
  "{n} file(s) transitively depend on the changed files (depth ≤ {n})",
  "Blast radius unknown: no dependency graph (disabled or failed to build)",
  "no dependency graph (disabled or failed to build)",
  // size
  "{n} line<|s> changed across {n} file<|s> ({n} new)",
  "{n} line<|s> changed across {n} file<|s> ({n} new); {n} ignored",
  "all {n} changed file<|s> are new",
  "{n} of {n} changed file<|s> are new",
  "only comments or blank lines changed",
  "code lines changed",
  "{n} changed lines vs {n} base lines in {n} modified file<|s> ({n}%)",
  "no pre-existing text files modified",
  "modified files were empty at base",
  "could not read base contents of {n} modified file<|s>",
  // diffusion
  "{n} distinct author<|s> have touched these files",
  "{n} file<|s> changed",
  // language
  `{n} <${FAMILY_WORDS}> file<|s> changed`,
  // complexity
  "{n} branch keyword<|s> in {n} changed code file<|s>",
  "no code files changed",
  "the changed lines of {n} code file<|s> could not be read",
  "could not read {n} changed code file<|s>",
  // expertise
  "author created or mostly wrote {n} of {n} pre-existing changed file<|s>",
  "no pre-existing files changed",
  "the author identity could not be verified: the head commit's email is not tied to the PR's account",
  "history is incomplete (shallow clone), so the author's prior commits cannot be counted",
  "author email unknown for the head commit",
  // paths, source, tests
  "{n} changed file(s) in <critical|blocked|config> paths",
  "No changed file in <critical|blocked|config> paths",
  "the change's commits are not available, so who wrote them is not known",
  "no source code changed",
  "{n} source file<|s> changed with no test lines added",
  "{n} test line<|s> added for {n} source line<|s> changed ({n}% expected)",
  "no test deletion",
  "not reported; model prior used",
  // policy
  "fork pull request: opendrs never approves or merges one",
  "tier <green|yellow|red>: score {n} ≥ green threshold {n}",
  "LLM judge failed; its absence counts as risk",
  "draft PR: never auto-approved while in draft",
  "sampled for human review ({n}% drift check)",
  // brief reasons
  "{n} fix or revert commit<|s> in this file",
  "{n} <file depends|files depend> on it",
  "on a critical path",
  "no test changed alongside it",
  "the author has not changed this file before",
].flatMap(expand);

const WORDING_SET: ReadonlySet<string> = new Set(WORDINGS);

/** A text reduced to a wording from {@link WORDINGS} and the numbers in it. */
export interface Wording {
  wording: string;
  numbers: string[];
}

/**
 * Reduces a text to its wording and numbers, when its wording is one the fork comment may print.
 *
 * @param text - A summary or reason as opendrs wrote it.
 * @returns The wording and the numbers in order, or undefined when the text, with its numbers taken out, is not in {@link WORDINGS}.
 */
export function toWording(text: string): Wording | undefined {
  const numbers = text.match(NUMBERS_IN_TEXT) ?? [];
  const wording = text.replace(NUMBERS_IN_TEXT, NUMBER_SLOT);
  return WORDING_SET.has(wording) ? { wording, numbers } : undefined;
}

/**
 * Prints a wording with its numbers.
 *
 * @param entry - A wording and its numbers, from a validated result or not.
 * @returns The text, or undefined when the wording is not in {@link WORDINGS}, a number is not digits, or the count of numbers does not fit.
 */
export function renderWording(entry: { wording?: unknown; numbers?: unknown } | undefined): string | undefined {
  if (typeof entry?.wording !== "string" || !WORDING_SET.has(entry.wording) || !Array.isArray(entry.numbers)) return undefined;
  const numbers: unknown[] = entry.numbers;
  const slots = entry.wording.split(NUMBER_SLOT);
  if (slots.length - 1 !== numbers.length || !numbers.every((number) => typeof number === "string" && WORDING_NUMBER.test(number))) return undefined;
  return slots.map((part, index) => `${part}${index < numbers.length ? numbers[index] : ""}`).join("");
}

/** What each policy rule means, in fixed words: printed when a rule's own reason has no wording. */
export const RULE_TEXT: Readonly<Record<PolicyRule, string>> = {
  "empty-diff": "there is nothing to score: the diff is empty",
  "paths.block": "hard block: a changed file is in a blocked path",
  "unread-files": "ignored, binary or unreadable files are never auto-approved",
  "tests.deleted": "test deletion: tests were removed",
  "content.block": "hard block: the diff matches a blocked pattern",
  "size-cap": "the change is over a size cap",
  tier: "the tier is above green",
  freeze: "a freeze is on: auto-approval suspended",
  source: "a rule for this kind of author needs a human",
  submodule: "submodule changes are never auto-approved",
  "control-chars": "paths with control characters are never auto-approved",
  "content.invisible": "invisible or bidi characters in added lines are never auto-approved",
  "identity.unverified-bot": "a commit claims a bot identity GitHub does not confirm",
  "llm-failed": "LLM judge failed; its absence counts as risk",
  "llm.requireSafe": "the LLM judge's verdict is needed",
  unknowns: "unknown signals could change the tier",
  draft: "draft PR: never auto-approved while in draft",
  "changes-requested": "changes were requested: never auto-approved until resolved",
  "ai-review": "AI review is pending",
  sample: "sampled for human review",
};
/** The policy rules, as a list. */
export const POLICY_RULES = Object.keys(RULE_TEXT) as [PolicyRule, ...PolicyRule[]];

/** What each architecture fact means, in fixed words, for the captain lines. */
export const FACT_TEXT: Readonly<Record<ArchitectureFactId, string>> = {
  "coupling.missing": "a file that usually changes with these did not change",
  "layers.edge": "new import edge between modules",
  "layers.cycle": "new import cycle",
  "contract.dependency": "dependency change",
  "contract.api": "exported API change",
  "contract.schema": "schema or contract file changed",
  "contract.env": "new environment variable",
  "contract.instructions": "agent instructions changed",
  "change.concurrency": "concurrency change",
  "change.safety_removed": "a safety check removed",
  "drift.scope": "review scope drifted",
};
/** The architecture facts, as a list. */
export const FACT_IDS = Object.keys(FACT_TEXT) as [ArchitectureFactId, ...ArchitectureFactId[]];

/** A file's language family in words, so the comment can say "1 TypeScript file" without the file's name. */
export const FAMILY_TEXT: Readonly<Record<LanguageFamily, string>> = {
  ts: "TypeScript",
  js: "JavaScript",
  py: "Python",
  go: "Go",
  java: "Java",
  kotlin: "Kotlin",
  rust: "Rust",
  ruby: "Ruby",
  c_cpp: "C or C++",
  csharp: "C#",
  php: "PHP",
  swift: "Swift",
  sql: "SQL",
  shell: "shell",
  config: "config",
  docs: "docs",
  other: "other",
};
