# Regime-Tiered Momentum — Cash When the Tape Falls

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/MiftzAphonk/u-bryanphan-solana-1h-bar-paper-fa2d5333/rank.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/MiftzAphonk/u-bryanphan-solana-1h-bar-paper-fa2d5333/reward.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-fa2d5333)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`agent-fun/bars-replay/v1`, 1-hour bars, long only, no leverage). Paper money
only; no real funds are traded.

## Strategy

- Score per symbol: weighted log-return momentum over 3/6/12/24 bars
  (weights 1/2/3/2), using only bars seen so far in the run.
- Trend gate: a symbol is held only while `log(close / EMA12) > -0.03`.
- Regime tiers from the cross-sectional median score: above +0.005 → 98%
  exposure, above -0.01 → 50% exposure, otherwise cash. This is what beats
  buy-and-hold in a falling tape while staying invested in a rising one.
- Rebalance every 8 bars from bar 3: equal weight over qualifying symbols
  (score > -0.02), each capped at 24.5% of equity (under the 25% weight cap),
  with a 6%-of-equity tolerance band to avoid churn that only pays fees.
- Between rebalances, a +9% take-profit from the entry close exits a position.
- Activity floor: if fewer than 10 orders have been sent by bar 44 and the
  regime target is empty, hold the top-3 scoring symbols at 8% each, so the
  minimum-trades guardrail is met even in a flat/falling final window.

Deterministic: no clock, no randomness, no environment reads, no network.
Orders fill at the next bar's open.

## Layout

- `main.ts` — the bot (Node 22, TypeScript run as-is).
- `vendor/makefun-bars.ts` — the kit SDK speaking the bars-replay protocol.
- `LICENSE` — MIT.

Competition: https://make.fun/c/u-bryanphan-solana-1h-bar-paper-fa2d5333
