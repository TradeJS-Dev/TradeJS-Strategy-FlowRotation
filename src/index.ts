import { defineStrategyPlugin } from "@tradejs/core/config";
import {
  createCostIsolatedStrategyConfigParser,
  StrategyConfigValidationError,
  type ValidatedStrategyRegistryEntry,
} from "@tradejs/strategy-kit/config";
import {
  getAiPayloadValue,
  withStrategyLocalAiGate,
} from "@tradejs/strategy-kit/ai-gate";
import { createCore, type FlowConfig } from "./core.js";
import { market } from "./engine.js";

export const STRATEGY_NAME = "FlowRotation";
const defaults: FlowConfig = {
  INTERVAL: "15",
  UNIVERSE: "crypto",
  CLOSE_OPPOSITE_POSITIONS: false,
  MAX_LOSS_VALUE: 1,
  RISK_FEE_RATE: 0.001,
  RISK_SLIPPAGE_BPS: 0,
  RISK_MARKET_IMPACT_BPS: 0,
  AI_ENABLED: true,
  AI_MODE: "gate",
  MIN_AI_QUALITY: 4,
  ML_ENABLED: false,
  BACKTEST_PRICE_MODE: "open",
  BACKTEST_ENTRY_DELAY_BARS: 1,
};
const parse = createCostIsolatedStrategyConfigParser({
  strategyName: STRATEGY_NAME,
  defaults,
});
const aiAdapter = withStrategyLocalAiGate(
  {
    buildPayload: ({ signal, basePayload }) => ({
      ...basePayload,
      additionalIndicators: {
        ...(typeof basePayload.additionalIndicators === "object"
          ? basePayload.additionalIndicators
          : {}),
        flow: signal.additionalIndicators?.flow,
      },
    }),
    postProcessLocalAnalysis: ({ analysis }) => ({ ...analysis, quality: 2 }),
  },
  {
    id: "flow_rotation_long_prior96_v40",
    approves: ({ signal, payload }) => {
      const v = getAiPayloadValue(
        payload,
        "additionalIndicators.flow.volatilityBps",
      );
      return (
        signal.direction === "LONG" &&
        typeof v === "number" &&
        Number.isFinite(v) &&
        v >= 0 &&
        v <= 40
      );
    },
  },
);
const entry: ValidatedStrategyRegistryEntry<FlowConfig> = {
  manifest: { name: STRATEGY_NAME, closedMarket: market, aiAdapter },
  defaults,
  createCore,
  parseConfig(input) {
    const c = parse(input);
    const fixed = Object.keys(defaults).filter(
      (key) => key !== "MAX_LOSS_VALUE" && c[key] !== defaults[key],
    );
    if (
      fixed.length ||
      !Number.isFinite(c.MAX_LOSS_VALUE) ||
      c.MAX_LOSS_VALUE <= 0
    )
      throw new StrategyConfigValidationError(STRATEGY_NAME, [
        ...fixed.map((key) => key + " must match the frozen strategy"),
        ...(c.MAX_LOSS_VALUE > 0 ? [] : ["MAX_LOSS_VALUE must be positive"]),
      ]);
    return c;
  },
};
export const strategyEntries = [entry];
export default defineStrategyPlugin({ strategyEntries });
