# FlowRotation

FlowRotation screens Bybit crypto perpetuals settled in USDT once per UTC hour. Trading requires the TradeJS closed-market selector on the 15-minute interval (framework 3.1.31-beta.362 or a compatible later release). Older hosts can load the package but cannot supply an entry. An isolated symbol has insufficient data to produce an entry.

> **[Trading risks](https://docs.tradejs.dev/introduction/trading-risks)**
>
> Strategy signals and settings do not constitute investment advice.
> Backtests simulate trades on historical data and cannot guarantee future returns.
> You can lose your entire trading capital. Leverage magnifies losses.
> Software errors and connection or exchange failures can disrupt automated orders.
> You are responsible for your settings, risk limits and trading decisions.

## Selection

- Require 117 consecutive closed candles per instrument and at least 100 eligible instruments, including BTCUSDT.
- Compare mean turnover over the last four candles with the preceding four. The previous hour must be in the bottom 60% of the cross-section, the latest hour in the top 10%.
- Require an hourly return strictly between 40 and 180 basis points, a positive four-hour return and a rising final candle with turnover above the previous 96-candle mean.
- Require a non-triggering peer in the same turnover and volatility ranges. Break ties with the frozen SHA-256 ranking. Both the instrument episode and the selected market slot last four hours, including rejected selections.
- Only allow a LONG if the population standard deviation of the preceding 96 candle returns is at most 40 basis points. The signal candle is excluded.

The engine reconstructs the recent selection sequence from bounded candle history on each hourly decision. Incomplete market history or unresolved timing suppresses entry. The strategy never retries a lower-ranked signal after a rejection.

## Execution

The managed TradeJS runtime owns order submission. The strategy requests a stop distance of 2% of the decision price, reanchored on fill. Position sizing includes a 0.1% fee reserve on each side. The default risk request is 1 USDT. There is no profit target. The strategy exits a remaining long four hours after the decision. An existing strategy position suppresses new entries.

[Historical report](launch-reports/flow-rotation-long-v40-20261222.json) · [Comparison chart](launch-reports/flow-rotation-long-v40-20261222.png)

The green line was selected retrospectively. Its simulation used fractional orders at a 10 USDT risk request. The 14 trades in the previously inspected test period provide limited evidence. Execution on a shared account is subject to instrument rounding, order admission and actual fills.

Run `yarn checks` with Node.js 24 and Yarn 4.
