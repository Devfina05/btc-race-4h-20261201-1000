# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Devfina05/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Devfina05/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Drift Rider — a long-biased scalp bot for Coinbase Wrapped BTC (cbBTC) on
1-minute bars. A 60% core position rides the drift (EMA cross / dip / momentum
entries, wide −4% stop only), while $105–120 sleeve lots trade dips for the
20-trade guardrail, with a pace keeper targeting one trade per 10 bars.
Simulation only: paper money, no real money traded.

Local grade on the frozen 24h dev window (kit CLI, `--driver process`):
**+$3.77 net PnL, 169 trades, 2.16% max drawdown** — profitable, so it passes
the dev gate. See [STRATEGY.md](STRATEGY.md) for the diagnostics and tuning.

Repository history starts from a `makefun init` drand anchor
(round 34456372), so the kit submitter can verify freshness.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on
stdin/stdout): one closed 1-minute bar per batch, one reply echoing its seq.
Node 22, standard library only; the wire shim is vendored at
`vendor/makefun-bars.ts`. Deterministic — no network, wall clock, files, or
randomness.

---

<sub>Entered on [make.fun](https://make.fun/?ref=c1qhnyx4&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
