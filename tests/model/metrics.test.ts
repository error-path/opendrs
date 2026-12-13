import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS } from "../../src/model/defaults.js";
import { auc, calibrationWarning, captureCurve, capturedAt, evaluate, evaluateRows, measureCalibration, percentiles, sweepThresholds } from "../../src/model/metrics.js";
import { syntheticRows } from "./synthetic.js";

describe("capturedAt", () => {
  it("is the share of all positives that fall in the top pct% by score", () => {
    const scores = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.0];
    const labels = [1, 0, 1, 0, 0, 0, 0, 0, 0, 1];
    expect(capturedAt(scores, labels, 10)).toBeCloseTo(1 / 3, 12);
    expect(capturedAt(scores, labels, 30)).toBeCloseTo(2 / 3, 12);
    expect(capturedAt(scores, labels, 100)).toBe(1);
    expect(capturedAt(scores, labels, 0)).toBe(0);
  });

  it("does not depend on input order", () => {
    const scores = [0.1, 0.9, 0.5, 0.7];
    const labels = [0, 1, 0, 1];
    expect(capturedAt(scores, labels, 50)).toBe(1);
    expect(capturedAt([...scores].reverse(), [...labels].reverse(), 50)).toBe(1);
  });

  it("gives ties at the cut their expected share, so a constant model captures exactly pct", () => {
    const scores = Array(20).fill(0.5);
    const labels = [1, 1, 1, 1, ...Array(16).fill(0)];
    expect(capturedAt(scores, labels, 5)).toBeCloseTo(0.05, 12);
    expect(capturedAt(scores, labels, 50)).toBeCloseTo(0.5, 12);
    expect(capturedAt(scores, [...labels].reverse(), 50)).toBeCloseTo(0.5, 12);
  });

  it("splits only the tie group that straddles the cut", () => {
    // top 50% of 4 = 2 slots: one clear winner (positive) then a 2-way tie with one positive.
    expect(capturedAt([0.9, 0.5, 0.5, 0.1], [1, 1, 0, 1], 50)).toBeCloseTo((1 + 0.5) / 3, 12);
  });

  it("returns 0 when there are no positives", () => {
    expect(capturedAt([0.2, 0.1], [0, 0], 50)).toBe(0);
    expect(capturedAt([], [], 50)).toBe(0);
  });
});

describe("auc", () => {
  it("is 1 for perfect ranking, 0 for inverted, 0.5 for all ties", () => {
    expect(auc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0])).toBe(1);
    expect(auc([0.1, 0.2, 0.8, 0.9], [1, 1, 0, 0])).toBe(0);
    expect(auc([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0])).toBe(0.5);
  });

  it("counts tied positive/negative pairs as half (Mann-Whitney)", () => {
    // pairs (pos,neg): (0.8,0.8)=0.5, (0.8,0.2)=1, (0.3,0.8)=0, (0.3,0.2)=1 → 2.5/4
    expect(auc([0.8, 0.3, 0.8, 0.2], [1, 1, 0, 0])).toBeCloseTo(0.625, 12);
  });

  it("is 0.5 when one class is absent", () => {
    expect(auc([0.1, 0.9], [0, 0])).toBe(0.5);
    expect(auc([0.1, 0.9], [1, 1])).toBe(0.5);
  });
});

describe("captureCurve", () => {
  it("returns 21 points from (0,0) to (1,1) in 5% steps", () => {
    const curve = captureCurve([0.9, 0.1, 0.5, 0.3], [1, 0, 0, 1]);
    expect(curve).toHaveLength(21);
    expect(curve[0]).toEqual([0, 0]);
    expect(curve[20]).toEqual([1, 1]);
    expect(curve[10]).toEqual([0.5, 0.5]);
    for (let i = 1; i < curve.length; i++) expect(curve[i]![1]).toBeGreaterThanOrEqual(curve[i - 1]![1]);
  });
});

