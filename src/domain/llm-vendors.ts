/** How a vendor's server wants the reply shape requested. */
export type StructuredOutputMode = "json_schema" | "json_object";

/** One vendor that speaks the OpenAI chat/completions protocol: where it lives and how to reach it. */
export interface ChatCompletionsVendor {
  /** The server's base URL, without `/chat/completions`. Fixed here, so it never needs the repo opt-in. */
  readonly baseUrl: string;
  /** The variable the key is read from when `llm.apiKeyEnv` is not set. */
  readonly keyEnv: string;
  /**
   * What to send as `response_format`. Defaults to `json_schema`; `json_object` is for servers that
   * reject it. The prompt already asks for a JSON object in a fixed shape, and the reply is validated either way.
   */
  readonly structuredOutput?: StructuredOutputMode;
  /** Fixed headers for this vendor's own endpoint, such as the app title. Not sent to a custom `llm.baseUrl`. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The model used when `llm.model` is not set. Taken from the vendor's docs on 2026-12-04: check
   * these at each release, as vendors retire models. Omitted where no ID could be confirmed, and
   * for local servers, whose models depend on what the user installed.
   */
  readonly defaultModel?: string;
}

/**
 * Every `llm.provider` that speaks chat/completions, keyed by its config name. Anthropic and Bedrock are not
 * here: each has its own protocol. Endpoints come from each vendor's own docs. Keys are region-locked for
 * `qwen`, `zhipu` and `moonshot`: these entries use the international endpoint, so a mainland-China
 * key needs `llm.provider: openai` with its own `llm.baseUrl`.
 */
