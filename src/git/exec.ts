import { execFile } from "node:child_process";
import { OpendrsError } from "../domain/types.js";

const MAX_BUFFER = 256 * 1024 * 1024;

/** Variables every git call gets on top of the process environment, such as the Action's fetch auth. */
let sharedEnvironment: Record<string, string> | undefined;

/**
 * Sets the variables that every later git call gets on top of the process environment, or clears
 * them. The Action uses it to authenticate its own fetches without credentials stored in the checkout.
 *
 * @param variables - The variables to add, or undefined to add none.
 */
export function setGitEnvironment(variables: Record<string, string> | undefined): void {
  sharedEnvironment = variables;
}

/** Run git without a shell. Throws OpendrsError("git") with stderr on failure. */
export function git(repoDir: string, args: string[], opts: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["--no-pager", "-c", "core.quotepath=off", "-c", "color.ui=false", ...args],
      {
        cwd: repoDir,
        maxBuffer: MAX_BUFFER,
        timeout: opts.timeoutMs ?? 120_000,
        encoding: "utf8",
        env: sharedEnvironment || opts.env ? { ...process.env, ...sharedEnvironment, ...opts.env } : undefined,
      },
      (err, stdout, stderr) => {
        if (err?.killed) {
          const seconds = Math.round((opts.timeoutMs ?? 120_000) / 1000);
          reject(new OpendrsError(`git ${args[0]} timed out after ${seconds}s`, "git"));
        } else if (err) reject(new OpendrsError(`git ${args[0]} failed: ${(stderr || err.message).trim()}`, "git"));
        else resolve(stdout);
      },
    );
  });
}

/** Like git(), but returns undefined instead of throwing (e.g. `git show` of a missing path). */
export async function gitMaybe(repoDir: string, args: string[]): Promise<string | undefined> {
  try {
    return await git(repoDir, args);
  } catch {
    return undefined;
  }
}
