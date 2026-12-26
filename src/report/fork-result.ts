import { z } from "zod";
import { unquoted } from "../brief/render.js";
import type { ReviewBrief, ScoreResult } from "../domain/types.js";
import { OpendrsError } from "../domain/types.js";
import { commitShaSchema, describeSchemaIssues } from "../domain/untrusted.js";
import { DEFAULT_WEIGHTS, UNWEIGHTED_SIGNAL_IDS } from "../model/defaults.js";
import { AI_REVIEW_SIGNAL_ID } from "../signals/ai-review.js";
import { LANGUAGE_FAMILIES, languageFamily } from "../signals/language.js";
import { FACT_IDS, POLICY_RULES, WORDINGS, WORDING_NUMBER, toWording, type Wording } from "./fork-wording.js";

// The compact result that the fork workflow's scoring job hands to its commenting job. The scoring
// job reads a fork's commits, so the commenting job treats this text as hostile: it is parsed here
// against a closed schema, and nothing outside the schema ever reaches a comment. It carries no
// free text: a summary or reason crosses only as one of the fixed wordings in fork-wording.ts and
// its numbers, a file only as its language family, a rule or fact only as its id.

/** The largest result, in UTF-8 bytes, that is written or accepted. A real one is under 3 KB. */
export const FORK_RESULT_MAX_BYTES = 16_384;
/** How many signals a result carries: the ones that pushed the score most. */
export const FORK_RESULT_MAX_SIGNALS = 6;
/** The signal ids a result may name: the ones the built-in model weighs, those only a calibrated model does, and the opt-in AI review signal. */
export const KNOWN_SIGNAL_IDS: ReadonlySet<string> = new Set([...Object.keys(DEFAULT_WEIGHTS.weights), ...UNWEIGHTED_SIGNAL_IDS, AI_REVIEW_SIGNAL_ID]);
/**
 * Why a pull request was not scored. Four are size limits: changed `files`, patch `bytes`,
 * `commits`, and `time` spent. Two mean the list of changed files could not be read in full, so a
 * score would understate the change: `incomplete` (GitHub listed fewer files than the pull request
 * changes) and `unreadable` (an entry of the listing is not a file as GitHub documents it).
 */
export const TOO_LARGE_REASONS = ["files", "bytes", "commits", "time", "incomplete", "unreadable"] as const;

const MAX_SIGNAL_VALUE = 1e9;
const MAX_CONTRIBUTION = 1e4;
const MAX_COUNT = 1e12;
const DECIMALS = 4;

const opendrsVersion = z.string().max(32).regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[0-9A-Za-z.]{1,16})?$/);
const countSchema = z.number().int().min(0).max(MAX_COUNT);
const signalId = z
  .string()
  .max(48)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,3}$/)
  .refine((id) => KNOWN_SIGNAL_IDS.has(id));

const SCHEMA_VERSION = 2;
const MAX_UNKNOWNS = 5;
const MAX_POLICY_LINES = 12;
const MAX_CAPTAIN_FACTS = 5;
const MAX_FOCUS = 3;
const MAX_FOCUS_HUNKS = 3;
const MAX_FOCUS_REASONS = 4;
const MAX_WORDING_NUMBERS = 8;

/** A summary or reason: a fixed wording and its numbers, never the text itself. */
const wordingSchema = z.strictObject({
  wording: z.enum(WORDINGS as [string, ...string[]]),
  numbers: z.array(z.string().regex(WORDING_NUMBER)).max(MAX_WORDING_NUMBERS),
});
const focusKinds = ["review-first", "check", "needs-human"] as const;

const scoredSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  status: z.literal("scored"),
  head: commitShaSchema,
  base: commitShaSchema,
  opendrs: opendrsVersion,
  score: z.number().min(0).max(1),
  tier: z.enum(["green", "yellow", "red"]),
  model: z.enum(["default", "calibrated"]),
  source: z.enum(["human", "bot", "agent"]),
  signals: z
    .array(
      z.strictObject({
        id: signalId,
        value: z.number().min(-MAX_SIGNAL_VALUE).max(MAX_SIGNAL_VALUE),
        contribution: z.number().min(-MAX_CONTRIBUTION).max(MAX_CONTRIBUTION),
        why: wordingSchema.optional(),
      }),
    )
    .max(FORK_RESULT_MAX_SIGNALS),
  unknowns: z.array(z.strictObject({ id: signalId, why: wordingSchema.optional() })).max(MAX_UNKNOWNS),
  counts: z.strictObject({ files: countSchema, added: countSchema, deleted: countSchema, unknowns: countSchema }),
  // Each line is its wording when it has one, else the fixed text of the rule that fired it.
  policy: z.array(z.union([z.strictObject({ why: wordingSchema }), z.strictObject({ rule: z.enum(POLICY_RULES) })])).max(MAX_POLICY_LINES),
  brief: z
    .strictObject({
      captain: z
        .strictObject({
          priority: z.enum(["careful", "standard", "quick"]),
          facts: z.array(z.enum(FACT_IDS)).max(MAX_CAPTAIN_FACTS),
          moreFacts: countSchema,
        })
        .optional(),
      focus: z
        .array(
          z.strictObject({
            kind: z.enum(focusKinds),
            family: z.enum(LANGUAGE_FAMILIES).optional(),
            hunks: z.array(z.number().int().min(1).max(MAX_COUNT)).max(MAX_FOCUS_HUNKS),
            reasons: z.array(wordingSchema).max(MAX_FOCUS_REASONS),
            rule: z.enum(POLICY_RULES).optional(),
          }),
        )
        .max(MAX_FOCUS),
    })
    .optional(),
});

const tooLargeSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  status: z.literal("too-large"),
  head: commitShaSchema,
  opendrs: opendrsVersion,
  reason: z.enum(TOO_LARGE_REASONS),
  limit: countSchema,
});

const forkResultSchema = z.discriminatedUnion("status", [scoredSchema, tooLargeSchema]);

/** A fork pull request's score, reduced to the numbers, ids and fixed wordings the comment shows. */
export type ForkScoredResult = z.infer<typeof scoredSchema>;
/** What the scoring job reports when a fork pull request is over a size limit and was not scored. */
export type ForkTooLargeResult = z.infer<typeof tooLargeSchema>;
/** Either outcome of the fork workflow's scoring job. */
export type ForkResult = ForkScoredResult | ForkTooLargeResult;
/** Which limit a too-large pull request went over. */
export type TooLargeReason = (typeof TOO_LARGE_REASONS)[number];
/** One review-focus bullet of a fork result. */
export type ForkFocus = NonNullable<ForkScoredResult["brief"]>["focus"][number];

/**
 * Rounds a signal's number to four decimals and keeps it inside the range the parser accepts.
 *
 * @param value - The number to bound.
 * @param bound - The largest absolute value allowed.
 * @returns The rounded value within `[-bound, bound]`; an infinite value becomes the bound, and NaN becomes 0.
 */
function boundNumber(value: number, bound: number): number {
  if (!Number.isFinite(value)) return Number.isNaN(value) ? 0 : Math.sign(value) * bound;
  return Number(Math.min(bound, Math.max(-bound, value)).toFixed(DECIMALS));
}

/** Rounds a count down to a whole number between 0 and the largest the parser accepts. */
const boundCount = (value: number) => (Number.isFinite(value) ? Math.min(MAX_COUNT, Math.max(0, Math.floor(value))) : 0);

/**
 * Bounds a wording's numbers to what the parser accepts, or drops the wording.
 *
 * @param wording - The wording found in a text.
 * @returns The wording, or undefined when it has more numbers than a result carries.
 */
function boundedWording(wording: Wording | undefined): Wording | undefined {
  return wording && wording.numbers.length <= MAX_WORDING_NUMBERS ? wording : undefined;
}

/**
 * Builds one review-focus bullet about a file: its language family, its hunks and the reasons that have a wording.
 *
 * @param kind - Which bullet it is.
 * @param file - The file the bullet is about. Only its language family is kept.
 * @param hunks - The hunks to name.
 * @param reasons - The reasons to give.
 * @returns The bullet.
 */
function fileFocus(kind: ForkFocus["kind"], file: string, hunks: number[], reasons: ReviewBrief["reviewFirst"][number]["reasons"]): ForkFocus {
  return {
    kind,
    family: languageFamily(file),
    hunks: hunks.filter((hunk) => Number.isSafeInteger(hunk) && hunk >= 1).slice(0, MAX_FOCUS_HUNKS),
    reasons: reasons
      .filter((reason) => reason.kind !== "dependents")
      .map((reason) => boundedWording(toWording(unquoted(reason))))
      .filter((wording): wording is Wording => wording !== undefined)
      .slice(0, MAX_FOCUS_REASONS),
  };
}

