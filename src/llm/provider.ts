import { OpendrsError, type LlmProvider } from "../domain/types.js";
import type { OpendrsConfig } from "../domain/config.js";
import { defaultKeyEnv, llmVendor } from "../domain/llm-vendors.js";
import { createAnthropicProvider } from "./anthropic.js";
import { createBedrockProvider } from "./bedrock.js";
import { createChatCompletionsProvider } from "./chat-completions.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A model on the user's own machine often needs minutes for a large diff. */
const LOCAL_TIMEOUT_MS = 300_000;

function isLocal(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    return LOCAL_HOSTS.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Set to "1" to allow a repo's llm.baseUrl and llm.apiKeyEnv. The Action sets it itself. */
export const TRUST_REPO_LLM_ENV = "OPENDRS_TRUST_REPO_LLM";

/**
 * Lists the LLM settings that need the user's opt-in before they can be used.
 *
 * @param baseUrl - The server URL from `.opendrs.yml`. Undefined means the provider's own API. Only an
 * exact `localhost`, `127.0.0.1` or `[::1]` host counts as local; anything else is risky.
 * @param apiKeyEnv - The name of the variable to send as the key. Undefined means the default.
 * @param defaultKeyEnv - The provider's normal key variable.
 * @returns One readable entry per risky setting, used in the error message. Empty if there are none.
 */
function untrustedSettings(baseUrl: string | undefined, apiKeyEnv: string | undefined, defaultKeyEnv: string): string[] {
  return [
    ...(baseUrl !== undefined && !isLocal(baseUrl) ? [`llm.baseUrl (${baseUrl})`] : []),
    ...(apiKeyEnv !== undefined && apiKeyEnv !== defaultKeyEnv ? [`llm.apiKeyEnv (${apiKeyEnv})`] : []),
  ];
}

/**
 * Names the Bedrock runtime endpoint of the user's AWS region.
 *
 * @param region - `AWS_REGION` from the user's environment, never from the repository.
 * @returns The endpoint URL, in `us-east-1` when no region is set.
 * @throws {@link OpendrsError} With code `llm` if the value is not a region name, so it cannot change the host.
 */
function bedrockBaseUrl(region = "us-east-1"): string {
  if (!/^[a-z0-9-]+$/.test(region)) throw new OpendrsError(`AWS_REGION is not a region name: "${region}"`, "llm");
  return `https://bedrock-runtime.${region}.amazonaws.com`;
}

/**
 * Creates the LLM provider from the config, after checking that the config may use the user's key.
 *
 * @param config - The loaded opendrs config. Outside the Action, it comes from the repository and
 * is untrusted. The Action passes `llm` settings from the base commit.
 * @param env - Where to read the API key and {@link TRUST_REPO_LLM_ENV}. Defaults to `process.env`.
 * A `localhost` `llm.baseUrl` is allowed without the opt-in, but then gets no API key: any process
 * can listen on a local port the repository picked.
 *
 * @returns The Anthropic or Bedrock provider, a chat/completions one (OpenAI, or another vendor such as `deepseek`),
 * or undefined when `llm.enabled` is false.
 * @throws {@link OpendrsError} With code `llm` if `llm.baseUrl` or `llm.apiKeyEnv` is refused, if
 * the key is missing (a server on localhost can run without one; so can any local server when the
 * key is withheld), or if a chat/completions provider is given a `claude-` model and no `llm.baseUrl`.
 */
export function createLlmProvider(config: OpendrsConfig, env: NodeJS.ProcessEnv = process.env): LlmProvider | undefined {
  const { enabled, provider, model, baseUrl, apiKeyEnv } = config.llm;
  if (!enabled) return undefined;

  const vendor = llmVendor(provider);
  const providerKeyEnv = defaultKeyEnv(provider);
  const isOptedIn = env[TRUST_REPO_LLM_ENV] === "1";
  // Check before reading the key, so a refused config never touches the variable it named.
  // Only the repo's own baseUrl is risky: a vendor's URL is fixed in this code.
  const untrusted = untrustedSettings(baseUrl, apiKeyEnv, providerKeyEnv);
  if (untrusted.length > 0 && !isOptedIn) {
    throw new OpendrsError(
      `Refusing to call the LLM: .opendrs.yml sets ${untrusted.join(" and ")}, and that file comes with the repository. ` +
        `If you trust it, set ${TRUST_REPO_LLM_ENV}=1 for this run only: while set, it applies to every repository.`,
      "llm",
    );
  }

  const keyEnv = apiKeyEnv ?? providerKeyEnv;
  const isKeyWithheld = isLocal(baseUrl) && !isOptedIn;
  const apiKey = isKeyWithheld ? undefined : env[keyEnv] || undefined;
  const keyOptional = isKeyWithheld || (vendor !== undefined && isLocal(baseUrl ?? vendor.baseUrl));
  if (!apiKey && !keyOptional) {
    throw new OpendrsError(
      `The LLM judge is enabled (llm.enabled: true, provider ${provider}) but ${keyEnv} is not set. ` +
        `Export ${keyEnv}, or set llm.enabled: false in .opendrs.yml.`,
      "llm",
    );
  }

  // Anthropic and Bedrock have their own protocols; every other name is a chat/completions vendor.
  if (provider === "anthropic") return createAnthropicProvider({ model, apiKey, baseUrl });

  // llm.model defaults to a Claude id; the vendor would reject it with an opaque 404.
  if (!baseUrl && model.startsWith("claude-")) {
    throw new OpendrsError(
      `llm.provider is ${provider} but llm.model is "${model}". Set llm.model to a model that ${provider} serves, or set llm.baseUrl to a gateway that serves it.`,
      "llm",
    );
  }
  if (!vendor) {
    return createBedrockProvider({ baseUrl: baseUrl ?? bedrockBaseUrl(env.AWS_REGION || undefined), model, apiKey });
  }
  return createChatCompletionsProvider({
    name: provider,
    baseUrl: baseUrl ?? vendor.baseUrl,
    model,
    apiKey,
    structuredOutput: vendor.structuredOutput,
    timeoutMs: isLocal(baseUrl ?? vendor.baseUrl) ? LOCAL_TIMEOUT_MS : undefined,
  });
}
