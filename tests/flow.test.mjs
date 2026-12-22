import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { strategyEntries } from "../dist/index.js";

const [entry] = strategyEntries;
const { closedMarket: market, aiAdapter } = entry.manifest;
const M = 900000,
  H = 4 * M,
  T = 1800000000000;
const candle = (timestamp) => ({
  timestamp,
  open: 100,
  close: 100,
  high: 101,
  low: 99,
  volume: 9,
  turnover: 10000,
});
function fixtures() {
  return Array.from({ length: 102 }, (_, i) => ({
    instrument: {
      symbol: i === 0 ? "BTCUSDT" : "S" + i + "USDT",
      provider: "bybit",
      universe: "crypto",
      assetClass: "crypto",
      kind: "perpetual",
      status: "trading",
      settleAsset: "USDT",
      quoteAsset: "USDT",
      venueMetadata: {
        contractType: "LinearPerpetual",
        symbolType: i === 1 ? "innovation" : "",
      },
    },
    candles: Array.from({ length: market.lookbackBars }, (_, i) =>
      candle(T - (market.lookbackBars - i) * M),
    ),
  }));
}
function trigger(row, age = 0) {
  Object.assign(row.candles.at(-1 - age * 4), { close: 101, turnover: 150000 });
}
const select = (rows, closedAt = T) =>
  market.select({ rows, closedAt, intervalMs: M });
