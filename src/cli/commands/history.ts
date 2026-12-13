import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../../domain/config.js";
import { OpendrsError, type BacktestMetrics } from "../../domain/types.js";
import { loadModel } from "../../engine.js";
import { backtest } from "../../model/backtest.js";
import { calibrate, type HistoryRunOptions } from "../../model/calibrate.js";
import { MIN_CALIBRATION_COMMITS } from "../../model/metrics.js";
import { parsePositiveInt, pct } from "../args.js";
import { repoFileToWrite, repoRoot } from "../repo.js";
import type { CliIo, Command } from "../types.js";

const HISTORY_OPTIONS = `  --since <date>       Only use commits after this date (e.g. 2026-01-01)
  --max-commits <n>    Use at most n commits (default: history.maxCommits)
  --label-horizon-days <n>
                       Leave out commits newer than n days before the newest one: their
                       bugs may not be found yet (default: history.labelHorizonDays; 0 = off)`;

/** Formats an optional 0-1 figure; "-" when it was not measured. */
const formatDecimal = (value: number | undefined) => value?.toFixed(3) ?? "-";

/**
 * Lays out a table: the first column left-aligned, the others right-aligned.
 *
 * @param rows - The cells, header row first.
 * @returns One line per row.
 */
function renderTable(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((cells) => cells[column]!.length)));
  return rows.map((cells) => cells.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]! + 3))).join(""));
}

/**
 * Renders how well scores match observed rates: ECE, Brier score, the reliability table and the
 * breakdown by source.
 *
 * @param name - What was evaluated, e.g. "default priors".
 * @param metrics - Its metrics.
 * @returns The lines to print; none when the metrics hold no calibration figures.
 */
function renderCalibration(name: string, metrics: BacktestMetrics): string[] {
  const { calibration, commits, positives, baseRate, bySource } = metrics;
  if (!calibration) return [];
  const heading = `Score calibration: ${name}, ${commits} commits`;
  if (positives === 0) return ["", heading, "No incident-linked commits, so calibration and miss rates cannot be judged."];
  const lines = [
    "",
    heading,
    `ECE ${formatDecimal(calibration.ece)} (0 is perfect)   Brier score ${formatDecimal(calibration.brier)} (0 is perfect; always scoring the base rate gives ${formatDecimal(baseRate * (1 - baseRate))})`,
    ...renderTable([
      ["score", "commits", "mean score", "observed rate"],
      ...calibration.reliability.map((bucket) => [`${bucket.from.toFixed(1)}-${bucket.to.toFixed(1)}`, String(bucket.commits), formatDecimal(bucket.meanScore), pct(bucket.observedRate)]),
    ]),
  ];
  if (commits < MIN_CALIBRATION_COMMITS) lines.push(`Fewer than ${MIN_CALIBRATION_COMMITS} commits: read these numbers as rough.`);
  if (bySource) {
    lines.push(
      "",
      ...renderTable([
        ["source", "commits", "positives", "base rate", "mean score", "ECE", "Brier", "AUC"],
        ...bySource.map((group) => [
          group.agentName === undefined ? group.source : `agent: ${group.agentName}`,
          String(group.commits),
          String(group.positives),
          pct(group.baseRate),
          formatDecimal(group.meanScore),
          formatDecimal(group.ece),
          formatDecimal(group.brier),
          formatDecimal(group.auc),
        ]),
      ]),
      `-: not measured (fewer than ${MIN_CALIBRATION_COMMITS} commits or, for AUC, only one label). An agent has its own row from ${MIN_CALIBRATION_COMMITS} commits.`,
    );
  }
  return lines;
}

/**
 * Renders what each score threshold would have approved and missed.
 *
 * @param name - What was evaluated, e.g. "default priors".
 * @param metrics - Its metrics.
 * @returns The lines to print; none when there is no sweep or no incident-linked commit to miss.
 */
function renderThresholdSweep(name: string, metrics: BacktestMetrics): string[] {
  const { thresholdSweep, commits, positives } = metrics;
  if (!thresholdSweep || positives === 0) return [];
  return [
    "",
    `Threshold sweep: ${name}, ${commits} commits, ${positives} incident-linked`,
    ...renderTable([
      ["threshold", "approved", "approve rate", "missed", "miss rate"],
      ...thresholdSweep.map((outcome) => [outcome.threshold.toFixed(2), String(outcome.approved), pct(outcome.approveRate), String(outcome.missed), pct(outcome.missRate)]),
    ]),
    "approved: commits scoring below the threshold. miss rate: approved incident-linked commits / all incident-linked commits.",
    "Score threshold only: the real gate also applies blocked paths, the size cap and its other rules.",
  ];
}

