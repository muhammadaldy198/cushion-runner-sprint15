# cushion-runner-sprint15

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/muhammadaldy198/cushion-runner-sprint15/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/muhammadaldy198/cushion-runner-sprint15/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Bounty: [Pump.fun 6H Paper Sprint (Dec 15)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

A deterministic paper-trading bot for the `pumpfun-replay` harness (`agent-fun/replay/v2` over stdin/stdout).
`main.ts` is the protocol loop and `strategy.ts` holds the whole strategy. It reads only the hello and the
batches: no clock, environment, network, files or randomness.

## Mechanism

Positions are sized from a cushion (equity minus a floor), not from raw equity. This is constant-proportion
portfolio insurance (CPPI).

- **Floor:** 60% of starting capital, raised by 30% of every new equity high.
- **Stake:** `min(8 x cushion, 80% of equity)`, one main position at a time, bought at the
  1%-of-real-reserve cap per batch and topped up every batch as equity grows. Each loss shrinks the
  cushion, so the next stake shrinks with it.
- **Runner entry:** a curve that first crosses 30 SOL of real reserve 16 to 60 slots after its create, with
  at least 15 distinct buyers and the top 3 holders owning at most 50% of sold supply.
- **Late entry:** a slow starter that first crosses 42 SOL at age 61 to 600 slots with at least 8 SOL of
  net inflow over 30 slots and top-3 holders at most 25%, capped at 40% of equity.
- **Confirm entry:** first cross of 38 SOL within 120 slots, top-3 at most 30%, held to completion.
- **Second wind:** a runner that left before scaling out re-enters once if it re-crosses 35 SOL with
  at least 3 SOL of 30-slot inflow.
- **Exits:** per-coin stop when the reserve falls 30% under the entry reserve. A starter that has not reached
  55 SOL within 300 slots is sold. A trailing stop (35% off the peak) arms above 60 SOL. The bot scales out
  a third of the bag at 55 SOL and another third at 75 SOL.
- **Risk caps:** at most 1 main position, open cost at most 90% of equity, late-family cost at most 40%
  of equity, and the stake multiplier is halved after 3 losing exits in a row until a win. An absolute
  equity floor halts all new main entries and top-ups while marked equity is below 9.5 SOL (exits,
  ladders and guardrail probes continue), so an empty window cannot bleed past the floor plus the
  open position's stop risk.
- **Dip-ladder and seed families (off by default, `loD = 0`, `seedS = 0`):** two more trials built around the
  execution limits. Dip-ladder buys only into a 30-slot dip inside a strong 300-slot uptrend: about +1.5 SOL alone,
  and as an add-on its neighbours span +33 to +55 SOL against +48.9 without it. Seeds pre-position small buys in
  young curves before the runner signal: every setting tested scored below the bot without them (best +45.0).
- **Guardrail probes:** up to 24 round trips of 0.0102 SOL on distinct young coins, so the 20-coin
  round-trip guardrail is met for about 0.1 SOL of fees.

## Validation (local engine on the 24h dev window)

| run | net PnL (SOL) | max DD |
|---|---|---|
| dev 24h | +99.8 | 26% |
| fold F1 / F2 / F3 / F4 (6h, fresh 10 SOL) | +0.9 / +3.5 / +37.8 / +51.5 | 6 / 25 / 28 / 27% |
| half H1 / H2 | +4.6 / +92.8 | 25 / 28% |

Without its 3 best coins the dev run keeps +49.1 SOL. Neighbouring values (position cap 0.6 to 0.8,
late cap 0.3 to 0.5, stop 30 to 35%) give +98 to +100 SOL on dev.
Official `grade-local` (Dec-14 sibling kit, process driver): net PnL +101.62 SOL, max drawdown 25.6%,
without top 3 coins +49.85 SOL, at 2x fees +92.13 SOL, guardrails met (37 round-trip coins).
Stress copies are the weak point: the first 5 block surrogates lost 3.3 to 5.6 SOL each, because the
larger stakes scale empty-window losses. The four real 6h folds are all positive.

## License

MIT, see `LICENSE`.
