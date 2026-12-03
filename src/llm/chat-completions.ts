import type { StructuredOutputMode } from "../domain/llm-vendors.js";
import { OpendrsError, type LlmProvider } from "../domain/types.js";
import { endpointUrl, postJson } from "./http.js";
import { parseJudgement } from "./parse.js";
import { buildMessages } from "./prompt.js";
import { JUDGEMENT_SCHEMA } from "./schema.js";
import { VERIFY_SCHEMA, buildVerifyMessages, parseVerification } from "./verify.js";

interface ChatCompletion {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** What a chat/completions client needs. It knows the protocol, not any vendor: callers say where to send. */
export interface ChatCompletionsOptions {
  /** What the provider calls itself in messages, usually the `llm.provider` name. */
  name: string;
  /** The server URL, without `/chat/completions`. */
  baseUrl: string;
  /** The model id the server expects. */
  model: string;
  /** Sent as a bearer token. Omit for a local server. */
  apiKey?: string;
  /** What to send as `response_format`. Defaults to `json_schema`. */
  structuredOutput?: StructuredOutputMode;
}

/**
 * Builds a client for any server that speaks the OpenAI chat/completions protocol.
 *
 * @param opts - The server, the model and how to ask for structured output.
 * @returns The provider for the judge and the verification pass.
 */
export function createChatCompletionsProvider(opts: ChatCompletionsOptions): LlmProvider {
  const url = endpointUrl(opts.baseUrl, "/chat/completions");
  const auth: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};

  const post = (system: string, user: string, name: string, schema: unknown) =>
    postJson(
      "OpenAI-compatible API",
      url,
      auth,
      {
        model: opts.model,
        temperature: 0,
        response_format:
          opts.structuredOutput === "json_object"
            ? { type: "json_object" }
            : { type: "json_schema", json_schema: { name, schema, strict: true } },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      },
      opts.apiKey,
    ) as Promise<ChatCompletion>;

  const contentOf = (res: ChatCompletion) => {
    const content = res.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new OpendrsError("OpenAI-compatible API returned no message content", "llm");
    return content;
  };

  return {
    name: opts.name,
    async judge(input) {
      const { system, user } = buildMessages(input);
      const res = await post(system, user, "judgement", JUDGEMENT_SCHEMA);
      return parseJudgement(contentOf(res), input.files, input.hunks, input.truncated);
    },
    async verify(input) {
      const { system, user } = buildVerifyMessages(input);
      const res = await post(system, user, "verification", VERIFY_SCHEMA);
      const files = [...new Set(input.candidates.map((c) => c.file))];
      return {
        verdicts: parseVerification(contentOf(res), input.candidates, files),
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
      };
    },
  };
}