/** Meta's published LR baseline (arXiv 2410.06351): SEVs captured at 5/10/50 % gated. */
const META_LR = { "5": 0.187, "10": 0.279, "50": 0.846 };

async function historyRun(args: string[], io: CliIo, label: string) {
  const { values } = parseArgs({
    args,
    options: {
      since: { type: "string" },
      "max-commits": { type: "string" },
      "label-horizon-days": { type: "string" },
      json: { type: "boolean" },
      brief: { type: "boolean" },
    },
  });
  const maxCommits = parsePositiveInt("--max-commits", values["max-commits"]);
  const horizon = values["label-horizon-days"];
  if (horizon !== undefined && !/^\d+$/.test(horizon)) {
    throw new OpendrsError(`--label-horizon-days must be a non-negative integer, got '${horizon}'`, "usage");
  }
  const repoDir = await repoRoot(io.cwd);
  const config = await loadConfig(repoDir);
  if (horizon !== undefined) config.history.labelHorizonDays = Number(horizon);
  const opts: HistoryRunOptions = {
    repoDir,
    config,
    since: values.since,
    maxCommits,
    onProgress: (done, total) => io.progress(`${label}: ${done}/${total} commits`),
  };
  return { opts, json: values.json === true, brief: values.brief === true };
}

export const calibrateCommand: Command = {
  name: "calibrate",
  summary: "Fit the model to this repository's history",
  help: `Usage: opendrs calibrate [options]

Label past commits (reverts, SZZ-blamed fixes, .opendrs/incidents.jsonl), fit the
logistic model on the oldest 80 %, evaluate on the newest 20 %, and write the
model to config.model (default .opendrs/model.json). Commit that file.

Options:
${HISTORY_OPTIONS}`,

  async run(args, io) {
    const { opts, brief } = await historyRun(args, io, "calibrate");
    if (brief) throw new OpendrsError("--brief is not a calibrate option (it stays valid on backtest)", "usage");
    const { model, warnings } = await calibrate(opts);
    io.progress("");
    for (const w of warnings) io.err(`opendrs: warning: ${w}`);
    const file = await repoFileToWrite(opts.repoDir, opts.config.model);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(model, null, 2) + "\n");

    io.out(`Wrote calibrated model to ${opts.config.model}`);
    const t = model.trainedOn;
    if (t) io.out(`Trained on ${t.commits} commits (${t.positives} positive), ${t.from} to ${t.to}`);
    const c = model.calibration;
    if (c?.chosen === "priors") {
      io.out(
        `Kept the default priors: the fitted weights did not beat them on validation commits (AUC ${c.validationAuc.fitted.toFixed(2)} vs ${c.validationAuc.priors.toFixed(2)}).`,
      );
    }
    const heldOutMetrics = model.metrics;
    if (heldOutMetrics) {
      const evaluatedModel = c?.chosen === "priors" ? "the default priors, which were not fitted" : "fit on the oldest 80 %; the saved model is refitted on all";
      io.out(
        `Held-out newest 20 % (${evaluatedModel}):  captured@5%  ${pct(heldOutMetrics.capturedAt["5"])}   @10%  ${pct(heldOutMetrics.capturedAt["10"])}   @50%  ${pct(heldOutMetrics.capturedAt["50"])}   AUC ${heldOutMetrics.auc.toFixed(2)}`,
      );
      for (const line of renderCalibration("held-out newest 20 %", heldOutMetrics)) io.out(line);
      io.out("");
    } else {
      io.out("The model has no held-out metrics (too few labelled commits to evaluate).");
    }
    io.out("Run `opendrs backtest` to compare it with the default priors.");
    return 0;
  },
};

function row(name: string, c: Record<string, number | undefined>, m?: BacktestMetrics): string {
  const cells = [pct(c["5"]), pct(c["10"]), pct(c["50"])].map((s) => s.padStart(14));
  const rest = m
    ? [m.auc.toFixed(2).padStart(6), String(m.commits).padStart(9), String(m.positives).padStart(10), pct(m.baseRate).padStart(10)]
    : ["-".padStart(6), "-".padStart(9), "-".padStart(10), "-".padStart(10)];
  return name.padEnd(28) + cells.join("") + rest.join("");
}

