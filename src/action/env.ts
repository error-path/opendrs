import { readFile } from "node:fs/promises";
import { OpendrsError } from "../domain/types.js";
import { setGitEnvironment } from "../git/exec.js";
import { restrictToForkComment, runForkComment, runForkFailure } from "./fork-comment.js";
import { restrictToForkScore, runScoreOnly } from "./fork-score.js";
import { gitAuthEnvironment, gitCredentials } from "./git-auth.js";
import { GitHubClient } from "./github.js";
import { runAction, type ActionInputs, type NotifyChanges } from "./run.js";
import { runSweep, SWEEP_EVENTS } from "./sweep.js";
import { createWorkflowIO } from "./workflow.js";

/** Action inputs arrive as INPUT_<NAME> with the name upper-cased (hyphens kept). */
export function readInputs(env: NodeJS.ProcessEnv): ActionInputs {
  const get = (name: string) => (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
  const bool = (name: string, fallback: boolean) => {
    const v = get(name);
    if (v === "") return fallback;
    if (["true", "True", "TRUE"].includes(v)) return true;
    if (["false", "False", "FALSE"].includes(v)) return false;
    throw new OpendrsError(`Input '${name}' must be true or false, got '${v}'`, "usage");
  };
  const token = get("github-token");
  if (!token) throw new OpendrsError("Input 'github-token' is required", "usage");
  return {
    token,
    baseConfig: bool("base-config", true),
    llmApiKey: get("llm-api-key") || undefined,
    comment: bool("comment", true),
    labels: bool("labels", true),
    sampleSalt: get("sample-salt"),
    brief: bool("brief", true),
    notifyChanges: readNotifyChanges(get("notify-changes")),
  };
}

/**
 * Reads the `notify-changes` input. `true` and `false`, its values before it took a mode, still work.
 *
 * @param value - The trimmed input; empty when it is not set.
 * @returns `every-push` when empty or `true`, `off` for `false`, or the mode as given.
 * @throws {@link OpendrsError} If the value is none of those.
 */
function readNotifyChanges(value: string): NotifyChanges {
  const normalizedValue = value.toLowerCase();
  if (normalizedValue === "" || normalizedValue === "true" || normalizedValue === "every-push") return "every-push";
  if (normalizedValue === "on-change") return "on-change";
  if (normalizedValue === "false") return "off";
  throw new OpendrsError(`Input 'notify-changes' must be every-push, on-change, true or false, got '${value}'`, "usage");
}

/**
 * What the Action does in this step: `full` scores, comments, labels and reconciles the approval on
 * a `pull_request` event; `score-only`, `fork-comment` and `fork-failure` are the jobs of the fork
 * workflow, the last one run only when the scoring job failed.
 */
export type ActionMode = "full" | "score-only" | "fork-comment" | "fork-failure";

/**
 * Reads the `mode` input.
 *
 * @param env - The step's environment, which holds the inputs as `INPUT_<NAME>`.
 * @returns `full` when the input is not set, or the mode as given.
 * @throws {@link OpendrsError} If the value is not one of the four modes.
 */
export function readMode(env: NodeJS.ProcessEnv): ActionMode {
  const value = (env.INPUT_MODE ?? "").trim().toLowerCase();
  if (value === "" || value === "full") return "full";
  if (value === "score-only" || value === "fork-comment" || value === "fork-failure") return value;
  throw new OpendrsError("Input 'mode' must be full, score-only, fork-comment or fork-failure", "usage");
}

/** Wire the real environment into runAction, or into the sweep on a schedule / workflow_dispatch event. Returns the process exit code. */
export async function runFromEnv(env: NodeJS.ProcessEnv, write?: (s: string) => void): Promise<number> {
  const io = createWorkflowIO(env, write);
  try {
    const mode = readMode(env);
    const inputs = readInputs(env);
    if (!env.GITHUB_EVENT_PATH) throw new OpendrsError("GITHUB_EVENT_PATH is not set: run opendrs as a GitHub Action step", "usage");
    const event: unknown = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
    const [owner, repo] = (env.GITHUB_REPOSITORY ?? "").split("/");
    if (!owner || !repo) throw new OpendrsError("GITHUB_REPOSITORY is not set", "usage");
    const apiUrl = env.GITHUB_API_URL ?? "https://api.github.com";
    const client = new GitHubClient({ token: inputs.token, apiUrl, graphqlUrl: env.GITHUB_GRAPHQL_URL ?? `${apiUrl}/graphql`, owner, repo });
    const repoDir = env.GITHUB_WORKSPACE ?? process.cwd();
    if (mode === "full") {
      // The drift check and the sweep fetch with git; this lets them work without credentials
      // stored in the checkout (persist-credentials: false), also in a private repository. The
      // fork modes never fetch, so they get no git credentials.
      (write ?? ((text: string) => void process.stdout.write(text)))(`::add-mask::${gitCredentials(inputs.token)}\n`);
      setGitEnvironment(gitAuthEnvironment(env, inputs.token));
    }
    if (mode === "score-only") {
      await runScoreOnly({ repoDir, event, repository: `${owner}/${repo}`, client: restrictToForkScore(client), io, brief: inputs.brief });
      return 0;
    }
    if (mode === "fork-comment") {
      await runForkComment({
        event,
        repository: `${owner}/${repo}`,
        // Not trimmed or otherwise touched: the mode validates the text exactly as the scoring job wrote it.
        result: env.INPUT_RESULT ?? "",
        shouldComment: inputs.comment,
        shouldLabel: inputs.labels,
        client: restrictToForkComment(client),
        io,
      });
      return 0;
    }
    if (mode === "fork-failure") {
      await runForkFailure({ event, repository: `${owner}/${repo}`, shouldComment: inputs.comment, shouldLabel: inputs.labels, client: restrictToForkComment(client), io });
      return 0;
    }
    const dependencies = { repoDir, event, inputs, client, io, env };
    if (SWEEP_EVENTS.includes(env.GITHUB_EVENT_NAME ?? "")) await runSweep({ ...dependencies, owner, repo });
    else await runAction(dependencies);
    return 0;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    io.error(err.message);
    if ((env.RUNNER_DEBUG === "1" || env.OPENDRS_DEBUG === "1") && err.stack) io.info(err.stack);
    return 1;
  }
}
