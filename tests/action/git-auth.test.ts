import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gitAuthEnvironment } from "../../src/action/git-auth.js";
import { git, gitMaybe, setGitEnvironment } from "../../src/git/exec.js";
import { makeRepo, type TestRepo } from "../helpers/repo.js";

/** The header GitHub expects for an installation or workflow token over HTTPS. */
const headerFor = (token: string) => `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;

describe("gitAuthEnvironment", () => {
  it("replaces any persisted extraheader for the server with one that carries the token", () => {
    expect(gitAuthEnvironment({}, "tok")).toEqual({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_1: headerFor("tok"),
    });
  });

  it("uses the server of a GitHub Enterprise run, with or without a trailing slash", () => {
    for (const serverUrl of ["https://ghe.example.com", "https://ghe.example.com/"]) {
      expect(gitAuthEnvironment({ GITHUB_SERVER_URL: serverUrl }, "tok").GIT_CONFIG_KEY_1).toBe("http.https://ghe.example.com/.extraheader");
    }
  });

  it("keeps config entries the workflow already passes in the environment", () => {
    const vars = gitAuthEnvironment({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "x" }, "tok");
    expect(vars.GIT_CONFIG_COUNT).toBe("3");
    expect(vars.GIT_CONFIG_KEY_1).toBe("http.https://github.com/.extraheader");
    expect(vars.GIT_CONFIG_KEY_0).toBeUndefined();
  });
});

describe("git fetch with the token in the environment", () => {
  let repo: TestRepo | undefined;
  let server: Server | undefined;
  afterEach(async () => {
    setGitEnvironment(undefined);
    repo?.cleanup();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  });

  /** Starts a server that records the Authorization headers of each request and answers 404. */
  async function recordingServer(): Promise<{ url: string; seen: string[][] }> {
    const seen: string[][] = [];
    server = createServer((request, response) => {
      const values = request.headersDistinct.authorization ?? [];
      seen.push(values);
      response.statusCode = 404;
      response.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
  }

  it("sends exactly the opendrs token, also when actions/checkout persisted its own header", async () => {
    const { url, seen } = await recordingServer();
    repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "init");
    await git(repo.dir, ["remote", "add", "origin", `${url}/o/r`]);
    // What actions/checkout writes when persist-credentials is left on.
    await git(repo.dir, ["config", "--local", `http.${url}/.extraheader`, "AUTHORIZATION: basic persisted"]);
    setGitEnvironment(gitAuthEnvironment({ GITHUB_SERVER_URL: url }, "tok"));
    await gitMaybe(repo.dir, ["fetch", "--no-tags", "origin", "a".repeat(40)]);
    expect(seen.length).toBeGreaterThan(0);
    for (const values of seen) expect(values).toEqual([headerFor("tok").slice("AUTHORIZATION: ".length)]);
  });

  it("sends the token when actions/checkout persisted nothing", async () => {
    const { url, seen } = await recordingServer();
    repo = makeRepo();
    repo.commit({ "a.ts": "1\n" }, "init");
    await git(repo.dir, ["remote", "add", "origin", `${url}/o/r`]);
    setGitEnvironment(gitAuthEnvironment({ GITHUB_SERVER_URL: url }, "tok"));
    await gitMaybe(repo.dir, ["fetch", "--no-tags", "origin", "a".repeat(40)]);
    expect(seen[0]).toEqual([headerFor("tok").slice("AUTHORIZATION: ".length)]);
  });
});
