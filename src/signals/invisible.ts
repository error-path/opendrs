import type { DiffInfo } from "../domain/types.js";
import { changedLines } from "../git/diff.js";
import { matchAny } from "../git/glob.js";

/**
 * Invisible and bidi characters (supply-chain rule R1, `content.invisible`). They show nothing on
 * screen, or reorder what is shown, so a reviewer cannot see what they hide: Trojan Source reorders
 * code with bidi controls, the Rules File Backdoor hid instructions with zero-width characters, and
 * GlassWorm hid a whole program in variation selectors.
 */

/** The groups of invisible characters, as the rule reports them. */
export type InvisibleKind = "bidi" | "joiner" | "zero-width" | "tag" | "variation-selector" | "hangul-filler";

/** Inclusive code point ranges, each with its group. `report/escape.ts` strips the same set from opendrs's own output. */
const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number, InvisibleKind]> = [
  // Bidi controls: Arabic letter mark, LRM/RLM, embeddings and overrides, isolates.
  [0x061c, 0x061c, "bidi"],
  [0x200e, 0x200f, "bidi"],
  [0x202a, 0x202e, "bidi"],
  [0x2066, 0x2069, "bidi"],
  // Zero-width non-joiner and joiner: needed to write Persian and Indic scripts, so allowIn can exempt them.
  [0x200c, 0x200d, "joiner"],
  // Zero-width space, word joiner, invisible operators and the byte-order mark.
  [0x200b, 0x200b, "zero-width"],
  [0x2060, 0x2064, "zero-width"],
  [0xfeff, 0xfeff, "zero-width"],
  [0xe0000, 0xe007f, "tag"],
  [0xfe00, 0xfe0f, "variation-selector"],
  [0xe0100, 0xe01ef, "variation-selector"],
  [0x115f, 0x1160, "hangul-filler"],
  [0x3164, 0x3164, "hangul-filler"],
  [0xffa0, 0xffa0, "hangul-filler"],
];

/** Writes a code point as a regex escape for a `u`-flag character class. */
const escapeCodePoint = (codePoint: number) => `\\u{${codePoint.toString(16)}}`;

/** A character class (without brackets) that matches every character in {@link INVISIBLE_RANGES}, for a `u`-flag regex. */
export const INVISIBLE_CLASS = INVISIBLE_RANGES.map(([start, end]) =>
  start === end ? escapeCodePoint(start) : `${escapeCodePoint(start)}-${escapeCodePoint(end)}`,
).join("");

const ANY_INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, "u");
const EVERY_INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, "gu");
const EMOJI = /\p{Emoji}/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const EMOJI_MODIFIER = /\p{Emoji_Modifier}/u;
/** Kinds that right-to-left and Indic text needs, which `allowIn` paths may contain. */
const LANGUAGE_KINDS: ReadonlySet<InvisibleKind> = new Set(["bidi", "joiner"]);

/**
 * Names the group a code point belongs to.
 *
 * @param codePoint - The code point to look up.
 * @returns Its group, or undefined when the character is not one the rule flags.
 */
export function invisibleKind(codePoint: number): InvisibleKind | undefined {
  return INVISIBLE_RANGES.find(([start, end]) => codePoint >= start && codePoint <= end)?.[2];
}

/**
 * Checks whether an invisible character is part of how emoji are written, which every text file may hold.
 *
 * @param characters - The line, split into code points.
 * @param index - The position of the invisible character in `characters`.
 * @returns True for a text or emoji presentation selector (U+FE0E, U+FE0F) right after an emoji, and
 * for a zero-width joiner between two pictographs (a ZWJ sequence such as a family emoji), where the
 * first pictograph may carry an emoji presentation selector or a skin-tone modifier.
 */
