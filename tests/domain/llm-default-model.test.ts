import { describe, expect, it } from "vitest";
import { parseConfigText } from "../../src/domain/config.js";

const model = (llm: string) => parseConfigText(`llm:\n${llm}`).llm.model;

describe("llm.model default", () => {
  it("follows the provider", () => {
    expect(model("  provider: gemini")).toBe("gemini-4-hydrogen");
    expect(model("  provider: bedrock")).toBe("us.anthropic.claude-sonnet-5-5");
    expect(model("  provider: anthropic")).toBe("claude-sonnet-5");
  });

  it("keeps a model the user set", () => {
    expect(model("  provider: gemini\n  model: mine")).toBe("mine");
  });

  it("does not guess for a custom baseUrl or a provider with no default", () => {
    expect(model("  provider: openai\n  baseUrl: https://gw.example.com")).toBe("claude-sonnet-5");
    expect(model("  provider: ollama")).toBe("claude-sonnet-5");
  });
});
