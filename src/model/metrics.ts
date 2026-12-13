import type { BacktestMetrics, ModelWeights, ScoreCalibration, SourceKind, SourceMetrics, ThresholdOutcome } from "../domain/types.js";
import { scoreSignals } from "./logistic.js";
import type { ReplayRow } from "./replay.js";

const positivesOf = (labels: number[]) => labels.reduce((n, y) => n + (y === 1 ? 1 : 0), 0);

/**
 * Meta's metric: the share of all positives that fall in the top `pct`% of commits by score.
 * The cut is n·pct/100 slots (may be fractional). A tie group straddling the cut is credited
 * its expected share under random tie-breaking, so the result is deterministic and a model
 * gets no credit for ties (a constant model captures exactly pct%).
 */
export function capturedAt(scores: number[], labels: number[], pct: number): number {
  const totalPositives = positivesOf(labels);
  if (totalPositives === 0) return 0;
  const order = scores.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
  let slots = (scores.length * pct) / 100;
  let captured = 0;
  for (let start = 0; start < order.length && slots > 0; ) {
    let end = start;
    let groupPositives = 0;
    while (end < order.length && scores[order[end]!] === scores[order[start]!]) {
      if (labels[order[end]!] === 1) groupPositives++;
      end++;
    }
    const size = end - start;
    captured += groupPositives * Math.min(1, slots / size);
    slots -= size;
    start = end;
  }
  return captured / totalPositives;
}

