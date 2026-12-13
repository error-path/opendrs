import type { SignalProvider } from "../domain/types.js";
import { plural, unknown } from "./util.js";

/** Opt-in signal: unresolved review threads opened by the AI reviewers `aiReviewFindings.reviewers` names. */
export const AI_REVIEW_SIGNAL_ID = "ai_review.unresolved";

/**
 * Emits `log1p` of the unresolved AI review threads. Emits nothing when the engine set no findings
 * (no reviewer is named, or a history replay).
 *
 * Findings that could not be read are `unknown` and count as one thread, never as none; the gate
 * also sends such a PR to a human.
 *
 * @param context - The scoring context; `aiReviewFindings` holds the counts or why there are none.
 * @returns The one signal, or an empty list.
 */
export const aiReviewSignals: SignalProvider = async ({ aiReviewFindings, config }) => {
  if (!aiReviewFindings) return [];
  if ("unreadable" in aiReviewFindings) {
    return [{ ...unknown(AI_REVIEW_SIGNAL_ID, `AI review findings unknown, counted as one: ${aiReviewFindings.unreadable}`), value: Math.log1p(1) }];
  }
  const { openThreads, unconfirmedThreads } = aiReviewFindings;
  const threadCount = openThreads + unconfirmedThreads;
  const unconfirmed = unconfirmedThreads > 0 ? `, ${unconfirmedThreads} of them resolved only by the PR author or a bot` : "";
  return [
    {
      id: AI_REVIEW_SIGNAL_ID,
      value: Math.log1p(threadCount),
      status: "observed",
      summary: `${plural(threadCount, "unresolved AI review thread")} (${config.aiReviewFindings.reviewers.join(", ")})${unconfirmed}`,
      evidence: [],
    },
  ];
};
