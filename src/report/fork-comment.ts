import type { ForkFocus, ForkResult, ForkScoredResult, ForkTooLargeResult } from "./fork-result.js";
import { FACT_TEXT, FAMILY_TEXT, RULE_TEXT, renderWording } from "./fork-wording.js";

// The comment for a fork pull request, laid out like the main comment (src/report/markdown.ts).
// Every character comes from the fixed text in this file and in fork-wording.ts, or from a field of
// a validated ForkResult, and each field is still made inert here: a number is formatted as a
// number, a name, rule, fact or wording is looked up in a table, and the few strings are cut down
// to a small set of characters, capped in length and printed inside a code span.

/** The first line of the fork comment. Different from the main comment's marker, so neither mode edits the other's comment. */
export const FORK_COMMENT_MARKER = "<!-- opendrs-fork -->";

const PROJECT_URL = "https://github.com/error-path/opendrs";
const FORK_DOCS_URL = "https://error-path.github.io/opendrs/github-action.html#fork-pull-requests";
const MAX_SIGNAL_ROWS = 6;
const MAX_UNKNOWN_ROWS = 5;
const MAX_POLICY_LINES = 12;
const MAX_CAPTAIN_FACTS = 5;
const MAX_FOCUS = 3;
const MAX_FOCUS_HUNKS = 3;
const MAX_FOCUS_REASONS = 4;
/** What a summary or reason without a fixed wording prints as. */
const NOT_SHOWN = "not shown for a fork pull request";
const MAX_TEXT_LENGTH = 48;
const MAX_VERSION_LENGTH = 32;
const SHORT_COMMIT_LENGTH = 7;
const MAX_PRINTED_NUMBER = 1e12;
const NOT_A_NUMBER = "?";

// Maps, not objects: a hostile key such as "constructor" finds nothing.
const TIER_TEXT = new Map([
  ["green", "🟢 Diff risk {score} · green · human review"],
  ["yellow", "🟡 Diff risk {score} · yellow · human review"],
  ["red", "🔴 Diff risk {score} · red · human review"],
]);
const SOURCE_TEXT = new Map([
  ["human", "human"],
  ["bot", "bot"],
  ["agent", "agent"],
]);
const CAPTAIN_TEXT = new Map([
  ["careful", "careful review"],
  ["standard", "standard review"],
  ["quick", "quick confirm"],
]);
const RULES = new Map(Object.entries(RULE_TEXT));
const FACTS = new Map(Object.entries(FACT_TEXT));
const FAMILIES = new Map(Object.entries(FAMILY_TEXT));
const MODEL_TEXT = new Map([
  ["default", "default model"],
  ["calibrated", "calibrated model"],
]);
const FORK_NOTE =
  "<sub>Fork pull request: scored without the LLM judge and without checking who wrote the commits. File names and commit messages are left out; the Files changed tab has them.</sub>";
const AUTO_APPROVAL = `**Auto-approval:** not approved: this is a fork pull request, and opendrs never approves or merges one. This comment is not a review. [How fork pull requests are scored](${FORK_DOCS_URL}).`;

/**
 * Makes a string safe to print: drops every character `disallowedCharacters` matches, caps the length, and wraps it in a code span.
 *
 * Nothing that survives can start a mention, a link, an image, HTML or a table cell, or end the
 * code span: each disallowed set matches `@`, brackets, `<`, `|`, backticks, whitespace and
 * invisible characters, since it matches everything outside a few plain characters.
 *
 * @param text - The value to print. Anything that is not a string prints as `?`.
 * @param disallowedCharacters - A global regular expression, written as a negated character set, that matches each character to drop.
 * @param maxLength - The most characters to keep.
 * @returns The inert text inside backticks.
 */
function formatInertCode(text: unknown, disallowedCharacters: RegExp, maxLength = MAX_TEXT_LENGTH): string {
  return `\`${formatInertPlain(text, disallowedCharacters, maxLength)}\``;
}

/**
 * Like {@link formatInertCode}, without the code span, for two hashes that share one span.
 *
 * @param text - The value to print. Anything that is not a string prints as `?`.
 * @param disallowedCharacters - A global regular expression, written as a negated character set, that matches each character to drop.
 * @param maxLength - The most characters to keep.
 * @returns The kept characters, or `?` when none is left.
 */
