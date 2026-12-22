import type {
  Candle,
  ClosedMarketSelector,
  InstrumentDescriptor,
} from "@tradejs/types";

export const M15 = 900_000;
export const HOUR = 4 * M15;
const SEED = "20261222-01-FlowRotation";
const WINDOW = 117; // 96 bars before the earliest of 21 consecutive observations
const REPLAY_HOURS = 24;
const HOLD_HOURS = 4;
type Row = Parameters<ClosedMarketSelector["select"]>[0]["rows"][number];

function includes(instrument: InstrumentDescriptor) {
  const type = instrument.venueMetadata?.symbolType;
  return (
    instrument.provider === "bybit" &&
    instrument.universe === "crypto" &&
    instrument.assetClass === "crypto" &&
    instrument.status === "trading" &&
    instrument.kind === "perpetual" &&
    instrument.settleAsset === "USDT" &&
    instrument.quoteAsset === "USDT" &&
    instrument.symbol.endsWith("USDT") &&
    instrument.venueMetadata?.contractType === "LinearPerpetual" &&
    (type === "" || type === "innovation")
  );
}

function observation(row: Row, at: number) {
  const bars = row.candles;
  let end = bars.length - 1;
  while (end >= 0 && bars[end].timestamp >= at) end--;
  if (end < WINDOW - 1) return null;
  let sum = 0,
    squares = 0,
    typical = 0,
    amount = 0,
    old = 0;
  for (let ago = WINDOW - 1; ago >= 0; ago--) {
    const b = bars[end - ago];
    if (b.timestamp !== at - (ago + 1) * M15 || !valid(b)) return null;
    if (ago < 4) amount += b.turnover / 4;
    else if (ago < 8) old += b.turnover / 4;
    if (ago > 0 && ago <= 96) {
      const ret = (b.close / b.open - 1) * 10000;
      sum += ret;
      squares += ret * ret;
      typical += b.turnover;
    }
  }
  const volatilityBps = Math.sqrt(Math.max(0, squares / 96 - (sum / 96) ** 2));
  const last = bars[end];
  const return1hBps = (last.close / bars[end - 4].close - 1) * 10000;
  const return4hBps = (last.close / bars[end - 16].close - 1) * 10000;
  const rising =
    return1hBps > 40 &&
    return1hBps < 180 &&
    return4hBps > 0 &&
    last.close > last.open &&
    typical > 0 &&
    last.turnover > typical / 96;
  const bucket =
    (amount < 100000 ? 0 : amount < 1000000 ? 1 : 2) * 4 +
    (volatilityBps < 20
      ? 0
      : volatilityBps < 50
        ? 1
        : volatilityBps < 100
          ? 2
          : 3);
  return {
    symbol: row.instrument.symbol,
    amount,
    old,
    rising,
    bucket,
    features: {
      volatilityBps,
      return1hBps,
      return4hBps,
      turnoverJump: old > 0 ? amount / old : 0,
      close: last.close,
    },
  };
}

function valid(b: Candle) {
  return (
    Number.isFinite(b.open) &&
    b.open > 0 &&
    Number.isFinite(b.close) &&
    b.close > 0 &&
    Number.isFinite(b.turnover) &&
    b.turnover >= 0
  );
}

function events(rows: readonly Row[], at: number) {
  const group = rows
    .map((row) => observation(row, at))
    .filter((x) => x !== null);
  const n = group.length;
  if (n < 100 || !group.some((q) => q.symbol === "BTCUSDT")) return null;
  const bottom = group.map((q) => q.old).sort((a, b) => a - b)[
    Math.floor(n * 0.6)
  ];
  const top = group.map((q) => q.amount).sort((a, b) => a - b)[
    Math.floor(n * 0.9)
  ];
  const candidates = [];
  const controls = new Set<number>();
  for (const item of group) {
    if (item.rising && item.old > 0 && item.old <= bottom && item.amount >= top)
      candidates.push(item);
    else controls.add(item.bucket);
  }
  return { at, candidates, controls };
}

async function rank(at: number, symbol: string) {
  const key = JSON.stringify([SEED, "shadow", at, symbol + ":LONG"]);
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}

export const market: ClosedMarketSelector = {
  everyBars: 4,
  lookbackBars: WINDOW + 4 * REPLAY_HOURS,
  includes,
  async select({ closedAt, intervalMs, rows }) {
    if (intervalMs !== M15 || closedAt % HOUR) return null;
    const eligible = rows.filter((row) => includes(row.instrument));
    const snapshots = [];
    // Three consecutive event-free hours reset both the per-symbol episode
    // filter and the market-wide hold. Refuse an ambiguous truncated replay.
    let empty = 0;
    for (let i = 0; i <= REPLAY_HOURS; i++) {
      const snapshot = events(eligible, closedAt - i * HOUR);
      if (!snapshot || (!i && !snapshot.candidates.length)) return null;
      snapshots.push(snapshot);
      empty = snapshot.candidates.length ? 0 : empty + 1;
      if (empty >= HOLD_HOURS - 1) break;
    }
    if (empty < HOLD_HOURS - 1) return null;
    const lastEpisode = new Map<string, number>();
    let available = 0;
    for (const { at, candidates, controls } of snapshots.reverse()) {
      let best;
      for (const { symbol, bucket, features } of candidates) {
        if (at - (lastEpisode.get(symbol) ?? -Infinity) < HOLD_HOURS * HOUR)
          continue;
        lastEpisode.set(symbol, at);
        if (at < available || !controls.has(bucket)) continue;
        const key = await rank(at, symbol);
        if (!best || key < best.key) best = { key, symbol, features };
      }
      if (!best) continue;
      if (at === closedAt)
        return { symbol: best.symbol, features: best.features };
      available = at + HOLD_HOURS * HOUR;
    }
    return null;
  },
};