function isEmojiPart(characters: readonly string[], index: number): boolean {
  const character = characters[index]!;
  const previous = characters[index - 1];
  if (previous === undefined) return false;
  if (character === "\ufe0e" || character === "\ufe0f") return EMOJI.test(previous);
  if (character !== "\u200d") return false;
  const next = characters[index + 1];
  if (next === undefined || !PICTOGRAPHIC.test(next)) return false;
  // A selector or a skin-tone modifier only counts when a pictograph comes before it: a keycap digit
  // (1 + U+FE0F) or a lone modifier is no pictograph to join.
  let baseIndex = index - 1;
  while (baseIndex >= 0 && (characters[baseIndex] === "\ufe0f" || EMOJI_MODIFIER.test(characters[baseIndex]!))) baseIndex--;
  const base = characters[baseIndex];
  return base !== undefined && PICTOGRAPHIC.test(base);
}

/**
 * Counts the invisible characters in one line, leaving out those that legitimately appear there.
 *
 * @param text - The line, without its newline.
 * @param options - `isFileStart`: the line is the first of its file, where a byte-order mark is
 * allowed as the first character. `allowLanguageMarks`: bidi controls and zero-width joiners are
 * allowed (the file matches `supplyChain.invisibleChars.allowIn`).
 * @returns The count of each flagged code point, in the order each first appears.
 */
export function countInvisible(text: string, options: { isFileStart: boolean; allowLanguageMarks: boolean }): Map<number, number> {
  const counts = new Map<number, number>();
  // Most lines have none, so the code-point walk below only runs for the few that do.
  if (!ANY_INVISIBLE.test(text)) return counts;
  const characters = Array.from(text);
  characters.forEach((character, index) => {
    const codePoint = character.codePointAt(0)!;
    const kind = invisibleKind(codePoint);
    if (kind === undefined) return;
    if (codePoint === 0xfeff && options.isFileStart && index === 0) return;
    if (options.allowLanguageMarks && LANGUAGE_KINDS.has(kind)) return;
    if (isEmojiPart(characters, index)) return;
    counts.set(codePoint, (counts.get(codePoint) ?? 0) + 1);
  });
  return counts;
}

/** One flagged code point on one added line. */
export interface InvisibleHit {
  path: string;
  /** The line number at the PR head. */
  line: number;
  codePoint: number;
  /** How many times the code point appears on that line. */
  count: number;
}

/**
 * Finds invisible and bidi characters on every added line of every text file in a diff, ignored
 * files (lockfiles, generated and vendored code) included. Binary files have no lines to read; the
 * `unread-files` rule sends them to a human already.
 *
 * @param diff - The PR's diff.
 * @param allowIn - Globs of files, such as right-to-left locale files, where bidi controls and
 * zero-width joiners are allowed. Tag characters, variation selectors and the rest are flagged everywhere.
 * @returns Every hit, in diff order.
 */
export function findInvisible(diff: DiffInfo, allowIn: readonly string[]): InvisibleHit[] {
  const hits: InvisibleHit[] = [];
  for (const file of diff.files) {
    if (file.binary) continue;
    const allowLanguageMarks = allowIn.length > 0 && matchAny(allowIn, file.path);
    for (const hunk of file.hunks) {
      for (const { kind, line, text } of changedLines(hunk)) {
        if (kind !== "+") continue;
        for (const [codePoint, count] of countInvisible(text, { isFileStart: line === 1, allowLanguageMarks })) {
          hits.push({ path: file.path, line, codePoint, count });
        }
      }
    }
  }
  return hits;
}

/**
 * Writes text, such as a file path, with every character the rule flags shown as `<U+XXXX>`. The
 * characters are replaced rather than removed, so two paths that differ only by one stay distinct.
 *
 * @param text - The text to show.
 * @returns The text, safe to put in a reason.
 */
export function showInvisible(text: string): string {
  return text.replace(EVERY_INVISIBLE, (character) => `<${formatCodePoint(character.codePointAt(0)!)}>`);
}

/**
 * Writes a code point the way the rule reports it, never as the character itself.
 *
 * @param codePoint - The code point.
 * @returns The code point as `U+` and at least four upper-case hex digits, such as `U+200B`.
 */
export function formatCodePoint(codePoint: number): string {
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}