/** ROC-AUC via the Mann-Whitney U statistic with average ranks for ties. 0.5 if a class is absent. */
export function auc(scores: number[], labels: number[]): number {
  const positives = positivesOf(labels);
  const negatives = labels.length - positives;
  if (positives === 0 || negatives === 0) return 0.5;
  const order = scores.map((_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  let positiveRankSum = 0;
  for (let start = 0; start < order.length; ) {
    let end = start;
    while (end < order.length && scores[order[end]!] === scores[order[start]!]) end++;
    const averageRank = (start + 1 + end) / 2;
    for (let i = start; i < end; i++) if (labels[order[i]!] === 1) positiveRankSum += averageRank;
    start = end;
  }
  return (positiveRankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

/** (share gated, share of positives captured) from 0 to 1 in 5 % steps. */
export function captureCurve(scores: number[], labels: number[]): Array<[number, number]> {
  return Array.from({ length: 21 }, (_, i): [number, number] => [i / 20, i === 0 ? 0 : capturedAt(scores, labels, i * 5)]);
}

const PERCENTILE_KEYS = [50, 75, 90, 95, 99];

/** Score distribution of history (linear interpolation between order statistics). */
export function percentiles(scores: number[]): Record<string, number> {
  if (scores.length === 0) return {};
  const sorted = [...scores].sort((a, b) => a - b);
  const out: Record<string, number> = {};
  for (const p of PERCENTILE_KEYS) {
    const pos = ((sorted.length - 1) * p) / 100;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    out[String(p)] = sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
  }
  return out;
}

const RELIABILITY_BUCKETS = 10;

/**
 * Measures how well scores match the observed rate of incident-linked commits. Scores that are not
 * finite are left out.
 *
 * @param scores - One score per commit, 0 to 1.
 * @param labels - One 0/1 label per commit, in the same order.
 * @returns The Brier score, ECE and reliability table, or undefined when there is no score to measure.
 */
export function measureCalibration(scores: number[], labels: number[]): ScoreCalibration | undefined {
  const buckets = Array.from({ length: RELIABILITY_BUCKETS }, () => ({ commits: 0, scoreSum: 0, positives: 0 }));
  let commits = 0;
  let scoreSum = 0;
  let squaredErrorSum = 0;
  scores.forEach((score, index) => {
    if (!Number.isFinite(score)) return;
    const label = labels[index]!;
    const bucket = buckets[Math.min(RELIABILITY_BUCKETS - 1, Math.floor(score * RELIABILITY_BUCKETS))]!;
    bucket.commits++;
    bucket.scoreSum += score;
    bucket.positives += label;
    commits++;
    scoreSum += score;
    squaredErrorSum += (score - label) ** 2;
  });
  if (commits === 0) return undefined;
  return {
    brier: squaredErrorSum / commits,
    ece: buckets.reduce((gapSum, bucket) => gapSum + Math.abs(bucket.scoreSum - bucket.positives), 0) / commits,
    meanScore: scoreSum / commits,
    reliability: buckets.flatMap((bucket, index) =>
      bucket.commits === 0
        ? []
        : [{
            from: index / RELIABILITY_BUCKETS,
            to: (index + 1) / RELIABILITY_BUCKETS,
            commits: bucket.commits,
            meanScore: bucket.scoreSum / bucket.commits,
            observedRate: bucket.positives / bucket.commits,
          }],
    ),
  };
}

const SWEEP_THRESHOLDS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

/**
 * Counts what each score threshold would have approved and which incident-linked commits it would
 * have let through. Only the score is checked: the gate's other rules are not applied.
 *
 * @param scores - One score per commit.
 * @param labels - One 0/1 label per commit, in the same order.
 * @returns One outcome per threshold, lowest first; empty when there are no commits.
 */
export function sweepThresholds(scores: number[], labels: number[]): ThresholdOutcome[] {
  if (scores.length === 0) return [];
  const positives = positivesOf(labels);
  return SWEEP_THRESHOLDS.map((threshold) => {
    // Strictly below, as the gate compares a score with `thresholds.green`.
    const approvedLabels = labels.filter((_, index) => scores[index]! < threshold);
    const missed = positivesOf(approvedLabels);
    return {
      threshold,
      approved: approvedLabels.length,
      approveRate: approvedLabels.length / scores.length,
      missed,
      // The denominator is every incident-linked commit, not the approved ones.
      ...(positives > 0 && { missRate: missed / positives }),
    };
  });
}

/** Below this many commits ECE is mostly noise, so a smaller group gets no ECE and no warning. */
export const MIN_CALIBRATION_COMMITS = 100;

/** The ECE above which scores are reported as poorly calibrated: off by 10 points on average. */
const ECE_WARNING_LEVEL = 0.1;

/**
 * Describes poor calibration and what to do about it.
 *
 * @param metrics - The metrics of the model in use.
 * @param isCalibrated - Whether that model came from `opendrs calibrate`.
 * @returns The warning, or undefined when the ECE is acceptable or there is too little data to judge it.
 */
export function calibrationWarning(metrics: BacktestMetrics, isCalibrated: boolean): string | undefined {
  const { calibration, commits, positives, baseRate } = metrics;
  if (!calibration || commits < MIN_CALIBRATION_COMMITS || positives === 0 || calibration.ece <= ECE_WARNING_LEVEL) return undefined;
  const fix = isCalibrated
    ? "Re-run `opendrs calibrate` once there is newer labelled history. If the ECE stays high, `thresholds.mode: percentile` gates on a score's rank in your history instead of its value."
    : "Run `opendrs calibrate` to fit the model to this repository.";
  return `Scores do not match observed rates: ECE ${calibration.ece.toFixed(3)} is above ${ECE_WARNING_LEVEL} (mean score ${calibration.meanScore.toFixed(3)}, observed rate ${baseRate.toFixed(3)}). ${fix}`;
}

/**
 * Computes every metric that needs only scores and labels.
 *
 * @param scores - One score per commit.
 * @param labels - One 0/1 label per commit, in the same order.
 * @returns The metrics, without `calibration` and `thresholdSweep` when there are no commits.
 */
export function evaluate(scores: number[], labels: number[]): BacktestMetrics {
  const positives = positivesOf(labels);
  const calibration = measureCalibration(scores, labels);
  return {
    commits: scores.length,
    positives,
    baseRate: scores.length === 0 ? 0 : positives / scores.length,
    capturedAt: {
      "5": capturedAt(scores, labels, 5),
      "10": capturedAt(scores, labels, 10),
      "50": capturedAt(scores, labels, 50),
    },
    auc: auc(scores, labels),
    ...(calibration && { calibration, thresholdSweep: sweepThresholds(scores, labels) }),
  };
}

const SOURCE_KINDS: SourceKind[] = ["human", "bot", "agent"];

/**
 * Scores replayed commits with a model and evaluates them, overall and per source.
 *
 * @param rows - The commits to score. The caller leaves out those the model was trained on.
 * @param model - The model to score them with.
 * @returns The metrics, with `bySource` when the rows say who wrote them.
 */
export function evaluateRows(rows: ReplayRow[], model: ModelWeights): BacktestMetrics {
  const scoredRows = rows.map((row) => ({ row, score: scoreSignals(row.signals, model).score }));
  const evaluateScored = (group: typeof scoredRows) => evaluate(group.map(({ score }) => score), group.map(({ row }) => row.label));
  const describeGroup = (group: typeof scoredRows, source: SourceKind, agentName?: string): SourceMetrics => {
    const { commits, positives, baseRate, auc, calibration } = evaluateScored(group);
    const isLargeEnough = commits >= MIN_CALIBRATION_COMMITS;
    return {
      source,
      ...(agentName !== undefined && { agentName }),
      commits,
      positives,
      baseRate,
      ...(calibration && { meanScore: calibration.meanScore }),
      ...(calibration && isLargeEnough && { ece: calibration.ece, brier: calibration.brier }),
      ...(isLargeEnough && positives > 0 && positives < commits && { auc }),
    };
  };

  const kinds = SOURCE_KINDS.flatMap((source) => {
    const group = scoredRows.filter(({ row }) => row.source === source);
    return group.length === 0 ? [] : [describeGroup(group, source)];
  });
  const agentNames = [...new Set(rows.flatMap((row) => row.agentName ?? []))].sort();
  const agents = agentNames
    .map((agentName) => describeGroup(scoredRows.filter(({ row }) => row.agentName === agentName), "agent", agentName))
    .filter((group) => group.commits >= MIN_CALIBRATION_COMMITS);
  const bySource = [...kinds, ...agents];
  return { ...evaluateScored(scoredRows), ...(bySource.length > 0 && { bySource }) };
}
