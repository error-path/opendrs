import { LLM_VENDOR_NAMES, defaultKeyEnv, defaultModel, llmVendor } from "../domain/llm-vendors.js";
import { OpendrsError } from "../domain/types.js";
import { CONFIG_TEMPLATE, WORKFLOW_TEMPLATE } from "./templates.js";

const PROVIDER_NAMES: string[] = ["anthropic", "bedrock", ...LLM_VENDOR_NAMES];

/**
 * Tells whether a provider is a server on the user's own machine, which a GitHub runner cannot reach.
 *
 * @param provider - The `llm.provider` value.
 * @returns True for `ollama`, `lmstudio` and `vllm`.
 */
export function isLocalProvider(provider: string): boolean {
  return llmVendor(provider)?.baseUrl.startsWith("http://localhost") ?? false;
}

/**
 * Lists the hosted providers whose key variable is set.
 *
 * @param env - The user's environment. Only whether a variable is set is read.
 * @returns Their `llm.provider` names.
 */
export function providersWithKey(env: NodeJS.ProcessEnv): string[] {
  return PROVIDER_NAMES.filter((provider) => !isLocalProvider(provider) && env[defaultKeyEnv(provider)]);
}

/**
 * Turns the `--llm` value into a provider name.
 *
 * @param requested - A provider name, or `auto` to take the one whose key is set.
 * @param env - The user's environment.
 * @returns The `llm.provider` name.
 * @throws {@link OpendrsError} With code `config` if the name is unknown, or if `auto` finds no key or
 * several: the diff is sent to the provider, so opendrs never picks between them.
 */
export function chooseProvider(requested: string, env: NodeJS.ProcessEnv): string {
  if (requested !== "auto") {
    if (PROVIDER_NAMES.includes(requested)) return requested;
    throw new OpendrsError(`Unknown --llm provider "${requested}". Use auto or one of: ${PROVIDER_NAMES.join(", ")}`, "config");
  }
  const [found, ...others] = providersWithKey(env);
  if (found === undefined) {
    throw new OpendrsError("No LLM key variable is set. Export one (docs/llm-judge.md), or name the provider: --llm <provider>", "config");
  }
  if (others.length > 0) {
    throw new OpendrsError(`Keys for several providers are set (${[found, ...others].join(", ")}). Pick one: --llm <provider>`, "config");
  }
  return found;
}

/**
 * Builds the files `opendrs init` writes when the LLM judge is turned on.
 *
 * @param provider - The `llm.provider` name.
 * @returns The config with the judge enabled and the workflow, which passes the repository secret
 * named like the provider's key variable unless the provider is local.
 */
export function llmTemplates(provider: string): { config: string; workflow: string } {
  const config = CONFIG_TEMPLATE.replace(
    /enabled: false\n  provider: anthropic .*\n  # model: .*\n/,
    `enabled: true\n  provider: ${provider}\n  # model: ${defaultModel(provider) ?? "..."}\n`,
  );
  const workflow = isLocalProvider(provider)
    ? WORKFLOW_TEMPLATE
    : WORKFLOW_TEMPLATE.replace(
        /        # with:\n        #   llm-api-key: .*\n/,
        `        with:\n          llm-api-key: \${{ secrets.${defaultKeyEnv(provider)} }}\n`,
      );
  return { config, workflow };
}
