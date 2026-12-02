# Drift Rider — strategy notes

Bot for make.fun's `btc-race-4h-20261201-1000`: a long-only scalper for cbBTC
1-minute bars (Orca Whirlpool, Solana), $1,000 paper start, 1-bar fill latency,
4 bps fee + 2 bps slippage + constant-product price impact per fill.

## What the dev window actually contains

The frozen 24h dev window (1,440 bars, 2026-11-30–12-01) rose +2.9% with a
1-minute return SD of only 7.5 bps and 169 flat bars. Diagnostics run while
tuning (see `sim*.py` in the build work dir, not shipped):

- Lag-1 return autocorrelation is +0.11 (slight momentum); after a down bar the
  next 5–10 bars average ~0 bps — **no short-horizon mean reversion**.
- A full-size round trip costs ~26 bps, a $100–120 trade only ~14 bps
  (impact scales with size), so small lots are the only affordable scalps.
- Plain EMA-cross / RSI-Bollinger scalpers lose money on the window
  (the kit's ema-cross baseline: −$74.32, 56 trades). Buy-and-hold would make
  ~+$25 but has 1 trade and fails the 20-trade guardrail.

## Design

- **Core (60% of equity).** Rides the drift. Enters on an EMA 8/21 cross up,
  on a dip (z ≤ −0.8 vs the 20-bar mean) while trending up, on a 12-bar return
  ≥ +0.20%, or unconditionally after 60 bars without an entry. Exits only on a
  wide −4% stop vs blended average cost — no take-profit, no cross-down exit
  (whipsaw exits were the biggest loser in backtests).
- **Sleeve ($105–120 lots).** Buys a dip (z ≤ −0.15 while EMA8 > EMA21) up to
  98% of equity; each lot sells at +0.20%, −0.15%, or after 8 bars. $105+ keeps
  every sell above the $100 minimum notional. Lots are tracked from the fills
  the harness reports (client ids `c<n>` / `s<n>`).
- **Pace keeper.** Targets one filled trade per 10 bars; while behind pace it
  enters dips at z ≤ 0 and shortens sleeve holds to 6 bars, so a quiet 240-bar
  race window still clears 20 trades.
- Deterministic: pure float64 functions of the bars seen. No network, wall
  clock, files, environment reads, or randomness. `max_slippage_bps` 100.

## Local grade (kit CLI, `--driver process`, dev window)

| Config | Net PnL | Trades | Max DD |
|---|---|---|---|
| core 75%, hold 8 | +$8.93 | 89 | 2.62% |
| core 75%, partial lots | +$7.05 | 123 | 2.61% |
| core 65% | +$4.01 | 149 | 2.29% |
| **core 60% (shipped)** | **+$3.77** | **169** | **2.16%** |

The shipped config trades dev PnL for trade-count margin: 169 dev trades is
~28 expected trades on a 240-bar race window, vs ~20.5 for the 75% core.
Half-window check: first half −$11.63, second half +$15.51 — the strategy is
regime-dependent (it cannot short a falling market), which is inherent to the
long-only rules; it loses less than buy-and-hold in the falling half.

## Run it

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```