function formatInertPlain(text: unknown, disallowedCharacters: RegExp, maxLength = MAX_TEXT_LENGTH): string {
  const printableText = typeof text === "string" ? text.replace(disallowedCharacters, "").slice(0, maxLength) : "";
  return printableText === "" ? NOT_A_NUMBER : printableText;
}

const NOT_HEX = /[^0-9a-f]/g;
const NOT_SIGNAL_ID = /[^a-z0-9_.]/g;
const NOT_VERSION = /[^0-9A-Za-z.-]/g;
const VERSION_SHAPE = /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z.]{1,16})?$/;

/**
 * Formats a number with two decimals and a real minus sign.
 *
 * @param value - The value to print.
 * @returns The number, such as `0.71` or `−1.05`, or `?` when it is not a finite number of a printable size.
 */
function formatFixed(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_PRINTED_NUMBER) return NOT_A_NUMBER;
  return `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;
}

/**
 * Formats a signal's push on the score with its sign, as the main comment does.
 *
 * @param value - The signal's contribution.
 * @returns The number with `+` or `−` in front, such as `+1.05`, or `?` when {@link formatFixed} prints `?`.
 */
function formatSigned(value: unknown): string {
  const text = formatFixed(value);
  if (text === NOT_A_NUMBER || text.startsWith("−")) return text;
  return `+${text}`;
}

/**
 * Formats a whole, non-negative count.
 *
 * @param value - The count.
 * @returns The count in digits, or `?` when it is not a safe whole number from 0 to 10^12.
 */
function formatWholeNumber(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_PRINTED_NUMBER ? String(value) : NOT_A_NUMBER;
}

/**
 * Formats a byte count as whole megabytes.
 *
 * @param bytes - The byte count.
 * @returns The rounded number of megabytes, or `?` when `bytes` is not a finite, non-negative number.
 */
function formatMegabytes(bytes: unknown): string {
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? formatWholeNumber(Math.round(bytes / 1_000_000)) : NOT_A_NUMBER;
}

/**
 * Formats the commit a comment is about as a short hash in a code span.
 *
 * @param commitSha - The full commit hash.
 * @returns Its first seven hex characters inside backticks, or `` `?` `` when it holds none.
 */
function formatShortCommit(commitSha: unknown): string {
  return formatInertCode(commitSha, NOT_HEX, SHORT_COMMIT_LENGTH);
}

/**
 * Renders the lines every fork comment ends with, as the main comment ends: the opendrs version,
 * the model for a score, and the line that says opendrs did not approve the pull request.
 *
 * @param opendrsVersion - The opendrs version that wrote the result, or undefined when the comment has none.
 * @param modelText - The model's name in words, or undefined to leave it out.
 * @returns The footer's lines.
 */
function renderFooter(opendrsVersion: unknown, modelText: string | undefined): string[] {
  // A version prints plain, as in the main comment, only when it has a version's shape; anything else goes in a code span.
  const versionText = typeof opendrsVersion === "string" && VERSION_SHAPE.test(opendrsVersion) ? opendrsVersion : formatInertCode(opendrsVersion, NOT_VERSION, MAX_VERSION_LENGTH);
  const version = opendrsVersion === undefined ? undefined : `opendrs ${versionText}`;
  return [`<sub>${[version, modelText, `[${PROJECT_URL.replace("https://", "")}](${PROJECT_URL})`].filter(Boolean).join(" · ")}</sub>`, "", "", AUTO_APPROVAL];
}

/**
 * Reads at most `max` entries of a list that may not be an array.
 *
 * @param value - The list.
 * @param max - The most entries to keep.
 * @returns The entries, or none when `value` is not an array.
 */
function firstEntries<T>(value: readonly T[] | undefined, max: number): T[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

/**
 * Prints a summary or reason from its fixed wording.
 *
 * @param why - The wording and numbers, or undefined when the text had no fixed wording.
 * @returns The text, or {@link NOT_SHOWN}.
 */
function formatWhy(why: unknown): string {
  return renderWording(typeof why === "object" && why !== null ? why : undefined) ?? NOT_SHOWN;
}

/**
 * Prints one review-focus bullet from its kind, language family, hunks and reasons.
 *
 * @param focus - The bullet.
 * @returns The bullet's line, or undefined for an unknown kind.
 */
function renderFocus(focus: ForkFocus): string | undefined {
  const file = `1 ${FAMILIES.get(focus?.family ?? "other") ?? "other"} file`;
  if (focus?.kind === "needs-human") return `- **Needs a human:** ${RULES.get(focus.rule ?? "") ?? NOT_SHOWN}`;
  if (focus?.kind === "check") return `- **Check:** a review question about ${file}`;
  if (focus?.kind !== "review-first") return undefined;
  const hunks = firstEntries(focus.hunks, MAX_FOCUS_HUNKS).map(formatWholeNumber);
  const reasons = firstEntries(focus.reasons, MAX_FOCUS_REASONS)
    .map((reason) => renderWording(reason))
    .filter((reason): reason is string => reason !== undefined);
  return `- **Review first:** ${file}${hunks.length > 0 ? `, hunk ${hunks.join(", ")}` : ""}${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}`;
}

/**
 * Renders the captain line and the "For the captain" facts, as the main comment does, with each fact in fixed words.
 *
 * @param captain - The captain part of the result's brief.
 * @returns The lines, or none when there is no captain.
 */
function renderCaptain(captain: NonNullable<ForkScoredResult["brief"]>["captain"]): string[] {
  if (!captain) return [];
  const facts = firstEntries(captain.facts, MAX_CAPTAIN_FACTS).map((fact) => FACTS.get(fact) ?? NOT_SHOWN);
  const isQuick = captain.priority === "quick";
  const why = !isQuick && facts.length > 0 ? ` · why: ${facts.slice(0, 2).join("; ")}` : "";
  const lines = [`**Captain: ${CAPTAIN_TEXT.get(captain.priority) ?? "review"}**${why}`];
  if (!isQuick && facts.length > 0) {
    lines.push("**For the captain**", ...facts.map((fact) => `- ${fact}`));
    const moreFacts = formatWholeNumber(captain.moreFacts);
    if (moreFacts !== "0") lines.push(`- +${moreFacts} more`);
  }
  return lines;
}

/**
 * Renders the score details: the signal table with each signal's summary, the unknowns and the policy reasons.
 *
 * @param result - The validated result.
 * @returns The lines, as the main comment's "Score details" holds them.
 */
function renderScoreDetails(result: ForkScoredResult): string[] {
  const lines: string[] = [];
  const signals = firstEntries(result.signals, MAX_SIGNAL_ROWS);
  if (signals.length > 0) {
    lines.push("| Signal | Value | Push | Why |", "|---|--:|--:|---|");
    for (const signal of signals) {
      lines.push(`| ${formatInertCode(signal?.id, NOT_SIGNAL_ID)} | ${formatFixed(signal?.value)} | ${formatSigned(signal?.contribution)} | ${formatWhy(signal?.why)} |`);
    }
    lines.push("");
  }
  const unknowns = firstEntries(result.unknowns, MAX_UNKNOWN_ROWS);
  const unknownCount = formatWholeNumber(result.counts?.unknowns);
  if (unknowns.length > 0) {
    lines.push("**Unknowns** (counted as risk, not as zero)");
    for (const unknown of unknowns) lines.push(`- ${formatInertCode(unknown?.id, NOT_SIGNAL_ID)}: ${formatWhy(unknown?.why)}`);
    const more = Number(unknownCount) - unknowns.length;
    if (more > 0) lines.push(`- …and ${formatWholeNumber(more)} more`);
    lines.push("");
  } else if (unknownCount !== "0") {
    lines.push(`${unknownCount} ${unknownCount === "1" ? "signal" : "signals"} unknown, counted as risk and not as zero.`, "");
  }
  const policy = firstEntries(result.policy, MAX_POLICY_LINES).map((line) =>
    line !== null && typeof line === "object" && "why" in line ? formatWhy(line.why) : (RULES.get((line as { rule?: string } | null)?.rule ?? "") ?? NOT_SHOWN),
  );
  if (policy.length > 0) lines.push("**Policy**", ...policy.map((line) => `- ${line}`), "");
  return lines;
}

/**
 * Renders the comment for a pull request that was scored, in the main comment's layout.
 *
 * @param result - The validated result.
 * @returns The comment's lines, without the marker.
 */
function renderScored(result: ForkScoredResult): string[] {
  const heading = (TIER_TEXT.get(result.tier) ?? "Diff risk {score} · tier unknown · human review").replace("{score}", formatFixed(result.score));
  const counts: Partial<ForkScoredResult["counts"]> = result.counts ?? {};
  const commits = `\`${formatInertPlain(result.base, NOT_HEX, SHORT_COMMIT_LENGTH)}…${formatInertPlain(result.head, NOT_HEX, SHORT_COMMIT_LENGTH)}\``;
  const head = [
    `### ${heading}`,
    `<sub>${formatWholeNumber(counts.files)} files · +${formatWholeNumber(counts.added)} −${formatWholeNumber(counts.deleted)} · ${commits}</sub>`,
    `<sub>Source: ${SOURCE_TEXT.get(result.source) ?? NOT_A_NUMBER}</sub>`,
    FORK_NOTE,
    "",
  ];
  const details = renderScoreDetails(result);
  const footer = renderFooter(result.opendrs ?? NOT_A_NUMBER, MODEL_TEXT.get(result.model));
  if (!result.brief) return [...head, ...details, ...footer];
  const focus = firstEntries(result.brief.focus, MAX_FOCUS)
    .map(renderFocus)
    .filter((line): line is string => line !== undefined);
  return [
    ...head,
    ...renderCaptain(result.brief.captain),
    ...(focus.length > 0 ? ["**Review focus**", ...focus] : []),
    "",
    "<details><summary>Score details</summary>",
    "",
    ...details,
    "</details>",
    "",
    ...footer,
  ];
}

