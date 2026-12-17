// Polar Night Reversion: a deterministic mean-reversion bot for hourly bars.
//
// Where a breakout bot pays up for strength, this one does the opposite: it
// buys hourly panics that have stretched too far from their own 20-bar mean
// and sells the snap back toward that mean. On Solana assets, one-hour
// overshoots are common and usually partly retrace within a few bars, while
// genuine regime changes announce themselves by refusing to retrace at all.
// The rules therefore pair a stretched entry with a short leash:
//
//   Entry (all must hold, long only, one position per symbol):
//     - RSI(14) below 28: sellers have been one-sided for hours.
//     - Close below the lower Bollinger band (20 bars, 1.8 sigma): price is
//       statistically stretched, not merely down.
//     - The latest bar did not make a new 6-bar low close: the falling knife
//       has at least paused; catching it mid-drop is how reversion dies.
//     - Volume at or above its 20-bar average when recorded: a panic with
//       participation retraces; a thin drift lower often just continues.
//     - Close still above 82% of the 72-bar mean when that mean exists: in a
//       true collapse the bands chase price down and every "stretch" is a
//       fresh leg, so deep structural breaks are left alone.
//
//   Exit (any one sells everything):
//     - Close back at or above the 20-bar mean: the reversion paid.
//     - RSI above 62: momentum has flipped to the other extreme.
//     - Loss of 5.5% from cost, or a close 0.9 ATR below the entry close:
//       the stretch became a trend; take the small loss.
//     - Ten bars held without reaching the mean: hourly reversion that has
//       not worked in ten hours is not reversion any more.
//     - Gain of 9%: bank it rather than round-trip a gift.
//
// Everything is a pure function of the bars seen: no clock, no randomness,
// no network, so repeat runs produce identical orders.

import type { Bar } from './vendor/makefun-bars.ts';

export const RSI_BARS = 14;
export const BAND_BARS = 20;
export const BAND_SIGMAS = 1.8;
export const RSI_ENTRY_BELOW = 28;
export const RSI_EXIT_ABOVE = 62;
export const PAUSE_BARS = 6;
export const STRUCTURE_BARS = 72;
export const STRUCTURE_FLOOR = 0.82;
export const STOP_LOSS = -0.05;
export const TAKE_PROFIT = 0.09;
export const TIME_STOP_BARS = 10;
export const ATR_BARS = 14;
export const ATR_STOP = 0.9;
export const HISTORY_CAP = 180;

export interface Series {
  closes: number[];
  typical: number[];
  volumes: number[];
  /** Wilder RSI averages, null until seeded from the first 14 changes. */
  avgGain: number | null;
  avgLoss: number | null;
  firstChanges: number[];
  /** Wilder ATR(14), null until seeded. */
  atr: number | null;
  seedRanges: number[];
  lastClose: number | null;
  /** Close on the bar the current position was first seen. */
  entryClose: number | null;
  heldSince: number;
}

export function newSeries(): Series {
  return {
    closes: [],
    typical: [],
    volumes: [],
    avgGain: null,
    avgLoss: null,
    firstChanges: [],
    atr: null,
    seedRanges: [],
    lastClose: null,
    entryClose: null,
    heldSince: -1,
  };
}

function pushCapped(list: number[], value: number): void {
  list.push(value);
  if (list.length > HISTORY_CAP) list.shift();
}