/**
 * Builds the review-focus bullets the main comment shows (renderFocusBullets), without any file name or quoted text.
 *
 * @param brief - The review brief.
 * @returns At most three bullets: the first file to review, the first check, and the first rule that needs a human or else the second file.
 */
function focusOf(brief: ReviewBrief): ForkFocus[] {
  const focus: ForkFocus[] = [];
  const [top, second] = brief.reviewFirst;
  const fileBullet = (reviewFile: ReviewBrief["reviewFirst"][number]) =>
    fileFocus(
      "review-first",
      reviewFile.file,
      reviewFile.hunks.map((hunk) => hunk.id),
      reviewFile.reasons,
    );
  if (top) focus.push(fileBullet(top));
  if (brief.checks[0]) focus.push(fileFocus("check", brief.checks[0].file, [], []));
  if (brief.human[0]) focus.push({ kind: "needs-human", hunks: [], reasons: [], rule: brief.human[0].rule });
  else if (second) focus.push(fileBullet(second));
  return focus.slice(0, MAX_FOCUS);
}

/**
 * Reduces a full score to the compact result for a fork pull request.
 *
 * It keeps numbers, the tier, the source kind, signal ids from the known list and the commits
 * scored. A signal summary, an unknown's reason or a policy reason is kept only as its fixed
 * wording and numbers when it has one in fork-wording.ts; a policy reason without one is kept as
 * the id of the rule that fired it, and is otherwise dropped. From the brief it keeps the captain's
 * priority and fact ids, and for the review focus each file's language family, its hunk numbers
 * and the reasons that have a wording. Everything written from the pull request's own text (file
 * names, quoted commit subjects, authors, reviewers) is left out, and so is the policy decision,
 * which does not apply to a fork.
 *
 * @param scoreResult - The result of scoring the pull request.
 * @returns A result that {@link parseForkResult} accepts.
 * @throws {@link OpendrsError} If the score is not a finite number: a broken score is reported, never turned into 0.
 */
export function buildForkResult(scoreResult: ScoreResult): ForkScoredResult {
  if (!Number.isFinite(scoreResult.score)) {
    throw new OpendrsError("The score is not a finite number, so there is no result to report; this is a bug in opendrs or an invalid model", "io");
  }
  // The main comment says "not reported; model prior used" for a signal without a summary.
  const whyOf = (id: string) => boundedWording(toWording(scoreResult.signals.find((signal) => signal.id === id)?.summary ?? "not reported; model prior used"));
  const withWhy = <T extends object>(entry: T, why: Wording | undefined) => (why ? { ...entry, why } : entry);
  const signals = scoreResult.contributions
    .filter((contribution) => contribution.contribution !== 0 && KNOWN_SIGNAL_IDS.has(contribution.id))
    .slice(0, FORK_RESULT_MAX_SIGNALS)
    .map((contribution) =>
      withWhy(
        {
          id: contribution.id,
          value: boundNumber(contribution.value, MAX_SIGNAL_VALUE),
          contribution: boundNumber(contribution.contribution, MAX_CONTRIBUTION),
        },
        whyOf(contribution.id),
      ),
    );
  const ruleOf = new Map((scoreResult.policy.rules ?? []).map((firedRule) => [firedRule.reason, firedRule.rule]));
  const policy: ForkScoredResult["policy"] = [];
  for (const reason of scoreResult.policy.reasons) {
    const why = boundedWording(toWording(reason));
    const rule = ruleOf.get(reason);
    if (why) policy.push({ why });
    else if (rule) policy.push({ rule });
  }
  const brief = scoreResult.brief;
  const captain = brief?.captain;
  return {
    schemaVersion: SCHEMA_VERSION,
    status: "scored",
    head: scoreResult.diff.head,
    base: scoreResult.diff.base,
    opendrs: scoreResult.version,
    score: Math.min(1, Math.max(0, boundNumber(scoreResult.score, 1))),
    tier: scoreResult.tier,
    model: scoreResult.model,
    source: scoreResult.source.kind,
    signals,
    unknowns: scoreResult.unknowns
      .filter((id) => KNOWN_SIGNAL_IDS.has(id))
      .slice(0, MAX_UNKNOWNS)
      .map((id) => withWhy({ id }, whyOf(id))),
    counts: {
      files: boundCount(scoreResult.diff.files),
      added: boundCount(scoreResult.diff.added),
      deleted: boundCount(scoreResult.diff.deleted),
      unknowns: boundCount(scoreResult.unknowns.length),
    },
    policy: policy.slice(0, MAX_POLICY_LINES),
    ...(brief && {
      brief: {
        ...(captain && {
          captain: {
            priority: captain.priority,
            facts: captain.facts.slice(0, MAX_CAPTAIN_FACTS).map((fact) => fact.id),
            moreFacts: Math.max(0, captain.facts.length - MAX_CAPTAIN_FACTS),
          },
        }),
        focus: focusOf(brief),
      },
    }),
  };
}