/** Why a pull request was not scored, by reason; `limit` is the cap it went over. */
const TOO_LARGE_TEXT = new Map<string, (limit: unknown) => string>([
  ["files", (limit) => `it changes more than ${formatWholeNumber(limit)} files`],
  ["bytes", (limit) => `its diff is more than ${formatMegabytes(limit)} MB`],
  ["commits", (limit) => `it has more than ${formatWholeNumber(limit)} commits`],
  ["time", () => "reading its diff and history took too long"],
  ["incomplete", () => "GitHub did not return its complete list of changed files"],
  ["unreadable", () => "GitHub's list of its changed files has an entry opendrs cannot read"],
]);

/**
 * Renders the comment for a pull request that is over a limit and was not scored.
 *
 * @param result - The validated result.
 * @returns The comment's lines, without the marker.
 */
function renderTooLarge(result: ForkTooLargeResult): string[] {
  const describeReason = TOO_LARGE_TEXT.get(result.reason);
  const reasonText = describeReason ? describeReason(result.limit) : "it is over a size limit";
  return [
    "### ⚪ Diff risk not scored · too large to score · human review",
    `<sub>Fork pull request at ${formatShortCommit(result.head)}</sub>`,
    "",
    `opendrs did not score this pull request: ${reasonText}. That is not a low score. Review it as you would any large change, or split it.`,
    "",
    ...renderFooter(result.opendrs ?? NOT_A_NUMBER, undefined),
  ];
}

