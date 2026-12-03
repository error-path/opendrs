/**
 * Removes every `/` from the end of a string.
 *
 * @param text - A path, glob prefix or URL that comes from the repository's config or history.
 * @returns The text without trailing slashes. It loops instead of using `/\/+$/`, which is quadratic
 * on a long run of slashes (CodeQL `js/polynomial-redos`).
 */
export function trimTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "/") end--;
  return text.slice(0, end);
}
