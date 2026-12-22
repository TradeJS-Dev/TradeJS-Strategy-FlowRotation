import { buildStructureRiskPlan } from "@tradejs/strategy-kit/risk";
import type { CreateStrategyCore, StrategyConfig } from "@tradejs/types";
import { HOUR, M15 } from "./engine.js";

export interface FlowConfig extends StrategyConfig {
  MAX_LOSS_VALUE: number;
  RISK_FEE_RATE: number;
}

export const createCore: CreateStrategyCore<FlowConfig> =
  ({ config, strategyApi: api, closedMarket }) =>
  async (candle) => {
    const now = candle.timestamp + M15;
    if (!closedMarket || closedMarket.closedAt !== now)
      return api.skip("FLOW_NO_CURRENT_SELECTION");
    if (closedMarket.kind === "active") {
      if (closedMarket.direction !== "LONG")
        return api.skip("FLOW_UNEXPECTED_DIRECTION");
      // TradeJS records the opening timestamp of the signal candle.
      const entered =
        (closedMarket.signalTimestamp ?? closedMarket.entryTimestamp) + M15;
      if (now < entered + 4 * HOUR) return api.skip("FLOW_HOLD");
      const position = await api.getCurrentPosition();
      if (
        position?.direction !== "LONG" ||
        position.symbol !== closedMarket.symbol
      )
        return api.skip("FLOW_NO_LONG");
      return api.exit({ direction: "LONG", code: "FLOW_FOUR_HOURS" });
    }

    const flow = closedMarket.features;
    const { currentPrice, timestamp } = await api.getDecisionPriceContext();
    if (
      now % HOUR ||
      timestamp !== candle.timestamp ||
      !Number.isFinite(currentPrice) ||
      currentPrice <= 0 ||
      currentPrice !== flow.close ||
      !Number.isFinite(flow.volatilityBps) ||
      flow.volatilityBps < 0
    )
      return api.skip("FLOW_INVALID_SNAPSHOT");
    if (await api.getCurrentPosition()) return api.skip("FLOW_POSITION_EXISTS");
    const stopLossPrice = currentPrice * 0.98;
    const { qty } = buildStructureRiskPlan({
      currentPrice,
      direction: "LONG",
      stopLossPrice,
      targetR: 1,
      maxLossValue: config.MAX_LOSS_VALUE,
      feeRate: config.RISK_FEE_RATE,
      slippageBps: 0,
    });
    if (!Number.isFinite(qty) || qty <= 0)
      return api.skip("FLOW_INVALID_QUANTITY");
    return api.entry({
      direction: "LONG",
      code: "FLOW_ROTATION_LONG",
      additionalIndicators: { flow },
      runtime: {
        ai: { enabled: true, mode: "gate", minQuality: 4 },
        ml: { enabled: false },
      },
      orderPlan: {
        qty,
        stopLossPrice,
        stopLossDistance: currentPrice - stopLossPrice,
        takeProfits: [],
      },
    });
  };
