/**
 * The Basic credentials actions/checkout also sends: `x-access-token:<token>` in base64. The Action
 * masks them in the log, because the runner masks only the token itself.
 *
 * @param token - The token to send.
 * @returns The base64 credentials.
 */
export function gitCredentials(token: string): string {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

/**
 * Git's environment config (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>`) that
 * makes every fetch from the run's GitHub server send `token`, the Action's `github-token` input.
 * The first entry, an empty value, clears any extraheader that actions/checkout stored in
 * `.git/config`, so git never sends two Authorization headers; the second adds the token in the
 * form actions/checkout itself uses. With it, the drift check's fetch of an earlier head and the
 * sweep's fetch of each PR work in a private repository with `persist-credentials: false`.
 *
 * @param env - The step's environment: `GITHUB_SERVER_URL` names the server, and any
 *   `GIT_CONFIG_COUNT` entries the workflow set are kept by numbering these after them.
 * @param token - The token to send.
 * @returns The variables to add to every git call.
 */
export function gitAuthEnvironment(env: NodeJS.ProcessEnv, token: string): Record<string, string> {
  const serverUrl = (env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  const key = `http.${serverUrl}/.extraheader`;
  const existingCount = Number(env.GIT_CONFIG_COUNT);
  const first = Number.isInteger(existingCount) && existingCount > 0 ? existingCount : 0;
  return {
    GIT_CONFIG_COUNT: String(first + 2),
    [`GIT_CONFIG_KEY_${first}`]: key,
    [`GIT_CONFIG_VALUE_${first}`]: "",
    [`GIT_CONFIG_KEY_${first + 1}`]: key,
    [`GIT_CONFIG_VALUE_${first + 1}`]: `AUTHORIZATION: basic ${gitCredentials(token)}`,
  };
}
