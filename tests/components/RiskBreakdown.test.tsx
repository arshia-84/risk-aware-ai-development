// Phase P4 — Risk Breakdown chart data.
//
// The gauge/donut/bars used to render blank because the data handed to them did
// not match the props they expected. `RiskBreakdown` now derives everything
// from ONE task array (parsing `dimensions` whether it is an object or a JSON
// string) and renders an explicit empty state instead of an empty SVG.
import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { RiskBreakdown } from "@/components/charts/RiskBreakdown";
import { buildRiskChartData, parseRiskChartTask } from "@/components/charts/riskChartData";
import { parseRiskDimensions } from "@lib/risk/dimensions";

const DIMENSIONS = {
  dataSensitivity: 80,
  authAuthzImpact: 90,
  financialBillingExposure: 20,
  infraSchemaMutation: 40,
  externalApiBlastRadius: 60,
};

const TASKS = [
  { id: "t1", title: "Authentication", riskLevel: "HIGH", riskScore: 88, dimensions: DIMENSIONS },
  {
    id: "t2",
    title: "Billing",
    riskLevel: "MEDIUM",
    riskScore: 55,
    // Stored as a JSON string by an older importer: must still render bars.
    dimensions: JSON.stringify({
      dataSensitivity: 40,
      authAuthzImpact: 30,
      financialBillingExposure: 60,
      infraSchemaMutation: 20,
      externalApiBlastRadius: 10,
    }),
  },
  { id: "t3", title: "Copy tweak", riskLevel: "LOW", riskScore: 12, dimensions: null },
];

describe("parseRiskDimensions", () => {
  it("accepts an object, a JSON string and numeric strings", () => {
    expect(parseRiskDimensions(DIMENSIONS)).toEqual(DIMENSIONS);
    expect(parseRiskDimensions(JSON.stringify(DIMENSIONS))).toEqual(DIMENSIONS);
    expect(parseRiskDimensions({ ...DIMENSIONS, dataSensitivity: "77" })).toEqual({ ...DIMENSIONS, dataSensitivity: 77 });
    expect(parseRiskDimensions(null)).toBeNull();
    expect(parseRiskDimensions("not-json")).toBeNull();
    expect(parseRiskDimensions({ unrelated: 1 })).toBeNull();
  });
});

describe("buildRiskChartData", () => {
  it("derives tier counts, highest/average scores and dimension averages", () => {
    const data = buildRiskChartData(TASKS);

    expect(data.taskCount).toBe(3);
    expect(data.counts).toEqual({ LOW: 1, MEDIUM: 1, HIGH: 1 });
    expect(data.highestScore).toBe(88);
    expect(data.averageScore).toBe(52); // (88 + 55 + 12) / 3 = 51.67 → 52
    expect(data.dimensionsTaskCount).toBe(2);
    expect(data.dimensions).toEqual({
      dataSensitivity: 60,
      authAuthzImpact: 60,
      financialBillingExposure: 40,
      infraSchemaMutation: 30,
      externalApiBlastRadius: 35,
    });
  });

  it("normalizes casing, numeric strings and missing tiers", () => {
    const parsed = parseRiskChartTask({ riskLevel: " high ", riskScore: "90" });
    expect(parsed.riskLevel).toBe("HIGH");
    expect(parsed.riskScore).toBe(90);

    // No tier given: derived from the score.
    expect(parseRiskChartTask({ riskScore: 45 }).riskLevel).toBe("MEDIUM");
    expect(parseRiskChartTask({}).riskLevel).toBeNull();
  });
});

describe("RiskBreakdown component", () => {
  it("prints numeric values and renders the five dimension bars", () => {
    render(<RiskBreakdown tasks={TASKS} projectName="Payments App" />);

    // Gauge: highest score + tier.
    expect(screen.getByRole("img", { name: /Highest task risk: 88 out of 100 \(HIGH risk\)/ })).toBeInTheDocument();

    // Distribution legend with real counts.
    expect(
      screen.getByRole("img", { name: "Risk distribution for Payments App: LOW: 1, MEDIUM: 1, HIGH: 1" }),
    ).toBeInTheDocument();
    // One task per tier → three "1 task" legend rows.
    expect(screen.getAllByText("1 task")).toHaveLength(3);

    // Five dimension progressbars, averaged across the two tasks that have them.
    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(5);
    expect(bars[0]).toHaveAttribute("aria-label", "Data sensitivity: 60 out of 100");
    expect(bars[0]).toHaveAttribute("aria-valuenow", "60");

    expect(screen.getByTestId("risk-breakdown-summary")).toHaveTextContent("3 tasks");
    expect(screen.getByTestId("risk-breakdown-summary")).toHaveTextContent("88/100");
  });

  it("renders a visible empty state instead of a blank SVG when there are no tasks", () => {
    render(<RiskBreakdown tasks={[]} projectName="Empty Project" />);

    expect(screen.getByTestId("risk-breakdown")).toBeInTheDocument();
    expect(screen.getByTestId("risk-breakdown-empty")).toHaveTextContent("No tasks yet — run analysis");
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("explains when tasks exist but carry no dimension scores", () => {
    render(<RiskBreakdown tasks={[{ id: "t1", riskLevel: "LOW", riskScore: 10 }]} />);

    expect(screen.getByTestId("risk-breakdown-no-dimensions")).toBeInTheDocument();
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
    // The gauge/distribution still show the score and tier.
    expect(screen.getByRole("img", { name: /10 out of 100 \(LOW risk\)/ })).toBeInTheDocument();
  });
});
