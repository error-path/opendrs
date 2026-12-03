import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "../../src/domain/paths.js";

describe("trimTrailingSlashes", () => {
  it.each([
    ["src/app/", "src/app"],
    ["src/app///", "src/app"],
    ["src/app", "src/app"],
    ["a//b/", "a//b"],
    ["/", ""],
    ["", ""],
  ])("turns %j into %j", (input, expected) => {
    expect(trimTrailingSlashes(input)).toBe(expected);
  });

  it("stays fast on a long run of slashes", () => {
    const started = performance.now();
    trimTrailingSlashes(`x${"/".repeat(200_000)}y`);
    trimTrailingSlashes(`x${"/".repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
