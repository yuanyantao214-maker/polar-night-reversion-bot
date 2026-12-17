// Polar Night Reversion entrypoint: wires strategy.ts to the bars harness.
//
// Sizing is deliberately smaller than a trend bot's: reversion entries are
// counter-trend by construction, so each stake is capped at 12% of equity
// (and by one equal slot and the house weight cap), leaving cash to take a
// second, deeper stretch in another symbol instead of doubling into the
// first. Buys are ordered by stretch so the most oversold symbol wins a
// contested slot. Slippage is capped at 100 bps: if the snap-back has
// already happened by the next open, the trade this bot wanted no longer
// exists and a refusal is the right fill.

import { BPS, runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';
import { entrySignal, newSeries, notePosition, pushBar, shouldExit, type Series, type Signal } from './strategy.ts';

const MAX_SLIPPAGE_BPS = 100;
const MAX_WEIGHT_BPS = 1200n;

const book = new Map<string, Series>();

function seriesFor(symbol: string): Series {
  let s = book.get(symbol);
  if (s === undefined) {
    s = newSeries();
    book.set(symbol, s);
  }
  return s;
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      pushBar(seriesFor(bar.symbol), bar);
      fresh.add(bar.symbol);
    }
    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const signals: Signal[] = [];

    for (const { symbol } of state.hello.symbols) {
      const s = seriesFor(symbol);
      const held = state.positions.get(symbol);
      notePosition(s, held !== undefined, state.seq);
      if (!fresh.has(symbol)) continue;
      if (held !== undefined) {
        const value = state.value(symbol, held.qty);
        const pnl = held.cost === 0n ? 0 : Number(value) / Number(held.cost) - 1;
        if (shouldExit(s, pnl, state.seq)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      } else {
        const signal = entrySignal(symbol, s);
        if (signal !== null) signals.push(signal);
      }
    }

    signals.sort((a, b) => b.stretch - a.stretch);
    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const slots = Math.max(1, Math.min(state.hello.symbols.length, caps.max_open_positions));
    const slotStake = state.equity / BigInt(slots);
    const weightCap = (MAX_WEIGHT_BPS * state.equity) / BPS;
    const houseCap = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = slots - state.positions.size;
    let cash = state.cash;

    for (const signal of signals) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      let stake = slotStake;
      if (stake > weightCap) stake = weightCap;
      if (stake > houseCap) stake = houseCap;
      if (stake > cash) stake = cash;
      if (stake === 0n || stake < BigInt(fees.min_notional_quote_units)) continue;
      orders.push({
        side: 'buy',
        symbol: signal.symbol,
        notional_quote_units: stake,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      cash -= stake;
      room--;
    }
    return orders;
  },
});
