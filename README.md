# Polar Night Reversion — Solana Hourly Bars Bot

![make.fun](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)
![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/yuanyantao214-maker/polar-night-reversion-bot/rank.svg)
![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/yuanyantao214-maker/polar-night-reversion-bot/reward.svg)

My entry for [Polar Night SOL Hourly Sprint](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242).

A deterministic mean-reversion paper-trading bot for make.fun's solana-bars-1h replay: buys hourly panics stretched below their Bollinger band with RSI under 28 once the drop pauses, sells the snap back to the mean, and cuts any stretch that turns into a trend. Paper money only; nothing trades for real.

## Layout

- Entry point and strategy code in this repository root.
- `LICENSE` — MIT.
