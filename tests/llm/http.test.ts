import { describe, expect, it } from "vitest";
import { endpointUrl } from "../../src/llm/http.js";

describe("endpointUrl", () => {
  it.each([
    ["https://api.example.com/v1", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/v1/", "https://api.example.com/v1/chat/completions"],
    ["https://api.example.com/v1///", "https://api.example.com/v1/chat/completions"],
    ["", "/chat/completions"],
  ])("joins %j to one slash", (baseUrl, expected) => {
    expect(endpointUrl(baseUrl, "/chat/completions")).toBe(expected);
  });

  it("stays fast on a long run of slashes", () => {
    const started = performance.now();
    endpointUrl(`https://h${"/".repeat(200_000)}x`, "/p");
    endpointUrl(`https://h${"/".repeat(200_000)}`, "/p");
    expect(performance.now() - started).toBeLessThan(500);
  });
});
