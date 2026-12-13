import type { ChangedFile, Evidence, Signal, SignalProvider } from "../domain/types.js";
import { matchGlob } from "../git/glob.js";
import { countedFiles } from "./util.js";

/**
 * Files whose new or old path matches a glob. Ignored files are included on purpose:
 * `paths.ignore` must not be a way around a hard block.
 */
function matches(files: ChangedFile[], globs: string[], kind: string): Evidence[] {
  const out: Evidence[] = [];
  for (const f of files) {
    const hitNew = globs.find((g) => matchGlob(g, f.path, { ignoreCase: true }));
    if (hitNew) {
      out.push({ file: f.path, detail: `matches ${kind} glob "${hitNew}"` });
      continue;
    }
    const hitOld = f.oldPath ? globs.find((g) => matchGlob(g, f.oldPath!, { ignoreCase: true })) : undefined;
    if (hitOld) out.push({ file: f.path, detail: `renamed from ${f.oldPath}, which matches ${kind} glob "${hitOld}"` });
  }
  return out;
}

function signal(id: string, evidence: Evidence[], label: string): Signal {
  return {
    id,
    value: evidence.length > 0 ? 1 : 0,
    status: "observed",
    summary: evidence.length > 0 ? `${evidence.length} changed file(s) in ${label} paths` : `No changed file in ${label} paths`,
    evidence,
  };
}

/**
 * Computes the spec §4 "paths.*" signals. Unlike the other two, `paths.config` skips ignored files:
 * it blocks nothing, and a vendored manifest configures nothing in this repository.
 *
 * @param ctx - The diff and the config with the globs.
 * @returns `paths.critical`, `paths.blocked` and `paths.config`, each 1 when a changed file matches.
 */
export const pathsSignals: SignalProvider = async (ctx) => {
  const { files } = ctx.diff;
  const { critical, block, config } = ctx.config.paths;
  return [
    signal("paths.critical", matches(files, critical, "critical"), "critical"),
    signal("paths.blocked", matches(files, block, "block"), "blocked"),
    signal("paths.config", matches(countedFiles(ctx), config, "config"), "config"),
  ];
};
