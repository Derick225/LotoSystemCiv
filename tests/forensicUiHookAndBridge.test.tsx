import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ForensicAutopsyTable } from "../src/components/forensic/ForensicAutopsyTable";
import { resolveReportTime, isolateSortAndHealReports } from "../src/hooks/useForensicData";
import { runFinancialSimulationHpc } from "../src/services/wasm/simulationAutopsyBridge";
import type { ForensicReport } from "../src/types";

const makeReport = (overrides: Partial<ForensicReport> = {}): ForensicReport => ({
  id: "rep-1",
  predictionId: "pred-1",
  drawName: "MONDAY SPECIAL",
  date: "15/03/2026",
  timestamp: new Date("2026-03-15T18:00:00Z").toISOString(),
  combo: [4, 17, 29, 44, 71],
  matches: [
    { predicted: 4, actual: 4, errorType: "Hit", delta: "0" },
    { predicted: 17, actual: 18, errorType: "Voisin", delta: "+1" },
    { predicted: 29, actual: 50, errorType: "None", delta: "+21" },
    { predicted: 44, actual: 60, errorType: "None", delta: "+16" },
    { predicted: 71, actual: 88, errorType: "None", delta: "+17" },
  ],
  missedOpportunities: [],
  scoreDivergence: [],
  divergenceMetric: 60,
  rmse: 12.4,
  verdict: "normalnoise",
  ...overrides,
});

describe("useForensicData helpers — isolation, deduplication & safe chronological sorting", () => {
  it("resolveReportTime falls back from invalid/missing timestamp to DD/MM/YYYY date and returns 0 when unparseable", () => {
    const withIso = makeReport({ timestamp: "2026-04-10T12:00:00.000Z", date: "01/01/2020" });
    expect(resolveReportTime(withIso)).toBe(Date.parse("2026-04-10T12:00:00.000Z"));

    const withDateOnly = makeReport({ timestamp: undefined, date: "12/05/2026" });
    expect(resolveReportTime(withDateOnly)).toBeGreaterThan(Date.parse("2026-05-11T00:00:00.000Z"));

    const invalid = makeReport({ timestamp: "not-a-date", date: "" });
    expect(resolveReportTime(invalid)).toBe(0);
    expect(resolveReportTime(null)).toBe(0);
  });

  it("isolateSortAndHealReports filters strictly by normalized drawName, deduplicates IDs, and sorts descending", () => {
    const oldTarget = makeReport({
      id: "rep-old",
      drawName: "MONDAY SPECIAL",
      timestamp: undefined,
      date: "01/02/2026",
      postMortemStabilityScore: 70,
    });
    const newTargetAlias = makeReport({
      id: "rep-new",
      drawName: "Loto monday spécial",
      timestamp: "2026-05-20T18:00:00.000Z",
      date: "20/05/2026",
      postMortemStabilityScore: 84,
    });
    const duplicateNew = makeReport({
      id: "rep-new",
      drawName: "MONDAY SPECIAL",
      timestamp: "2026-05-20T18:00:00.000Z",
      date: "20/05/2026",
      postMortemStabilityScore: 91,
    });
    const otherDraw = makeReport({
      id: "rep-other",
      drawName: "FORTUNE THURSDAY",
      timestamp: "2026-06-01T18:00:00.000Z",
      date: "01/06/2026",
    });

    const result = isolateSortAndHealReports(
      [oldTarget, otherDraw, newTargetAlias, duplicateNew],
      "MONDAY SPECIAL"
    );

    expect(result.map((r) => r.id)).toEqual(["rep-new", "rep-old"]);
    expect(result[1].timestamp).toBeTruthy();
  });
});