/**
 * Builds the result for a fork pull request that is over a size limit and was not scored.
 *
 * @param headSha - The head commit that was measured.
 * @param reason - Which limit it went over.
 * @param limit - That limit's value: files, bytes or commits; 0 for the other reasons.
 * @param opendrsVersion - The opendrs version that measured it.
 * @returns A result that {@link parseForkResult} accepts.
 */
export function buildTooLargeResult(headSha: string, reason: TooLargeReason, limit: number, opendrsVersion: string): ForkTooLargeResult {
  return { schemaVersion: SCHEMA_VERSION, status: "too-large", head: headSha, opendrs: opendrsVersion, reason, limit: boundCount(limit) };
}

/**
 * Writes a fork result as one line of plain-ASCII JSON for the scoring job's output.
 *
 * A fixed wording can hold a character such as `≥`; it is written as a `\\u` escape, so the
 * output is printable ASCII only.
 *
 * @param result - The result to write.
 * @returns The JSON text, which {@link parseForkResult} reads back.
 * @throws {@link OpendrsError} If the result does not pass its own schema or is over the size cap, which means a bug in opendrs.
 */
export function serializeForkResult(result: ForkResult): string {
  const text = JSON.stringify(result).replace(/[^\x20-\x7e]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  if (!forkResultSchema.safeParse(result).success || Buffer.byteLength(text, "utf8") > FORK_RESULT_MAX_BYTES) {
    throw new OpendrsError("opendrs built a fork result that its own checks reject; this is a bug in opendrs", "io");
  }
  return text;
}

/** Keys that could reach an object's prototype. No result has them, so any is rejected by name. */
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Looks for a key that could reach an object's prototype, at any depth.
 *
 * @param value - The parsed JSON value.
 * @returns True when an object anywhere in `value` has one of {@link PROTOTYPE_KEYS} as its own key.
 */
function hasPrototypeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasPrototypeKey);
  if (typeof value !== "object" || value === null) return false;
  return Object.getOwnPropertyNames(value).some((key) => PROTOTYPE_KEYS.has(key) || hasPrototypeKey((value as Record<string, unknown>)[key]));
}

/**
 * Parses the scoring job's result as hostile input.
 *
 * The text must be at most {@link FORK_RESULT_MAX_BYTES} bytes of JSON holding exactly the fields
 * of a {@link ForkResult}: a score in [0, 1], a known tier, full lower-case commit hashes, signal
 * ids from {@link KNOWN_SIGNAL_IDS}, bounded numbers, wordings from the fixed list with numbers
 * written in digits, ids from fixed lists, and no other key at any level.
 *
 * @param text - The `result` output of the scoring job, as received.
 * @returns The validated result.
 * @throws {@link OpendrsError} If the text fails any check. The message names the failed field and never repeats the input.
 */
export function parseForkResult(text: string): ForkResult {
  if (Buffer.byteLength(text, "utf8") > FORK_RESULT_MAX_BYTES) {
    throw new OpendrsError(`The result input is not a valid opendrs fork result: it is larger than ${FORK_RESULT_MAX_BYTES} bytes`, "usage");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new OpendrsError("The result input is not a valid opendrs fork result: it is not JSON", "usage");
  }
  if (hasPrototypeKey(value)) {
    throw new OpendrsError("The result input is not a valid opendrs fork result: it has a key no result has", "usage");
  }
  const parsed = forkResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new OpendrsError(`The result input is not a valid opendrs fork result (${describeSchemaIssues(parsed.error.issues)})`, "usage");
  }
  return parsed.data;
}
