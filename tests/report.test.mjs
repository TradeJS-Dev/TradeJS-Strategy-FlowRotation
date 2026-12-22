import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the historical launch report binds the green curve to the shipped chart", () => {
  const file = "launch-reports/flow-rotation-long-v40-20261222";
  const report = JSON.parse(readFileSync(file + ".json", "utf8"));
  assert.equal(report.schema, "tradejs-launch-report/v1");
  assert.equal(report.strategy, "FlowRotation");
  assert.equal(report.researchRiskUsdt, 10);
  assert.equal(report.metrics.trades, 37);
  assert.equal(
    report.chart.sha256,
    createHash("sha256")
      .update(readFileSync(file + ".png"))
      .digest("hex"),
  );
});
