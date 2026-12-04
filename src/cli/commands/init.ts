import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { CONFIG_FILE } from "../../domain/config.js";
import { defaultModel } from "../../domain/llm-vendors.js";
import { chooseProvider, llmTemplates, providersWithKey } from "../llm-setup.js";
import { repoFileToWrite, repoRoot } from "../repo.js";
import { CONFIG_TEMPLATE, WORKFLOW_TEMPLATE } from "../templates.js";
import type { Command } from "../types.js";

const exists = (p: string) => access(p).then(() => true, () => false);

export const initCommand: Command = {
  name: "init",
  summary: "Write .opendrs.yml and a GitHub workflow",
  help: `Usage: opendrs init [--llm <provider>|auto] [--force]

Write ${CONFIG_FILE} (every default, commented) and .github/workflows/opendrs.yml
(comment-only) at the repository root. Existing files are kept unless --force.

--llm turns the LLM judge on, which sends the diff to that provider. auto takes
the one provider whose key variable is set.`,

  async run(args, io) {
    const { values } = parseArgs({ args, options: { force: { type: "boolean" }, llm: { type: "string" } } });
    const provider = values.llm === undefined ? undefined : chooseProvider(values.llm, io.env);
    const templates = provider === undefined ? { config: CONFIG_TEMPLATE, workflow: WORKFLOW_TEMPLATE } : llmTemplates(provider);
    const repoDir = await repoRoot(io.cwd);
    const files: Array<[string, string]> = [
      [CONFIG_FILE, templates.config],
      [".github/workflows/opendrs.yml", templates.workflow],
    ];
    for (const [rel, content] of files) {
      const abs = await repoFileToWrite(repoDir, rel);
      if (!values.force && (await exists(abs))) {
        io.out(`kept ${rel} (exists; use --force to overwrite)`);
        continue;
      }
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content);
      io.out(`wrote ${rel}`);
    }
    const [found] = providersWithKey(io.env);
    if (provider === undefined && found !== undefined) {
      io.out(`Found a key for ${found}. To turn the LLM judge on: opendrs init --llm ${found} --force (overwrites both files)`);
    }
    if (provider !== undefined && provider !== "anthropic" && defaultModel(provider) === undefined) {
      io.out(`Set llm.model in ${CONFIG_FILE}: ${provider} has no default model.`);
    }
    io.out("Next: commit both files to your default branch, then open a PR to see the score.");
    return 0;
  },
};
