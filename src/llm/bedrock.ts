import { OpendrsError, type LlmProvider } from "../domain/types.js";
import { endpointUrl, postJson } from "./http.js";
import { parseJudgement } from "./parse.js";
import { buildMessages } from "./prompt.js";
import { buildVerifyMessages, parseVerification } from "./verify.js";

interface ConverseReply {
  output?: { message?: { content?: Array<{ text?: string }> } };
  stopReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * Builds a client for the Amazon Bedrock Converse API, authenticated with a Bedrock API key.
 *
 * No `inferenceConfig` is sent: output limits and accepted sampling settings differ by model, and
 * Converse rejects what a model does not support. Converse has no `response_format` that every model
 * accepts, so the prompt asks for JSON and the reply is validated.
 *
 * @param opts - The runtime endpoint, the model or inference-profile id, and the API key. Omit the
 * key only for a local server. `timeoutMs` limits each request; unset means the HTTP client's limit.
 * @returns The provider for the judge and the verification pass.
 */
export function createBedrockProvider(opts: { baseUrl: string; model: string; apiKey?: string; timeoutMs?: number }): LlmProvider {
  // The model id can hold `:` and, as an ARN, `/`, so it must stay one path segment.
  const url = endpointUrl(opts.baseUrl, `/model/${encodeURIComponent(opts.model)}/converse`);
  const auth: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};

  const post = async (system: string, user: string) => {
    const reply = (await postJson(
      "Amazon Bedrock",
      url,
      auth,
      { system: [{ text: system }], messages: [{ role: "user", content: [{ text: user }] }] },
      opts.apiKey,
      opts.timeoutMs,
    )) as ConverseReply;
    // Anything but a finished turn (a token limit, a guardrail) would be a partial answer.
    if (reply.stopReason !== "end_turn") {
      throw new OpendrsError(`Amazon Bedrock did not finish the reply (stopReason: ${String(reply.stopReason)})`, "llm");
    }
    const text = (reply.output?.message?.content ?? []).map((contentBlock) => contentBlock.text ?? "").join("");
    if (text === "") throw new OpendrsError("Amazon Bedrock returned no text", "llm");
    return { text, usage: reply.usage };
  };

  return {
    name: "bedrock",
    async judge(input) {
      const { system, user } = buildMessages(input);
      const { text } = await post(system, user);
      return parseJudgement(text, input.files, input.hunks, input.truncated);
    },
    async verify(input) {
      const { system, user } = buildVerifyMessages(input);
      const { text, usage } = await post(system, user);
      const files = [...new Set(input.candidates.map((candidate) => candidate.file))];
      return {
        verdicts: parseVerification(text, input.candidates, files),
        usage: { inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 },
      };
    },
  };
}
