import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../../src/domain/config.js";
import { createBedrockProvider } from "../../src/llm/bedrock.js";
import { createLlmProvider } from "../../src/llm/provider.js";

const KEY = "bedrock-SECRET";
const MODEL = "us.anthropic.claude-sonnet-4-6-v1:0";
const input = { title: "t", diff: "[hunk 1]\n+x", files: ["src/a.ts"], hunks: [{ id: 1, file: "src/a.ts", line: 1 }], truncated: false };
const judgementText = JSON.stringify({ risk: 0.6, confidence: 9, rationale: "r", hunks: [], risky_snippets: [] });
const converse = (text: string, stopReason = "end_turn") =>
  Response.json({
    output: { message: { role: "assistant", content: [{ reasoningContent: {} }, { text }] } },
    stopReason,
    usage: { inputTokens: 300, outputTokens: 40 },
  });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const provider = () => createBedrockProvider({ baseUrl: "https://bedrock-runtime.eu-west-1.amazonaws.com", model: MODEL, apiKey: KEY });

describe("bedrock provider", () => {
  it("posts Converse with the bearer key and the model as one path segment", async () => {
    fetchMock.mockResolvedValue(converse(judgementText));
    const judgement = await provider().judge(input);
    expect(judgement.risk).toBe(0.6);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://bedrock-runtime.eu-west-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6-v1%3A0/converse");
    expect(init.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body)).toEqual(["system", "messages"]);
    expect(body.messages[0].role).toBe("user");
  });

  it("returns verify verdicts with usage", async () => {
    const candidate = { id: "hunk:src/a.ts:1", kind: "hunk" as const, file: "src/a.ts", line: 1, text: "t", excerpt: "+x", status: "unknown" as const };
    const verdict = { candidate: 1, action: "keep", droppedClass: null, status: "pre_existing", citedLine: null, reason: "r" };
    fetchMock.mockResolvedValue(converse(JSON.stringify({ verdicts: [verdict] })));
    const verification = await provider().verify!({ candidates: [candidate], partners: {} });
    expect(verification.usage).toEqual({ inputTokens: 300, outputTokens: 40 });
    expect(verification.verdicts).toHaveLength(1);
  });

  it.each(["max_tokens", "guardrail_intervened"])("rejects a reply that stopped with %s", async (stopReason) => {
    fetchMock.mockResolvedValue(converse(judgementText, stopReason));
    await expect(provider().judge(input)).rejects.toThrow(stopReason);
  });

  it("fails clearly when the reply has no text", async () => {
    fetchMock.mockResolvedValue(Response.json({ output: { message: { content: [] } }, stopReason: "end_turn" }));
    await expect(provider().judge(input)).rejects.toThrow(/no text/);
  });
});

describe("llm.provider: bedrock", () => {
  const config = parseConfig({ llm: { enabled: true, provider: "bedrock", model: MODEL } });

  it("uses the user's AWS_REGION and Bedrock key", async () => {
    fetchMock.mockResolvedValue(converse(judgementText));
    await createLlmProvider(config, { AWS_BEARER_TOKEN_BEDROCK: KEY, AWS_REGION: "ap-south-1" })!.judge(input);
    expect(fetchMock.mock.calls[0]![0]).toContain("https://bedrock-runtime.ap-south-1.amazonaws.com/model/");
  });

  it("needs the key", () => {
    expect(() => createLlmProvider(config, {})).toThrow(/AWS_BEARER_TOKEN_BEDROCK/);
  });

  it("refuses an AWS_REGION that would change the host", () => {
    const env = { AWS_BEARER_TOKEN_BEDROCK: KEY, AWS_REGION: "x.attacker.example/" };
    expect(() => createLlmProvider(config, env)).toThrow(/not a region name/);
  });

  it("refuses a Claude API model id, which is not a Bedrock one", () => {
    const apiModelConfig = parseConfig({ llm: { enabled: true, provider: "bedrock", model: "claude-sonnet-5" } });
    expect(() => createLlmProvider(apiModelConfig, { AWS_BEARER_TOKEN_BEDROCK: KEY })).toThrow(/llm\.model/);
  });
});
