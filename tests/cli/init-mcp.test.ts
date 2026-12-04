import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { DEFAULT_BLOCK, DEFAULT_CRITICAL, DEFAULT_INSTRUCTIONS, defaultConfig, parseConfigText } from "../../src/domain/config.js";
import { runCli } from "../../src/cli/cli.js";
import { mcpCommand } from "../../src/cli/commands/mcp.js";
import { canSymlinkFiles, makeRepo, type TestRepo } from "../helpers/repo.js";
import { testIo } from "./helpers.js";

let repo: TestRepo;
beforeEach(() => {
  repo = makeRepo();
  repo.commit({ "a.ts": "1\n" }, "init");
});
afterEach(() => repo.cleanup());

describe("opendrs init", () => {
  it("writes a .opendrs.yml that parses to exactly the defaults", async () => {
    expect(await runCli(["init"], testIo(repo.dir).io)).toBe(0);
    const text = readFileSync(join(repo.dir, ".opendrs.yml"), "utf8");
    expect(parseConfigText(text)).toEqual(defaultConfig());
    expect(text).toMatch(/^\s*#/m);
  });

  it("lists every default block, critical and instructions glob (user lists extend the defaults, so parsing alone cannot tell)", async () => {
    await runCli(["init"], testIo(repo.dir).io);
    const raw = parse(readFileSync(join(repo.dir, ".opendrs.yml"), "utf8"));
    expect(raw.paths.block).toEqual(DEFAULT_BLOCK);
    expect(raw.paths.critical).toEqual(DEFAULT_CRITICAL);
    expect(raw.paths.instructions).toEqual(DEFAULT_INSTRUCTIONS);
    expect(raw.paths.unblock).toEqual([]);
  });

  it("writes a commented sizeCapExempt example that does not change the parsed defaults", async () => {
    await runCli(["init"], testIo(repo.dir).io);
    const text = readFileSync(join(repo.dir, ".opendrs.yml"), "utf8");
    expect(text).toMatch(/#\s*sizeCapExempt:/);
    expect(parseConfigText(text)).toEqual(defaultConfig());
  });

  it("writes a comment-only workflow with full history", async () => {
    await runCli(["init"], testIo(repo.dir).io);
    const wf = parse(readFileSync(join(repo.dir, ".github/workflows/opendrs.yml"), "utf8"));
    expect(Object.keys(wf.on)).toEqual(["pull_request"]);
    expect(wf.permissions).toEqual({ contents: "read", "pull-requests": "write", checks: "read" });
    const steps = wf.jobs.opendrs.steps;
    expect(steps[0].with["fetch-depth"]).toBe(0);
    expect(steps[1].uses).toMatch(/^error-path\/opendrs@/);
  });

  it("creates nothing under .opendrs/ (a committed cache or stray file there hard-blocks every PR)", async () => {
    expect(await runCli(["init"], testIo(repo.dir).io)).toBe(0);
    expect(existsSync(join(repo.dir, ".opendrs"))).toBe(false);
  });

  it("does not overwrite existing files without --force", async () => {
    writeFileSync(join(repo.dir, ".opendrs.yml"), "mine: true\n");
    const t = testIo(repo.dir);
    expect(await runCli(["init"], t.io)).toBe(0);
    expect(readFileSync(join(repo.dir, ".opendrs.yml"), "utf8")).toBe("mine: true\n");
    expect(t.stdout()).toContain("--force");
    expect(existsSync(join(repo.dir, ".github/workflows/opendrs.yml"))).toBe(true);
  });

  it("overwrites with --force", async () => {
    writeFileSync(join(repo.dir, ".opendrs.yml"), "mine: true\n");
    await runCli(["init", "--force"], testIo(repo.dir).io);
    expect(parseConfigText(readFileSync(join(repo.dir, ".opendrs.yml"), "utf8"))).toEqual(defaultConfig());
  });

  // A directory junction needs no privilege on Windows; elsewhere "junction" makes a plain symlink.
  it("refuses --force through a .github folder that is a symbolic link", async () => {
    const outside = mkdtempSync(join(tmpdir(), "opendrs-outside-"));
    try {
      symlinkSync(outside, join(repo.dir, ".github"), "junction");
      const cliOutput = testIo(repo.dir);
      expect(await runCli(["init", "--force"], cliOutput.io)).not.toBe(0);
      expect(cliOutput.stderr()).toMatch(/symbolic link/);
      expect(existsSync(join(outside, "workflows"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(!canSymlinkFiles())("refuses --force on a .opendrs.yml that is a symbolic link", async () => {
    const outside = mkdtempSync(join(tmpdir(), "opendrs-outside-"));
    try {
      writeFileSync(join(outside, "target"), "keep\n");
      symlinkSync(join(outside, "target"), join(repo.dir, ".opendrs.yml"));
      expect(await runCli(["init", "--force"], testIo(repo.dir).io)).not.toBe(0);
      expect(readFileSync(join(outside, "target"), "utf8")).toBe("keep\n");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("opendrs mcp", () => {
  it("runs the MCP server from the lazily loaded module", async () => {
    const runMcpServer = vi.fn(async () => {});
    const t = testIo(repo.dir);
    expect(await mcpCommand(async () => ({ runMcpServer })).run([], t.io)).toBe(0);
    expect(runMcpServer).toHaveBeenCalledOnce();
  });

  it("prints an error and exits 2 when the server module cannot be loaded", async () => {
    const t = testIo(repo.dir);
    const code = await mcpCommand(async () => {
      throw new Error("Cannot find module '../mcp/server.js'");
    }).run([], t.io);
    expect(code).toBe(2);
    expect(t.stderr()).toContain("MCP server is not available");
  });
});

describe("opendrs init --llm", () => {
  const read = (path: string) => readFileSync(join(repo.dir, path), "utf8");
  const config = () => parseConfigText(read(".opendrs.yml")).llm;
  const stepInputs = () => parse(read(".github/workflows/opendrs.yml")).jobs.opendrs.steps[1].with;

  it("turns the judge on for the one provider whose key is set", async () => {
    expect(await runCli(["init", "--llm", "auto"], testIo(repo.dir, { GEMINI_API_KEY: "k" }).io)).toBe(0);
    expect(config()).toMatchObject({ enabled: true, provider: "gemini", model: "gemini-4-hydrogen" });
    expect(stepInputs()).toEqual({ "llm-api-key": "${{ secrets.GEMINI_API_KEY }}" });
  });

  it("writes nothing when no key or several keys are set", async () => {
    expect(await runCli(["init", "--llm", "auto"], testIo(repo.dir).io)).not.toBe(0);
    const several = testIo(repo.dir, { GEMINI_API_KEY: "k", XAI_API_KEY: "k" });
    expect(await runCli(["init", "--llm", "auto"], several.io)).not.toBe(0);
    expect(several.stderr()).toMatch(/gemini, xai/);
    expect(existsSync(join(repo.dir, ".opendrs.yml"))).toBe(false);
  });

  it("takes a named local provider, asks for a model and passes no CI secret", async () => {
    const cliOutput = testIo(repo.dir);
    expect(await runCli(["init", "--llm", "ollama"], cliOutput.io)).toBe(0);
    expect(config()).toMatchObject({ enabled: true, provider: "ollama" });
    expect(cliOutput.stdout()).toMatch(/llm\.model/);
    expect(stepInputs()).toBeUndefined();
  });

  it("rejects an unknown provider", async () => {
    expect(await runCli(["init", "--llm", "nope"], testIo(repo.dir).io)).not.toBe(0);
  });

  it("without --llm leaves the judge off and mentions a key it found", async () => {
    const cliOutput = testIo(repo.dir, { XAI_API_KEY: "k" });
    await runCli(["init"], cliOutput.io);
    expect(config().enabled).toBe(false);
    expect(cliOutput.stdout()).toContain("--llm xai");
  });
});

describe("opendrs init --llm on a repository that already has a file", () => {
  it.each([".opendrs.yml", ".github/workflows/opendrs.yml"])("writes nothing when %s exists", async (existing) => {
    mkdirSync(join(repo.dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(repo.dir, existing), "mine: true\n");
    const cliOutput = testIo(repo.dir);
    expect(await runCli(["init", "--llm", "gemini"], cliOutput.io)).not.toBe(0);
    expect(cliOutput.stderr()).toContain("--force");
    const other = existing === ".opendrs.yml" ? ".github/workflows/opendrs.yml" : ".opendrs.yml";
    expect(existsSync(join(repo.dir, other))).toBe(false);
  });

  it("says a local provider needs a self-hosted runner", async () => {
    const cliOutput = testIo(repo.dir);
    await runCli(["init", "--llm", "ollama"], cliOutput.io);
    expect(cliOutput.stdout()).toMatch(/self-hosted runner/);
  });
});
