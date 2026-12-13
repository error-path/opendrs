import { basename } from "node:path";
import type { ModelWeights, Signal } from "../domain/types.js";
import { OpendrsError } from "../domain/types.js";
import type { OpendrsConfig } from "../domain/config.js";
import { DEFAULT_WEIGHTS, isRaiseOnlySignal } from "./defaults.js";
import { fitLogistic, resampleNegatives, timeSplit } from "./fit.js";
import { featureValues, scoreSignals } from "./logistic.js";
import { calibrationWarning, evaluate, evaluateRows, percentiles } from "./metrics.js";
import { replayHistory, type ReplayRow } from "./replay.js";

export interface HistoryRunOptions {
  repoDir: string;
  config: OpendrsConfig;
  /** Only commits newer than this (ISO date or git date string). */
  since?: string;
  maxCommits?: number;
  /** Progress callback for CLI output. */
  onProgress?: (done: number, total: number) => void;
  /** Ref to replay from; also where the import graph is built. Default "HEAD". */
  head?: string;
  /**
   * External labels. When set, exactly these commits are replayed, with these labels: SZZ-lite
   * labelling and the label horizon are skipped. `since` and `maxCommits` still bound the walk.
   */
  labels?: Map<string, 0 | 1>;
}

/**
 * Fits weights on the repository's own labelled history (spec §5).
 *
 * @param opts - The repository, its config and the history window.
 * @returns The model, and the replay's warnings plus one when the held-out scores are poorly calibrated.
 * @throws {@link OpendrsError} If no training commit has a positive label.
 */
export async function calibrate(opts: HistoryRunOptions): Promise<{ model: ModelWeights; warnings: string[] }> {
  const { rows, warnings } = await replayHistory(opts);
  const model = fitModel(rows, DEFAULT_WEIGHTS, basename(opts.repoDir));
  const warning = model.metrics && calibrationWarning(model.metrics, true);
  return { model, warnings: warning ? [...warnings, warning] : warnings };
}

const RESAMPLE_RATIO = 5;
const RESAMPLE_SEED = 1;

/**
 * Fits a model to labelled commits. Chooses the penalty and the fit-vs-priors decision on the
 * oldest 80 % (negatives resampled 5:1) and evaluates that fit on the newest 20 % for `metrics`;
 * then refits the chosen penalty on every row for the returned weights, so the newest history is not
 * thrown away. Features the history never varies (e.g. llm.semantic when no LLM scores were
 * collected) keep their prior weight.
 *
 * @param rows - The labelled commits.
 * @param prior - The weights the fit is pulled toward.
 * @param repo - The repository's name, recorded in `trainedOn`.
 * @returns The model with its percentiles, training window and held-out metrics.
 * @throws {@link OpendrsError} If no training commit has a positive label.
 */