describe("percentiles", () => {
  it("returns linearly interpolated percentiles keyed 50/75/90/95/99", () => {
    const scores = Array.from({ length: 101 }, (_, i) => i / 100).reverse();
    const p = percentiles(scores);
    expect(Object.keys(p)).toEqual(["50", "75", "90", "95", "99"]);
    expect(p["50"]).toBeCloseTo(0.5, 12);
    expect(p["90"]).toBeCloseTo(0.9, 12);
    expect(p["99"]).toBeCloseTo(0.99, 12);
  });

  it("returns {} for no scores", () => {
    expect(percentiles([])).toEqual({});
  });
});

describe("evaluate", () => {
  it("bundles commits, positives, base rate, capture@5/10/50 and AUC", () => {
    const scores = Array.from({ length: 20 }, (_, i) => (20 - i) / 20);
    const labels = scores.map((_, i) => (i === 0 || i === 15 ? 1 : 0));
    expect(evaluate(scores, labels)).toEqual({
      commits: 20,
      positives: 2,
      baseRate: 0.1,
      capturedAt: { "5": 0.5, "10": 0.5, "50": 0.5 },
      auc: auc(scores, labels),
      calibration: measureCalibration(scores, labels),
      thresholdSweep: sweepThresholds(scores, labels),
    });
  });

  it("has no calibration and no sweep for no commits", () => {
    expect(evaluate([], [])).toEqual({ commits: 0, positives: 0, baseRate: 0, capturedAt: { "5": 0, "10": 0, "50": 0 }, auc: 0.5 });
  });
});

describe("measureCalibration", () => {
  it("computes the Brier score, ECE and a table of the buckets that hold commits", () => {
    const calibration = measureCalibration([0.1, 0.1, 0.8, 0.8], [0, 1, 1, 1])!;
    expect(calibration.brier).toBeCloseTo((0.01 + 0.81 + 0.04 + 0.04) / 4, 12);
    // Bucket gaps: |0.1 - 0.5| and |0.8 - 1|, each holding half of the commits.
    expect(calibration.ece).toBeCloseTo(0.3, 12);
    expect(calibration.meanScore).toBeCloseTo(0.45, 12);
    expect(calibration.reliability).toEqual([
      { from: 0.1, to: 0.2, commits: 2, meanScore: 0.1, observedRate: 0.5 },
      { from: 0.8, to: 0.9, commits: 2, meanScore: 0.8, observedRate: 1 },
    ]);
  });

  it("puts a score of exactly 0 in the first bucket and exactly 1 in the last", () => {
    const calibration = measureCalibration([0, 1], [0, 1])!;
    expect(calibration).toMatchObject({ brier: 0, ece: 0 });
    expect(calibration.reliability.map((bucket) => [bucket.from, bucket.to, bucket.commits])).toEqual([[0, 0.1, 1], [0.9, 1, 1]]);
  });

  it("works when only one class is present", () => {
    expect(measureCalibration([0.25, 0.25], [0, 0])!.ece).toBeCloseTo(0.25, 12);
    expect(measureCalibration([0.25, 0.25], [1, 1])!.ece).toBeCloseTo(0.75, 12);
  });

  it("leaves out scores that are not finite, and is undefined when none is left", () => {
    expect(measureCalibration([NaN, 0.5], [1, 1])!.reliability).toEqual([{ from: 0.5, to: 0.6, commits: 1, meanScore: 0.5, observedRate: 1 }]);
    expect(measureCalibration([NaN], [1])).toBeUndefined();
    expect(measureCalibration([], [])).toBeUndefined();
  });
});