/**
 * Renders the comment opendrs posts on a fork pull request.
 *
 * The layout is the main comment's. The text is a fixed template filled with the result's numbers,
 * tier, signal ids and short commit hashes, and with fixed words looked up by the result's
 * wordings, rule ids, fact ids and language families. It holds nothing from the pull request's
 * title, body, branch, file names or commits.
 *
 * @param result - The scoring job's result, already validated by `parseForkResult`.
 * @returns The comment body, starting with {@link FORK_COMMENT_MARKER}.
 */
export function renderForkComment(result: ForkResult): string {
  const lines = result.status === "too-large" ? renderTooLarge(result) : renderScored(result);
  return `${[FORK_COMMENT_MARKER, ...lines].join("\n")}\n`;
}

/**
 * Renders the comment that replaces the fork comment when the scoring job failed.
 *
 * The text is fixed apart from the short commit hash, so an earlier score never stays on the pull
 * request looking current.
 *
 * @param headSha - The head commit of the completed workflow run, as GitHub recorded it.
 * @returns The comment body, starting with {@link FORK_COMMENT_MARKER}.
 */
export function renderForkFailureComment(headSha: string): string {
  const lines = [
    "### ⚪ Diff risk not scored · human review",
    "",
    `Not scored: the scoring job failed for ${formatShortCommit(headSha)}. That is not a low score. The workflow run's log says why; re-run it, or review this pull request without a score.`,
    "",
    ...renderFooter(undefined, undefined),
  ];
  return `${[FORK_COMMENT_MARKER, ...lines].join("\n")}\n`;
}