describe("ForensicAutopsyTable — stability polarity, formatting & date sorting", () => {
  const noop = () => {};

  it("renders single percent sign when postMortemStabilityScore is present and never falls back to forensicScore", () => {
    const withStability = makeReport({
      id: "rep-stable",
      postMortemStabilityScore: 82,
      forensicScore: 99,
    });
    const withoutStability = makeReport({
      id: "rep-missing",
      postMortemStabilityScore: undefined,
      forensicScore: 95,
    });

    const html = renderToStaticMarkup(
      <ForensicAutopsyTable
        reports={[withStability, withoutStability]}
        driftCount={0}
        isDeletingBatch={false}
        selectedReportIds={new Set()}
        onToggleSelectReport={noop}
        onSelectAllFiltered={noop}
        onDeselectAll={noop}
        onDeleteSelected={noop}
        onDeleteDriftReports={noop}
        onDeleteReport={noop}
        onOpenReport={noop}
        onFlashAutopsy={noop}
      />
    );

    expect(html).toContain(">82%<");
    expect(html).not.toContain("82%%");
    expect(html).toContain(">n/d<");
    expect(html).not.toContain("n/d%");
    expect(html).not.toContain(">95%<");
    expect(html).not.toContain(">99%<");
  });

  it("sorts date_desc using date fallback when timestamp is absent", () => {
    const older = makeReport({
      id: "rep-older",
      timestamp: undefined,
      date: "05/01/2026",
      rmse: 11.1,
    });
    const newer = makeReport({
      id: "rep-newer",
      timestamp: undefined,
      date: "18/06/2026",
      rmse: 88.8,
    });

    const html = renderToStaticMarkup(
      <ForensicAutopsyTable
        reports={[older, newer]}
        driftCount={0}
        isDeletingBatch={false}
        selectedReportIds={new Set()}
        onToggleSelectReport={noop}
        onSelectAllFiltered={noop}
        onDeselectAll={noop}
        onDeleteSelected={noop}
        onDeleteDriftReports={noop}
        onDeleteReport={noop}
        onOpenReport={noop}
        onFlashAutopsy={noop}
      />
    );

    expect(html.indexOf("88.8")).toBeGreaterThan(-1);
    expect(html.indexOf("11.1")).toBeGreaterThan(-1);
    expect(html.indexOf("88.8")).toBeLessThan(html.indexOf("11.1"));
  });
});

describe("simulationAutopsyBridge.runFinancialSimulationHpc — explicit 0 multipliers & unannualized ratios", () => {
  it("keeps explicit 0 multiplier instead of substituting 2.0 on winning draws", () => {
    const res = runFinancialSimulationHpc({
      initialBankroll: 1000,
      unitBet: 100,
      hitsHistory: [2, 3],
      multipliers: new Float64Array([0, 0]),
      confidences: new Float64Array([50, 50]),
      strategyCode: 0,
    });

    expect(res.netProfit).toBe(-200);
    expect(res.balances).toEqual([900, 800]);
  });

  it("handles explicit 0 multiplier safely in Kelly strategy (strategyCode: 2) without NaN", () => {
    const res = runFinancialSimulationHpc({
      initialBankroll: 1000,
      unitBet: 100,
      hitsHistory: [2, 0, 2],
      multipliers: new Float64Array([0, 0, 0]),
      confidences: new Float64Array([80, 40, 70]),
      strategyCode: 2,
    });

    expect(Number.isFinite(res.netProfit)).toBe(true);
    expect(Number.isFinite(res.sharpeRatio)).toBe(true);
    expect(Number.isFinite(res.sortinoRatio)).toBe(true);
    expect(res.netProfit).toBeLessThan(0);
  });

  it("computes unannualized Sharpe and Sortino ratios (no sqrt(252) factor)", () => {
    const res = runFinancialSimulationHpc({
      initialBankroll: 1000,
      unitBet: 100,
      hitsHistory: [2, 0, 2, 0],
      multipliers: new Float64Array([3.0, 0, 3.0, 0]),
      confidences: new Float64Array([60, 40, 60, 40]),
      strategyCode: 0,
    });

    // Returns: +200/1000=0.2, -100/1200=-0.0833333, +200/1100=0.1818182, -100/1300=-0.0769231
    const returns = [0.2, -100 / 1200, 200 / 1100, -100 / 1300];
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (returns.length - 1);
    const expectedSharpe = parseFloat((mean / Math.sqrt(variance)).toFixed(3));
    const downside = returns.filter((r) => r < 0);
    const downsideVar = downside.reduce((acc, r) => acc + r ** 2, 0) / downside.length;
    const expectedSortino = parseFloat((mean / Math.sqrt(downsideVar)).toFixed(3));

    expect(res.sharpeRatio).toBeCloseTo(expectedSharpe, 3);
    expect(res.sortinoRatio).toBeCloseTo(expectedSortino, 3);
    expect(Math.abs(res.sharpeRatio)).toBeLessThan(1.0);
  });
});