export function fitModel(rows: ReplayRow[], prior: ModelWeights = DEFAULT_WEIGHTS, repo?: string): ModelWeights {
  const { train, test } = timeSplit(rows);
  const positives = train.filter((r) => r.label === 1).length;
  if (positives === 0) {
    throw new OpendrsError(
      `No positive labels among ${train.length} training commits (no reverts, fix-blamed commits or incidents). ` +
        "Add .opendrs/incidents.jsonl or widen --since/--max-commits.",
      "usage",
    );
  }

  const ids = [...new Set([...Object.keys(prior.weights), ...rows.flatMap((r) => r.signals.map((s) => s.id))])].sort();
  const fitOn = (part: ReplayRow[], l2: number) => {
    const sample = resampleNegatives(part, (r) => r.label === 1, RESAMPLE_RATIO, RESAMPLE_SEED);
    const fit = fitLogistic(
      sample.map((r) => featureVector(r.signals, ids, prior.priors)),
      sample.map((r) => r.label),
      { l2, priorWeights: ids.map((id) => prior.weights[id] ?? 0) },
    );
    return { sample, fit };
  };
  const choice = chooseL2(train, ids, prior, fitOn);
  // Keep the priors when the fit could not beat them on unseen validation commits: a noisy or
  // small history should not replace a sensible default with a worse model.
  const keepPriors = choice.priorsAuc !== undefined && choice.priorsAuc >= choice.auc;
  const priorsModel: ModelWeights = { version: 1, intercept: prior.intercept, weights: { ...prior.weights }, ...(prior.priors ? { priors: prior.priors } : {}) };
  const fitted = (part: ReplayRow[]): ModelWeights => {
    const { sample, fit } = fitOn(part, choice.l2);
    // Prior correction (King & Zeng 2001): the fit saw the resampled positive rate; shift the
    // intercept so scores are probabilities at the real base rate of the rows it was fitted on.
    const sampleRate = sample.filter((r) => r.label === 1).length / sample.length;
    const trueRate = part.filter((r) => r.label === 1).length / part.length;
    const correction = trueRate < 1 && sampleRate < 1 ? Math.log(((1 - trueRate) / trueRate) * (sampleRate / (1 - sampleRate))) : 0;
    return {
      version: 1,
      intercept: fit.intercept - correction,
      weights: toModelWeights(ids, fit.weights),
      ...(prior.priors ? { priors: prior.priors } : {}),
    };
  };
  // `metrics` always describe a model that never saw the test commits: the priors, or the fit on
  // the oldest 80 %. The returned fit is the same setting refitted on every row.
  const all = [...train, ...test];
  const evaluated = keepPriors ? priorsModel : fitted(train);
  const model = keepPriors ? priorsModel : fitted(all);
  const window = keepPriors ? train : all;
  const score = (r: ReplayRow) => scoreSignals(r.signals, model).score;
  return {
    ...model,
    percentiles: percentiles(rows.map(score)),
    trainedOn: {
      ...(repo ? { repo } : {}),
      commits: window.length,
      positives: window.filter((r) => r.label === 1).length,
      from: isoTime(window[0]!.time),
      to: isoTime(window[window.length - 1]!.time),
    },
    metrics: evaluateRows(test, evaluated),
    ...(choice.priorsAuc !== undefined
      ? { calibration: { chosen: keepPriors ? "priors" : "fitted", validationAuc: { fitted: choice.auc, priors: choice.priorsAuc } } }
      : {}),
  };
}

/**
 * Names the fitted weights and floors the raise-only ones at 0, so neither the LLM judge nor
 * commit authorship can ever lower a score.
 *
 * @param ids - The signal ids, in the order they were fitted.
 * @param fittedWeights - One weight per id.
 * @returns The weights by signal id.
 */
function toModelWeights(ids: string[], fittedWeights: number[]): Record<string, number> {
  return Object.fromEntries(ids.map((id, index) => [id, isRaiseOnlySignal(id) ? Math.max(0, fittedWeights[index]!) : fittedWeights[index]!]));
}

const L2_CANDIDATES = [10, 1, 0.1, 0.01];

/**
 * Pick the penalty by a second time-ordered split inside the training window, so the held-out
 * test commits stay unseen. Strongest penalty (closest to the priors) wins unless a weaker one
 * ranks validation commits clearly better. Also scores the priors on the same slice, so the
 * caller can keep them when no fit beats them.
 */
function chooseL2(
  train: ReplayRow[],
  ids: string[],
  prior: ModelWeights,
  fitOn: (part: ReplayRow[], l2: number) => { fit: { intercept: number; weights: number[] } },
): { l2: number; auc: number; priorsAuc?: number } {
  const { train: inner, test: validation } = timeSplit(train);
  const labels = validation.map((r) => r.label);
  if (!inner.some((r) => r.label === 1) || !labels.includes(1) || !labels.includes(0)) return { l2: L2_CANDIDATES[0]!, auc: NaN };
  let best = { l2: L2_CANDIDATES[0]!, auc: -Infinity };
  for (const l2 of L2_CANDIDATES) {
    const { fit } = fitOn(inner, l2);
    const model: ModelWeights = { version: 1, intercept: fit.intercept, weights: toModelWeights(ids, fit.weights), priors: prior.priors };
    const { auc } = evaluate(validation.map((r) => scoreSignals(r.signals, model).score), labels);
    if (auc > best.auc + 0.005) best = { l2, auc };
  }
  const priorsAuc = evaluate(validation.map((r) => scoreSignals(r.signals, prior).score), labels).auc;
  return { ...best, priorsAuc };
}

/** Same value rule as scoreSignals, so fitting and scoring see identical x. */
function featureVector(signals: Signal[], ids: string[], priors: Record<string, number> | undefined): number[] {
  const values = featureValues(signals, priors);
  return ids.map((id) => values.get(id) ?? priors?.[id] ?? 0);
}

const isoTime = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();
