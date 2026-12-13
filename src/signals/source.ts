import type { DetectedSource, Signal, SignalProvider } from "../domain/types.js";
import { topEvidence, unknown } from "./util.js";

/**
 * Turns one detected source kind into its 0/1 signal.
 *
 * @param id - The signal's id.
 * @param source - What was detected; absent when the caller detected nothing.
 * @param presentSummary - The summary when the kind wrote part of the change.
 * @param absentSummary - The summary when it did not.
 * @returns The signal, `unknown` when the commits were not available.
 */
function sourceSignal(id: string, source: DetectedSource | undefined, presentSummary: string, absentSummary: string): Signal {
  if (source?.isPresent === undefined) return unknown(id, "the change's commits are not available, so who wrote them is not known");
  return {
    id,
    value: source.isPresent ? 1 : 0,
    status: "derived",
    summary: source.isPresent ? presentSummary : absentSummary,
    evidence: topEvidence(source.evidence.map((detail) => ({ detail }))),
  };
}

/**
 * Computes the "source.*" signals: whether an AI agent or a bot account wrote part of the change.
 * Commit text decides most of this, so their weights may never be negative (see `isRaiseOnlySignal`).
 *
 * @param ctx - The context, with the sources the engine or the replay detected.
 * @returns `source.agent` and `source.bot`.
 */
export const sourceSignals: SignalProvider = async (ctx) => [
  sourceSignal("source.agent", ctx.source?.agent, "An AI coding agent wrote part of this change", "No AI coding agent recognised in this change"),
  sourceSignal("source.bot", ctx.source?.bot, "A bot account wrote this change", "No bot account wrote this change"),
];
