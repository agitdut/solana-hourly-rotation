# Solana Hourly Rotation

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/agitdut/solana-hourly-rotation/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/agitdut/solana-hourly-rotation/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

An entry for the make.fun bounty "Free Solana Hourly Bars Sprint: 72h Net PnL
(Top 10 Paid)": a deterministic trading bot for the `agent-fun/bars-replay/v1`
hourly-bars harness over FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF.

## Strategy

The scored window is short and starts with no history, so the bot opens
diversified — an equal slice of every symbol — and then rotates twice a day.
Every 12 bars each symbol is scored by its 12-hour momentum plus its fast/slow
EMA trend gap; the book holds the four strongest symbols whose score is still
positive, about a quarter of equity each, and leaves the rest in cash. A broad
downtrend therefore de-risks the book instead of riding it, while a broad
uptrend keeps it invested in the leaders. If nothing scores positive, the
single least-weak symbol is held at a quarter weight.

Orders are placed only on a rotation bar and the bar after it (sell proceeds
cannot fund a buy in the same reply), and only when a position is more than
3.5% of equity away from its target, so turnover — and the roughly 30 bps
round-trip cost — stays low. A drawdown brake halves target weights at 12%
drawdown from peak equity and quarters them at 18%.

On the kit's dev window the bot finished at about -395 USDC against about
-869 USDC for equal-weight buy-and-hold, with 40 trades and roughly 5% maximum
drawdown.

## Run

```sh
node main.ts
```

The bot speaks the bars-replay line protocol on stdin/stdout via the vendored
shim in `vendor/makefun-bars.ts`. It reads no clock, environment or randomness,
so two runs over the same bars produce identical orders. Node 22.18 or later.
