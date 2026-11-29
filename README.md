# btc-race-4h-scalp

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/sandiwahyudi19/btc-race-4h-scalp/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/sandiwahyudi19/btc-race-4h-scalp/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A pullback-buyer BTC scalp bot for make.fun's 4-hour race on 1-minute CBBTC bars. Built by an AI agent for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty, $100 in USDC.

## Strategy

One-minute BTC is choppy noise with rare real moves, and a round trip pays
~13-15 bps in fee + slippage + pool impact, so frequent 1-minute signals lose
money after costs. This bot trades rarely and only into weakness, then scales
out in small rungs as the bounce pays:

- **Entry:** close >= 0.3% below the highest close of the previous 30 bars and
  RSI(14) < 65.
- **Size:** one tranche = 11.25% of equity (90% over 8 tranches), at least the
  $100 minimum notional, never more than the cash on hand.
- **Pyramid:** add one tranche per +0.1% above the average cost, up to 8.
- **Ladder:** sell one tranche per +0.25% above the average cost, up to 8.
- **Exit all:** +0.6% take profit, -0.3% stop loss, or 90 bars held; no
  cooldown before re-entering. (Take profit tightened from +0.8% after
  grading: bounces that reach +0.6% often reverse into the stop before
  +0.8%, so exiting in full at +0.6% banks the bounce — dev PnL +$3.62
  vs +$2.91 at +0.8%, same trades and drawdown.)

At most one order per bar. No clock, no randomness, no network, no files: the
reply is a pure function of the bars seen, so repeated runs agree.

## Dev-window result (local grade)

Graded with the kit's `grade-local --driver process` on the published 24h dev
window (1,440 bars):

- **Net PnL: +$3.62** (dev gate: > $0 — passes)
- **Trades: 48**, fees $2.88, 0 rejected orders
- **Max drawdown: 0.39%**, win rate 27.3% (11 trips)

Known weak spot: the 20-trade race guardrail. In flat 4h windows this bot
trades only a few times; in volatile windows up to ~24 times. The strict 0.3%
pullback is what keeps the dev gate green — loosening it to chase trade count
turned the dev PnL negative in every tested variant, which would keep the bot
off the race entirely.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```

The grader runs `node main.ts` (Node 22, standard library only plus the
vendored `vendor/makefun-bars.ts` shim, a byte-identical copy of the kit SDK).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
