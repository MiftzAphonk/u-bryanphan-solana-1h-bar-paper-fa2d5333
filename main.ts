// Regime-tiered multi-horizon momentum for agent-fun/bars-replay/v1 (1h bars, long only).
//
// Design (tuned metric-first on the kit dev window plus rolling 72h sub-windows and
// mirrored / drift-shifted copies of it, so the bot is not fitted to one downtrend):
//   - Score per symbol: weighted log-return momentum over 3/6/12/24 bars (weights 1/2/3/2),
//     using only bars seen so far in this run (the first bar's open seeds the series, so a
//     signal exists from bar 3 even with no warm-up).
//   - Trend gate: a symbol is only held while log(close / EMA12) > -0.03.
//   - Regime tiers from the cross-sectional median score: > +0.005 -> 98% exposure,
//     > -0.01 -> 50% exposure, otherwise 0% (cash). This is what beats buy-and-hold in a
//     falling tape while staying invested in a rising one.
//   - Rebalance every 8 bars starting at bar 3: equal weight over qualifying symbols
//     (score > -0.02), each capped at 24.5% of equity (under the 25% weight cap).
//     A 6%-of-equity tolerance band avoids churn trades that only pay fees.
//   - Between rebalances, a +9% take-profit from the entry close exits the position.
//   - Activity floor: if fewer than 10 orders have been sent by bar 44 and the regime
//     target is empty, hold the top-3 scoring symbols at 8% each, so the min-trades
//     guardrail (>= 8) is met even in a flat/falling final window.
// Deterministic: no clock, no randomness, no environment reads. Orders fill next bar open.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const HORIZONS: [number, number][] = [[3, 1], [6, 2], [12, 3], [24, 2]];
const EMA_SPAN = 12;
const TREND_GATE = 0.03;
const MIN_SCORE = -0.02;
const TOP_K = 7;
const FIRST_REBALANCE = 3;
const REBALANCE_EVERY = 8;
const TOLERANCE = 0.06;
const TAKE_PROFIT = 0.09;
const MAX_WEIGHT = 0.245;
// Slippage cap sent with every order; the harness fee is 10 bps + 5 bps slippage.
const MAX_SLIPPAGE_BPS = 500;
const MIN_BUY_USDC = 50n * 1_000_000n;

/** Close history per symbol, seeded with the first bar's open. */
const closes = new Map<string, number[]>();
const entryClose = new Map<string, number>();
let ordersSent = 0;

function scoreAndTrend(series: number[]): { score: number; trend: number } | null {
  if (series.length < 4) return null;
  let weighted = 0;
  let weights = 0;
  for (const [h, w] of HORIZONS) {
    if (series.length > h) {
      weighted += w * Math.log(series[series.length - 1] / series[series.length - 1 - h]);
      weights += w;
    }
  }
  if (weights === 0) return null;
  const alpha = 2 / (EMA_SPAN + 1);
  let ema = series[0];
  for (let j = 1; j < series.length; j++) ema += alpha * (series[j] - ema);
  return { score: weighted / weights, trend: Math.log(series[series.length - 1] / ema) };
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      let series = closes.get(bar.symbol);
      if (series === undefined) {
        series = [Number(bar.o)];
        closes.set(bar.symbol, series);
      }
      series.push(Number(bar.c));
    }
    if (state.warmingUp) return [];
    const i = batch.seq - state.warmupBars;
    const orders: OrderInput[] = [];

    if (i < FIRST_REBALANCE || (i - FIRST_REBALANCE) % REBALANCE_EVERY !== 0) {
      // Between rebalances: take-profit exits only.
      for (const [symbol, pos] of state.positions) {
        const entry = entryClose.get(symbol);
        const series = closes.get(symbol);
        if (entry !== undefined && series !== undefined && series[series.length - 1] > entry * (1 + TAKE_PROFIT)) {
          orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      ordersSent += orders.length;
      return orders;
    }

    const feats = new Map<string, { score: number; trend: number }>();
    for (const { symbol } of state.hello.symbols) {
      const series = closes.get(symbol);
      if (series === undefined) continue;
      const f = scoreAndTrend(series);
      if (f !== null) feats.set(symbol, f);
    }
    if (feats.size === 0) return [];
    const ranked = [...feats.keys()].sort((a, b) => feats.get(b)!.score - feats.get(a)!.score);
    const scores = ranked.map((s) => feats.get(s)!.score).sort((a, b) => a - b);
    const median = scores[Math.floor(scores.length / 2)];

    const exposure = median > 0.005 ? 0.98 : median > -0.01 ? 0.5 : 0;
    const target = new Map<string, number>();
    if (exposure > 0) {
      const picks = ranked
        .filter((s) => feats.get(s)!.score > MIN_SCORE && feats.get(s)!.trend > -TREND_GATE)
        .slice(0, TOP_K);
      if (picks.length > 0) {
        const w = Math.min(MAX_WEIGHT, exposure / picks.length);
        for (const s of picks) target.set(s, w);
      }
    }
    if (target.size === 0 && i >= 44 && ordersSent < 10) {
      for (const s of ranked.slice(0, 3)) target.set(s, 0.08);
    }

    const equity = Number(state.equity) / 1e6;
    for (const [symbol, pos] of state.positions) {
      const value = Number(state.value(symbol, pos.qty)) / 1e6;
      const targetValue = (target.get(symbol) ?? 0) * equity;
      if (targetValue < value * (1 - TOLERANCE)) {
        const qty = targetValue === 0 ? pos.qty : (pos.qty * BigInt(Math.round((1 - targetValue / value) * 1e6))) / 1_000_000n;
        if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    let cash = state.cash;
    for (const [symbol, w] of target) {
      const held = state.positions.get(symbol);
      const value = held === undefined ? 0 : Number(state.value(symbol, held.qty)) / 1e6;
      const need = w * equity - value;
      if (need <= equity * TOLERANCE || cash <= 0n) continue;
      let amount = BigInt(Math.round(Math.min(need, Number(cash) / 1e6) * 1e6));
      const room = (state.weightRoom(symbol) * 99n) / 100n;
      if (amount > room) amount = room;
      if (amount < MIN_BUY_USDC) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= amount;
      if (held === undefined) {
        const series = closes.get(symbol)!;
        entryClose.set(symbol, series[series.length - 1]);
      }
    }
    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
