import { OpendrsError, type LlmProvider } from "../domain/types.js";
import { postJson } from "./http.js";
import { parseJudgement } from "./parse.js";
import { buildMessages } from "./prompt.js";
import { JUDGEMENT_SCHEMA } from "./schema.js";
import { VERIFY_SCHEMA, buildVerifyMessages, parseVerification } from "./verify.js";

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

interface ChatCompletion {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * Builds a client for an OpenAI-compatible chat/completions server: OpenAI, a gateway, or a built-in preset.
 *
 * @param opts.model - The model id the server expects.
 * @param opts.apiKey - Sent as a bearer token. Omit for a local server.
 * @param opts.baseUrl - The server URL. Defaults to api.openai.com.
 * @param opts.name - What the provider calls itself in messages. Defaults to `openai`.
 * @param opts.jsonObjectOnly - Ask for `json_object` instead of `json_schema`, for servers that reject the latter.
 * @returns The provider.
 */
export function createOpenAiProvider(opts: {
  model: string;
  apiKey?: string;
  baseUrl?: string;
  name?: string;
  jsonObjectOnly?: boolean;
}): LlmProvider {
  const url = `${(opts.baseUrl ?? OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, "")}/chat/completions`;
  const auth: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};

  const post = (system: string, user: string, name: string, schema: unknown) =>
    postJson(
      "OpenAI-compatible API",
      url,
      auth,
      {
        model: opts.model,
        temperature: 0,
        response_format: opts.jsonObjectOnly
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
    name: opts.name ?? "openai",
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