export const LLM_VENDORS = {
  openai: { baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", defaultModel: "gpt-6.2-sol" },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY", defaultModel: "gemini-4-hydrogen" },
  deepseek: { baseUrl: "https://api.deepseek.com", keyEnv: "DEEPSEEK_API_KEY", defaultModel: "deepseek-v4-pro", structuredOutput: "json_object" },
  xai: { baseUrl: "https://api.x.ai/v1", keyEnv: "XAI_API_KEY", defaultModel: "grok-4.7" },
  mistral: { baseUrl: "https://api.mistral.ai/v1", keyEnv: "MISTRAL_API_KEY", defaultModel: "mistral-small-latest" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", defaultModel: "openai/gpt-oss-120b" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", defaultModel: "openai/gpt-6.2-sol" },
  together: { baseUrl: "https://api.together.xyz/v1", keyEnv: "TOGETHER_API_KEY", defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash" },
  fireworks: { baseUrl: "https://api.fireworks.ai/inference/v1", keyEnv: "FIREWORKS_API_KEY", defaultModel: "accounts/fireworks/models/glm-5p3-flash" },
  qwen: { baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", keyEnv: "DASHSCOPE_API_KEY", defaultModel: "qwen3.7-plus" },
  moonshot: { baseUrl: "https://api.moonshot.ai/v1", keyEnv: "MOONSHOT_API_KEY", defaultModel: "kimi-k3.1-pro" },
  zhipu: { baseUrl: "https://api.z.ai/api/paas/v4", keyEnv: "ZAI_API_KEY", structuredOutput: "json_object" },
  cohere: { baseUrl: "https://api.cohere.ai/compatibility/v1", keyEnv: "COHERE_API_KEY", defaultModel: "command-a-plus-05-2026" },
  perplexity: { baseUrl: "https://api.perplexity.ai", keyEnv: "PERPLEXITY_API_KEY" },
  cerebras: { baseUrl: "https://api.cerebras.ai/v1", keyEnv: "CEREBRAS_API_KEY", defaultModel: "gpt-oss-120b" },
  nebius: { baseUrl: "https://api.tokenfactory.nebius.com/v1", keyEnv: "NEBIUS_API_KEY" },
  huggingface: { baseUrl: "https://router.huggingface.co/v1", keyEnv: "HF_TOKEN", defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash" },
  nvidia: { baseUrl: "https://integrate.api.nvidia.com/v1", keyEnv: "NVIDIA_API_KEY", defaultModel: "openai/gpt-oss-120b" },
  deepinfra: { baseUrl: "https://api.deepinfra.com/v1/openai", keyEnv: "DEEPINFRA_API_KEY", defaultModel: "deepseek-ai/DeepSeek-V4-Flash-0731" },
  minimax: { baseUrl: "https://api.minimax.io/v1", keyEnv: "MINIMAX_API_KEY", defaultModel: "MiniMax-M3.1-Flash" },
  siliconflow: { baseUrl: "https://api.siliconflow.com/v1", keyEnv: "SILICONFLOW_API_KEY", defaultModel: "zai-org/GLM-5.1" },
  novita: { baseUrl: "https://api.novita.ai/openai/v1", keyEnv: "NOVITA_API_KEY", defaultModel: "deepseek/deepseek-v4.1-flash" },
  lunomi: { baseUrl: "https://api.lunomi.io/v1", keyEnv: "LUNOMI_API_KEY", defaultModel: "qwen4-35b-a3b-uncensored-nothink" },
  hopscotch: { baseUrl: "https://api.hopscotchlabs.ai/v1", keyEnv: "HOPSCOTCH_API_KEY", defaultModel: "z-ai/glm-5.3" },
  trustedrouter: { baseUrl: "https://api.trustedrouter.com/v1", keyEnv: "TRUSTEDROUTER_API_KEY", defaultModel: "deepseek/deepseek-v4-flash", headers: { "x-title": "opendrs" } },
  martllm: { baseUrl: "https://api.martllm.com/v1", keyEnv: "MARTLLM_API_KEY", defaultModel: "deepseek/deepseek-v4-flash" },
  "aiapi-network": { baseUrl: "https://api.aiapi.network/v1", keyEnv: "AIAPI_NETWORK_API_KEY", defaultModel: "gpt-6.1-terra" },
  baseten: { baseUrl: "https://inference.baseten.co/v1", keyEnv: "BASETEN_API_KEY", defaultModel: "zai-org/GLM-5.3" },
  vercel: { baseUrl: "https://ai-gateway.vercel.sh/v1", keyEnv: "AI_GATEWAY_API_KEY" },
  litellm: { baseUrl: "http://localhost:4000", keyEnv: "LITELLM_API_KEY" },
  ollama: { baseUrl: "http://localhost:11434/v1", keyEnv: "OLLAMA_API_KEY" },
  lmstudio: { baseUrl: "http://localhost:1234/v1", keyEnv: "LMSTUDIO_API_KEY" },
  vllm: { baseUrl: "http://localhost:8000/v1", keyEnv: "VLLM_API_KEY" },
} as const satisfies Record<string, ChatCompletionsVendor>;

/** The config names of the chat/completions vendors, in the order they are documented. */
export const LLM_VENDOR_NAMES = Object.keys(LLM_VENDORS) as [keyof typeof LLM_VENDORS, ...Array<keyof typeof LLM_VENDORS>];

/**
 * Looks up a chat/completions vendor by its `llm.provider` name.
 *
 * @param provider - The `llm.provider` value.
 * @returns The vendor, or undefined for `anthropic` and `bedrock`, which have their own protocols.
 */
export function llmVendor(provider: string): ChatCompletionsVendor | undefined {
  return Object.hasOwn(LLM_VENDORS, provider) ? LLM_VENDORS[provider as keyof typeof LLM_VENDORS] : undefined;
}

/**
 * Names the model a provider is called with when `llm.model` is not set.
 *
 * @param provider - The `llm.provider` value.
 * @returns The model ID, or undefined for `anthropic` (the config's own default) and for providers
 * with no confirmed default.
 */
export function defaultModel(provider: string): string | undefined {
  if (provider === "bedrock") return "us.anthropic.claude-sonnet-5-5";
  return llmVendor(provider)?.defaultModel;
}

/**
 * Names the variable a provider's key is read from when `llm.apiKeyEnv` is not set.
 *
 * @param provider - The `llm.provider` value.
 * @returns `ANTHROPIC_API_KEY` for Anthropic, `AWS_BEARER_TOKEN_BEDROCK` for Bedrock, otherwise the
 * vendor's own variable.
 */
export function defaultKeyEnv(provider: string): string {
  if (provider === "anthropic") return "ANTHROPIC_API_KEY";
  if (provider === "bedrock") return "AWS_BEARER_TOKEN_BEDROCK";
  return llmVendor(provider)?.keyEnv ?? "OPENAI_API_KEY";
}