function gate(volatilityBps, direction = "LONG") {
  const signal = {
    direction,
    additionalIndicators: { flow: { volatilityBps } },
    prices: {},
  };
  const payload = aiAdapter.buildPayload({
    signal,
    basePayload: { additionalIndicators: { baseContext: {} } },
  });
  return aiAdapter.postProcessLocalAnalysis({
    analysis: { quality: 5 },
    signal,
    payload,
  });
}
test("gate checks the unrounded 40 bps boundary on longs only", () => {
  for (const v of [0, 39.9999, 40]) {
    assert.equal(gate(v).approved, true);
    assert.equal(gate(v).quality, 4);
  }
  for (const v of [40.00001, 60, undefined, NaN, null, "2", Infinity, -1]) {
    assert.equal(gate(v).approved, false);
    assert.equal(gate(v).quality, 2);
  }
  assert.equal(gate(10, "SHORT").approved, false);
});
test("no core drift through configuration", () => {
  for (const bad of [
    { MAX_LOSS_VALUE: 0 },
    { MAX_LOSS_VALUE: NaN },
    { AI_ENABLED: false },
    { AI_MODE: "llm" },
    { MIN_AI_QUALITY: 2 },
    { INTERVAL: "60" },
    { RISK_FEE_RATE: 0 },
    { UNIVERSE: "tradfi" },
  ])
    assert.throws(() => entry.parseConfig(bad));
  assert.equal(entry.parseConfig({ MAX_LOSS_VALUE: 10 }).MAX_LOSS_VALUE, 10);
});
test("frozen cross-section and prior 96 observations exclude the signal bar and future data", async () => {
  const rows = fixtures();
  trigger(rows[1]);
  for (let i = 1; i <= 96; i++)
    rows[1].candles.at(-i - 1).open = 100 / (1 + (i % 2 ? 0.003 : -0.003));
  Object.assign(rows[2].candles.at(-4), { close: 100.3 });
  for (let i = 1; i <= 96; i++)
    rows[2].candles.at(-i - 1).open =
      rows[2].candles.at(-i - 1).close / (1 + (i % 2 ? 0.003 : -0.003));
  const result = await select(rows);
  assert.equal(result.symbol, "S1USDT");
  assert.ok(Math.abs(result.features.volatilityBps - 30) < 1e-8);
  assert.equal(result.features.turnoverJump, 4.5);
  rows[1].candles.push({ ...candle(T), close: 500 });
  assert.deepEqual(await select(rows.reverse()), result);
  assert.equal(await select(rows, T - M), null);
  assert.equal(
    await select(rows.filter((r) => r.instrument.symbol !== "S2USDT")),
    null,
  );
});
test("rejects gaps, insufficient coverage, wrong venue or settlement and missing matches", async () => {
  const rows = fixtures();
  trigger(rows[1]);
  assert.equal(await select(rows.slice(0, 99)), null);
  assert.ok(await select(rows.slice(0, 100)));
  for (const patch of [
    { status: "inactive" },
    { settleAsset: "USDC" },
    { provider: "other" },
    { venueMetadata: { symbolType: "stock" } },
  ])
    assert.equal(market.includes({ ...rows[1].instrument, ...patch }), false);
  rows[1].candles.splice(-52, 1);
  assert.equal(await select(rows), null);
});
test("rank is independent of ticker order and an excluded winner still consumes four hours", async () => {
  const rows = fixtures();
  trigger(rows[1]);
  trigger(rows[2]);
  const rank = (s) =>
    createHash("sha256")
      .update(
        JSON.stringify(["20261222-01-FlowRotation", "shadow", T, s + ":LONG"]),
      )
      .digest("hex");
  const winner = rank("S1USDT") < rank("S2USDT") ? "S1USDT" : "S2USDT";
  assert.equal((await select(rows)).symbol, winner);
  assert.equal((await select([...rows].reverse())).symbol, winner);
  for (let i = 1; i <= 3; i++) {
    const prior = fixtures();
    trigger(prior[1], i);
    trigger(prior[2]);
    for (const row of [prior[1], prior[3]])
      for (let j = 1; j <= 96; j++)
        row.candles.at(-1 - 4 * i - j).open =
          100 / (1 + (j % 2 ? 0.006 : -0.006));
    const original = await select(prior, T - i * H);
    assert.equal(gate(original.features.volatilityBps).approved, false);
    assert.equal(await select(prior), null);
  }
  const ready = fixtures();
  trigger(ready[1], 4);
  trigger(ready[2]);
  assert.equal((await select(ready)).symbol, "S2USDT");
});
function decide(market, now = T, position = null) {
  const bar = candle(now - M);
  return entry.createCore({
    closedMarket: market,
    config: entry.defaults,
    strategyApi: {
      getDecisionPriceContext: async () => ({
        currentPrice: 100,
        timestamp: bar.timestamp,
      }),
      getCurrentPosition: async () => position,
      skip: (code) => ({ kind: "skip", code }),
      entry: (plan) => ({ kind: "entry", ...plan }),
      exit: (plan) => ({ kind: "exit", ...plan }),
    },
  })(bar);
}
test("entry requests one USDT of stop risk including fees without a profit target", async () => {
  const selected = {
    kind: "selected",
    closedAt: T,
    symbol: "ETHUSDT",
    features: { volatilityBps: 30, close: 100 },
  };
  const decision = await decide(selected);
  assert.equal(decision.kind, "entry");
  assert.equal(decision.direction, "LONG");
  assert.equal(decision.runtime.ai.mode, "gate");
  assert.equal(decision.runtime.ai.minQuality, 4);
  assert.equal(decision.orderPlan.stopLossPrice, 98);
  assert.equal(decision.orderPlan.stopLossDistance, 2);
  assert.deepEqual(decision.orderPlan.takeProfits, []);
  assert.ok(Math.abs(decision.orderPlan.qty * (2 + 0.1 + 0.098) - 1) < 1e-10);
  assert.equal((await decide(undefined)).kind, "skip");
  assert.equal((await decide(selected, T + M)).kind, "skip");
  assert.equal(
    (await decide(selected, T, { direction: "SHORT" })).kind,
    "skip",
  );
});
test("a fresh core recovers the time exit only for its own long", async () => {
  const position = { symbol: "ETHUSDT", direction: "LONG" };
  const decideAt = (closedAt, p = position) =>
    decide(
      {
        ...position,
        kind: "active",
        closedAt,
        signalTimestamp: T - M,
        entryTimestamp: T,
      },
      closedAt,
      p,
    );
  assert.equal((await decideAt(T + 4 * H - M)).kind, "skip");
  assert.equal((await decideAt(T + 4 * H)).kind, "exit");
  assert.equal((await decideAt(T + 5 * H)).kind, "exit");
  for (const p of [
    null,
    { ...position, symbol: "AUSDT" },
    { ...position, direction: "SHORT" },
  ])
    assert.equal((await decideAt(T + 4 * H, p)).kind, "skip");
});
