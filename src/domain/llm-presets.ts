/** A built-in OpenAI-compatible provider: where it lives and which variable holds its key. */
export interface LlmPreset {
  /** The server's base URL, without `/chat/completions`. Chosen here, so it never needs the repo opt-in. */
  readonly baseUrl: string;
  /** The variable the key is read from when `llm.apiKeyEnv` is not set. */
  readonly keyEnv: string;
  /**
   * Set when the server rejects `response_format: json_schema` and only accepts `json_object`.
   * The prompt already asks for a JSON object in a fixed shape, and the reply is validated either way.
   */
  readonly jsonObjectOnly?: true;
}

/**
 * OpenAI-compatible providers selectable as `llm.provider`. Endpoints come from each vendor's own docs.
 * Keys are region-locked for `qwen`, `zhipu` and `moonshot`: these presets use the international
 * endpoint, so a mainland-China key needs `llm.provider: openai` with its own `llm.baseUrl`.
 */
export const LLM_PRESETS = {
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY" },
  deepseek: { baseUrl: "https://api.deepseek.com", keyEnv: "DEEPSEEK_API_KEY", jsonObjectOnly: true },
  xai: { baseUrl: "https://api.x.ai/v1", keyEnv: "XAI_API_KEY" },
  mistral: { baseUrl: "https://api.mistral.ai/v1", keyEnv: "MISTRAL_API_KEY" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  together: { baseUrl: "https://api.together.xyz/v1", keyEnv: "TOGETHER_API_KEY" },
  fireworks: { baseUrl: "https://api.fireworks.ai/inference/v1", keyEnv: "FIREWORKS_API_KEY" },
  qwen: { baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", keyEnv: "DASHSCOPE_API_KEY" },
  moonshot: { baseUrl: "https://api.moonshot.ai/v1", keyEnv: "MOONSHOT_API_KEY" },
  zhipu: { baseUrl: "https://api.z.ai/api/paas/v4", keyEnv: "ZAI_API_KEY", jsonObjectOnly: true },
  cohere: { baseUrl: "https://api.cohere.ai/compatibility/v1", keyEnv: "COHERE_API_KEY" },
  perplexity: { baseUrl: "https://api.perplexity.ai", keyEnv: "PERPLEXITY_API_KEY" },
  cerebras: { baseUrl: "https://api.cerebras.ai/v1", keyEnv: "CEREBRAS_API_KEY" },
  nebius: { baseUrl: "https://api.tokenfactory.nebius.com/v1", keyEnv: "NEBIUS_API_KEY" },
  ollama: { baseUrl: "http://localhost:11434/v1", keyEnv: "OLLAMA_API_KEY" },
  lmstudio: { baseUrl: "http://localhost:1234/v1", keyEnv: "LMSTUDIO_API_KEY" },
  vllm: { baseUrl: "http://localhost:8000/v1", keyEnv: "VLLM_API_KEY" },
} as const satisfies Record<string, LlmPreset>;

/** The names of the built-in presets, in the order they are documented. */
export const LLM_PRESET_NAMES = Object.keys(LLM_PRESETS) as [keyof typeof LLM_PRESETS, ...Array<keyof typeof LLM_PRESETS>];

/**
 * Looks up a built-in preset by its `llm.provider` name.
 *
 * @param provider - The `llm.provider` value, such as `anthropic`, `openai` or `deepseek`.
 * @returns The preset, or undefined for `anthropic` and `openai`, which have their own code.
 */
export function llmPreset(provider: string): LlmPreset | undefined {
  return Object.hasOwn(LLM_PRESETS, provider) ? LLM_PRESETS[provider as keyof typeof LLM_PRESETS] : undefined;
}

/**
 * Names the variable an LLM provider's key is read from when `llm.apiKeyEnv` is not set.
 *
 * @param provider - The `llm.provider` value.
 * @returns `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or the preset's own variable.
 */
export function defaultKeyEnv(provider: string): string {
  if (provider === "anthropic") return "ANTHROPIC_API_KEY";
  return llmPreset(provider)?.keyEnv ?? "OPENAI_API_KEY";
}