describe("sweepThresholds", () => {
  it("counts commits strictly below each threshold, as the gate does, and divides misses by all positives", () => {
    const sweep = sweepThresholds([0.1, 0.2, 0.3, 0.95], [0, 1, 1, 1]);
    const outcomeAt = (threshold: number) => sweep.find((outcome) => outcome.threshold === threshold);
    expect(outcomeAt(0.05)).toEqual({ threshold: 0.05, approved: 0, approveRate: 0, missed: 0, missRate: 0 });
    expect(outcomeAt(0.3)).toEqual({ threshold: 0.3, approved: 2, approveRate: 0.5, missed: 1, missRate: 1 / 3 });
    expect(outcomeAt(0.9)).toEqual({ threshold: 0.9, approved: 3, approveRate: 0.75, missed: 2, missRate: 2 / 3 });
  });

  it("has no miss rate without positives, instead of a reassuring 0", () => {
    for (const outcome of sweepThresholds([0.1, 0.2], [0, 0])) expect(outcome).not.toHaveProperty("missRate");
  });

  it("never approves a score that is not a number, and is empty for no commits", () => {
    expect(sweepThresholds([NaN], [1]).every((outcome) => outcome.approved === 0)).toBe(true);
    expect(sweepThresholds([], [])).toEqual([]);
  });
});

describe("evaluateRows", () => {
  const rows = syntheticRows(450, 3);

  it("reports each source kind in a fixed order, then each agent with enough commits", () => {
    const sourced = rows.map((row, index) => {
      if (index < 200) return { ...row, source: "agent" as const, agentName: index < 120 ? "Claude Code" : "Devin" };
      return { ...row, source: index < 210 ? ("bot" as const) : ("human" as const) };
    });
    const bySource = evaluateRows(sourced, DEFAULT_WEIGHTS).bySource!;
    expect(bySource.map((group) => [group.source, group.agentName, group.commits])).toEqual([
      ["human", undefined, 240],
      ["bot", undefined, 10],
      ["agent", undefined, 200],
      ["agent", "Claude Code", 120],
    ]);
    const claudeRows = sourced.slice(0, 120);
    const claude = evaluateRows(claudeRows, DEFAULT_WEIGHTS);
    expect(bySource[3]).toEqual({
      source: "agent", agentName: "Claude Code", commits: 120, positives: claude.positives, baseRate: claude.baseRate,
      meanScore: claude.calibration!.meanScore, ece: claude.calibration!.ece, brier: claude.calibration!.brier, auc: claude.auc,
    });
  });

  it("gives a small group its counts but no ECE, Brier score or AUC", () => {
    const [group] = evaluateRows(rows.slice(0, 99).map((row) => ({ ...row, source: "bot" as const })), DEFAULT_WEIGHTS).bySource!;
    expect(Object.keys(group!).sort()).toEqual(["baseRate", "commits", "meanScore", "positives", "source"]);
  });

  it("gives a group with one class no AUC", () => {
    const [group] = evaluateRows(rows.map((row) => ({ ...row, label: 0 as const, source: "human" as const })), DEFAULT_WEIGHTS).bySource!;
    expect(group).toHaveProperty("ece");
    expect(group).not.toHaveProperty("auc");
  });

  it("has no breakdown for rows without a source", () => {
    expect(evaluateRows(rows, DEFAULT_WEIGHTS)).not.toHaveProperty("bySource");
  });
});

describe("calibrationWarning", () => {
  /** Metrics for `commits` commits that all score 0.5, of which the first `positives` are positive. */
  const metricsFor = (commits: number, positives: number) =>
    evaluate(Array(commits).fill(0.5), Array.from({ length: commits }, (_, index) => (index < positives ? 1 : 0)));

  it("names the gap and suggests calibrate for the default priors", () => {
    const warning = calibrationWarning(metricsFor(100, 10), false);
    expect(warning).toContain("ECE 0.400 is above 0.1");
    expect(warning).toContain("mean score 0.500, observed rate 0.100");
    expect(warning).toContain("Run `opendrs calibrate`");
  });

  it("suggests newer history or percentile thresholds for a calibrated model", () => {
    expect(calibrationWarning(metricsFor(100, 10), true)).toMatch(/Re-run `opendrs calibrate`.*thresholds\.mode: percentile/);
  });

  it.each([
    ["a well calibrated score", metricsFor(100, 45)],
    ["too few commits", metricsFor(99, 9)],
    ["no positives", metricsFor(100, 0)],
    ["no commits", metricsFor(0, 0)],
  ])("is silent for %s", (_, metrics) => {
    expect(calibrationWarning(metrics, false)).toBeUndefined();
  });
});