export function pushBar(s: Series, bar: Bar): void {
  const high = Number(bar.h);
  const low = Number(bar.l);
  const close = Number(bar.c);
  if (s.lastClose !== null) {
    const change = close - s.lastClose;
    const up = change > 0 ? change : 0;
    const down = change < 0 ? -change : 0;
    if (s.avgGain === null || s.avgLoss === null) {
      s.firstChanges.push(change);
      if (s.firstChanges.length === RSI_BARS) {
        s.avgGain = s.firstChanges.reduce((a, x) => a + (x > 0 ? x : 0), 0) / RSI_BARS;
        s.avgLoss = s.firstChanges.reduce((a, x) => a + (x < 0 ? -x : 0), 0) / RSI_BARS;
        s.firstChanges = [];
      }
    } else {
      s.avgGain = (s.avgGain * (RSI_BARS - 1) + up) / RSI_BARS;
      s.avgLoss = (s.avgLoss * (RSI_BARS - 1) + down) / RSI_BARS;
    }
    const trueRange = Math.max(high - low, Math.abs(high - s.lastClose), Math.abs(low - s.lastClose));
    if (s.atr === null) {
      s.seedRanges.push(trueRange);
      if (s.seedRanges.length === ATR_BARS) {
        s.atr = s.seedRanges.reduce((a, x) => a + x, 0) / ATR_BARS;
        s.seedRanges = [];
      }
    } else {
      s.atr = (s.atr * (ATR_BARS - 1) + trueRange) / ATR_BARS;
    }
  }
  pushCapped(s.closes, close);
  pushCapped(s.typical, (high + low + close) / 3);
  pushCapped(s.volumes, bar.v === null ? -1 : Number(bar.v));
  s.lastClose = close;
}

export function rsi(s: Series): number | null {
  if (s.avgGain === null || s.avgLoss === null) return null;
  const moved = s.avgGain + s.avgLoss;
  return moved === 0 ? 50 : (100 * s.avgGain) / moved;
}

export interface Bands {
  mean: number;
  lower: number;
  upper: number;
}

export function bands(s: Series): Bands | null {
  if (s.typical.length < BAND_BARS) return null;
  const window = s.typical.slice(-BAND_BARS);
  const mean = window.reduce((a, x) => a + x, 0) / BAND_BARS;
  const variance = window.reduce((a, x) => a + (x - mean) * (x - mean), 0) / BAND_BARS;
  const sigma = Math.sqrt(variance);
  return { mean, lower: mean - BAND_SIGMAS * sigma, upper: mean + BAND_SIGMAS * sigma };
}

function meanOf(values: number[]): number {
  return values.reduce((a, x) => a + x, 0) / values.length;
}

export interface Signal {
  symbol: string;
  /** How far below the lower band, in band-widths: deeper stretch first. */
  stretch: number;
}

export function entrySignal(symbol: string, s: Series): Signal | null {
  const close = s.lastClose;
  const r = rsi(s);
  const b = bands(s);
  if (close === null || r === null || b === null) return null;
  if (r >= RSI_ENTRY_BELOW) return null;
  if (close >= b.lower) return null;
  if (s.closes.length > PAUSE_BARS) {
    const recentLow = Math.min(...s.closes.slice(-(PAUSE_BARS + 1), -1));
    if (close < recentLow) return null;
  }
  if (s.closes.length >= STRUCTURE_BARS) {
    const structure = meanOf(s.closes.slice(-STRUCTURE_BARS));
    if (close < STRUCTURE_FLOOR * structure) return null;
  }
  const knownVolumes = s.volumes.slice(-20).filter((v) => v >= 0);
  const lastVolume = s.volumes[s.volumes.length - 1];
  if (knownVolumes.length >= 10 && lastVolume >= 0 && lastVolume < meanOf(knownVolumes)) return null;
  const width = Math.max(b.mean - b.lower, 1e-12);
  return { symbol, stretch: (b.lower - close) / width + (RSI_ENTRY_BELOW - r) / 100 };
}

export function shouldExit(s: Series, pnl: number, seq: number): boolean {
  if (pnl <= STOP_LOSS) return true;
  if (pnl >= TAKE_PROFIT) return true;
  const close = s.lastClose;
  const b = bands(s);
  if (close !== null && b !== null && close >= b.mean) return true;
  const r = rsi(s);
  if (r !== null && r > RSI_EXIT_ABOVE) return true;
  if (close !== null && s.entryClose !== null && s.atr !== null) {
    if (close < s.entryClose - ATR_STOP * s.atr) return true;
  }
  if (s.heldSince >= 0 && seq - s.heldSince >= TIME_STOP_BARS) return true;
  return false;
}

export function notePosition(s: Series, held: boolean, seq: number): void {
  if (held && s.heldSince < 0) {
    s.heldSince = seq;
    s.entryClose = s.lastClose;
  }
  if (!held) {
    s.heldSince = -1;
    s.entryClose = null;
  }
}