export const backtestCommand: Command = {
  name: "backtest",
  summary: "Replay history and measure how many incident-linked commits the score catches",
  help: `Usage: opendrs backtest [options]

Score past commits point-in-time and report the share of incident-linked commits
captured when gating the riskiest 5 / 10 / 50 % of commits, plus ROC-AUC, for the
default priors and (when config.model exists) the calibrated model. For the model in
use, also report how well scores match observed rates (ECE, Brier score, by source)
and what each score threshold would have approved and missed.

Options:
${HISTORY_OPTIONS}
  --brief               [Report-only; free] Add the focus hit rate (the share of SZZ-labelled
                        buggy commits whose review brief would have ranked at least one
                        later-fixed line into "Review first").
  --json               Print the raw report as JSON`,

  async run(args, io) {
    const { opts, json, brief } = await historyRun(args, io, "backtest");
    const { model, kind, problem } = await loadModel(opts.repoDir, opts.config);
    if (problem) io.err(`opendrs: warning: ${problem}`);
    const report = await backtest({ ...opts, model: kind === "calibrated" ? model : undefined, brief });
    io.progress("");
    if (json) {
      io.out(JSON.stringify(report, null, 2));
      return 0;
    }
    io.out(header());
    io.out(row("default priors", report.default.capturedAt, report.default));
    if (report.calibrated) io.out(row("calibrated (held-out)", report.calibrated.capturedAt, report.calibrated));
    if (report.defaultOnHeldOut) io.out(row("default priors (held-out)", report.defaultOnHeldOut.capturedAt, report.defaultOnHeldOut));
    if (report.recorded) io.out(row("calibrated (recorded)", report.recorded.capturedAt, report.recorded));
    io.out(row("Meta LR baseline *", META_LR));
    const isCalibrated = kind === "calibrated";
    const name = !isCalibrated ? "default priors" : report.calibrated ? "calibrated (held-out)" : "calibrated (recorded)";
    const metricsInUse = isCalibrated ? (report.calibrated ?? report.recorded) : report.default;
    if (metricsInUse?.calibration) {
      for (const line of [...renderCalibration(name, metricsInUse), ...renderThresholdSweep(name, metricsInUse)]) io.out(line);
    } else if (isCalibrated) {
      io.out("");
      io.out("No calibration or threshold figures for the calibrated model: it has no held-out evaluation that records them. Re-run `opendrs calibrate`.");
    }
    if (report.focusHitRate) {
      const f = report.focusHitRate;
      io.out("");
      io.out(`Focus hit rate (report-only, not a gate): ${pct(f.hitRate)} of ${f.commits} SZZ-labelled commits had a later-fixed line inside "Review first" (${pct(f.changedLineShare)} of changed lines were in focus, on average).`);
      if (f.skipped > 0) io.out(`Note: ${f.skipped} SZZ-labelled commit(s) could not be measured (diff or scoring failed) and are not counted above.`);
    }
    io.out("");
    if (kind !== "calibrated") io.out(`No calibrated model at ${opts.config.model}. Run \`opendrs calibrate\` to fit one.`);
    io.out("captured@X%: share of incident-linked commits that fall in the riskiest X % of commits.");
    if (report.calibrated) io.out("held-out: commits newer than the calibrated model's training window; compare the two held-out rows.");
    if (report.recorded) io.out("recorded: calibrate's held-out evaluation of its fit on the oldest 80 % (no newer commits to test on yet).");
    for (const note of report.notes) io.out(`Note: ${note}`);
    io.out(
      "* Meta's in-house results for its LR baseline on Meta's own diffs and SEVs (arXiv 2410.06351). " +
        "Shown for orientation only: different code, labels and population, so not comparable data.",
    );
    return 0;
  },
};

function header(): string {
  return (
    "model".padEnd(28) +
    ["captured@5%", "captured@10%", "captured@50%"].map((s) => s.padStart(14)).join("") +
    ["AUC".padStart(6), "commits".padStart(9), "positives".padStart(10), "base rate".padStart(10)].join("")
  );
}
