// Twice-daily momentum rotation over hourly Solana bars.
//
// The window is short (72 hourly bars) and starts with no history, so the bot
// opens diversified: an equal slice of every symbol on the first tradable bar,
// the same starting point as holding the universe. From there it rotates twice
// a day. At each rotation (every 12 bars, first at bar 12 once a 12-hour
// lookback exists) every symbol is scored by its 12-hour momentum plus its
// fast/slow EMA trend gap, and the book moves into the four strongest symbols
// whose score is still positive, about a quarter of equity each. Symbols with
// a non-positive score are left in cash, so a broad downtrend de-risks the book
// instead of riding it, while a broad uptrend keeps it fully invested in the
// leaders. If nothing scores positive the single least-weak symbol is held at
// a quarter weight, keeping a foot in for a reversal.
//
// Trading is deliberately sparse: orders are placed only on a rotation bar and
// the bar after it (a sell's proceeds cannot fund a buy in the same reply, so
// the second bar spends what the first freed), and only when a position is more
// than a few percent of equity away from its target. Each round trip costs
// roughly 30 bps in fees and slippage, so churn is the enemy; the 12-hour
// cadence and the no-trade band keep turnover to a handful of orders per
// rotation. A drawdown brake halves the target weights if equity falls 12%
// from its peak and quarters them at 18%, keeping the book well inside a 25%
// maximum-drawdown guardrail without abandoning the window.
//
// Everything is deterministic: no clock, no environment, no randomness. Prices
// are only ever compared as ratios, so each symbol's price scale cancels out.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // hours of momentum in the score
const ROTATE_EVERY = 12; // bars between rotations
const FIRST_ROTATION = 12; // first bar with a full lookback
const PICKS = 4; // strongest positive symbols to hold
const TARGET_WEIGHT = 0.235; // per pick, under the 25% weight cap with room for drift
const BAND = 0.035; // no-trade band, as a fraction of equity
const MAX_SLIPPAGE_BPS = 1000; // fills matter more than guarding a gap; impact is tiny at this size

const closes = new Map<string, number[]>();
const lastBarSeq = new Map<string, number>();
let targets: Map<string, number> | null = null;
let peakEquity = 0;

function ema(values: number[], period: number): number {
  const alpha = 2 / (period + 1);
  let acc = values[0]!;
  for (let i = 1; i < values.length; i++) acc = alpha * values[i]! + (1 - alpha) * acc;
  return acc;
}

function score(symbol: string): number {
  const h = closes.get(symbol)!;
  const back = Math.min(LOOKBACK, h.length - 1);
  const momentum = h[h.length - 1]! / h[h.length - 1 - back]! - 1;
  const trend = ema(h, Math.min(12, h.length)) / ema(h, Math.min(36, h.length)) - 1;
  return momentum + trend;
}

function rotationTargets(symbols: string[], brake: number, seq: number): Map<string, number> {
  // A symbol whose bars have gone stale is not scored on old prices: it drops
  // out of the picks and its target falls to zero until fresh bars return.
  const fresh = symbols.filter((s) => seq - (lastBarSeq.get(s) ?? -99) <= 1);
  const ranked = (fresh.length > 0 ? fresh : symbols)
    .map((symbol) => ({ symbol, value: score(symbol) }))
    .sort((a, b) => b.value - a.value || (a.symbol < b.symbol ? -1 : 1));
  const next = new Map<string, number>(symbols.map((s) => [s, 0]));
  const picked = ranked.filter((r) => r.value > 0).slice(0, PICKS);
  if (picked.length === 0) picked.push(ranked[0]!);
  for (const r of picked) next.set(r.symbol, TARGET_WEIGHT * brake);
  return next;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const list = closes.get(bar.symbol) ?? [];
      list.push(Number(BigInt(bar.c)));
      closes.set(bar.symbol, list);
      lastBarSeq.set(bar.symbol, batch.seq);
    }
    if (state.warmingUp) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
    if (symbols.length === 0) return [];
    const barIndex = state.seq - state.warmupBars;
    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;
    const brake = drawdown >= 0.18 ? 0.25 : drawdown >= 0.12 ? 0.5 : 1;

    const isRotation = barIndex >= FIRST_ROTATION && (barIndex - FIRST_ROTATION) % ROTATE_EVERY === 0;
    if (targets === null) {
      // Opening book: equal slices of everything priced, a little cash kept back.
      targets = new Map(symbols.map((s) => [s, 0.96 / symbols.length]));
    } else if (isRotation) {
      targets = rotationTargets(symbols, brake, state.seq);
    }
    // Act on the opening bar, each rotation bar, and the bar after a rotation
    // (when sell proceeds have landed). A third bar is allowed only while some
    // position is still far from target, which means a fill was refused or the
    // cash to complete a buy arrived late; otherwise hold between rotations.
    const sinceRotation = barIndex - FIRST_ROTATION;
    const phase = sinceRotation >= 0 ? sinceRotation % ROTATE_EVERY : -1;
    let actBar = barIndex === 0 || phase === 0 || phase === 1;
    if (!actBar && phase === 2) {
      actBar = symbols.some((symbol) => {
        const held = state.positions.get(symbol);
        const have = held ? Number(state.value(symbol, held.qty)) : 0;
        return Math.abs((targets!.get(symbol) ?? 0) * equity - have) > 2 * BAND * equity;
      });
    }
    if (!actBar) return [];

    const orders: OrderInput[] = [];
    let cash = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    // Sells first: trim anything well over target (including full exits).
    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      if (!held || held.qty === 0n) continue;
      const have = Number(state.value(symbol, held.qty));
      const want = (targets.get(symbol) ?? 0) * equity;
      if (have - want <= BAND * equity) continue;
      const sellValue = have - want;
      const qty = sellValue >= have * 0.999 ? held.qty : (held.qty * BigInt(Math.floor(sellValue))) / BigInt(Math.floor(have));
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
    // Then buys with the cash actually on hand.
    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      const have = held ? Number(state.value(symbol, held.qty)) : 0;
      const want = (targets.get(symbol) ?? 0) * equity;
      if (want - have <= BAND * equity) continue;
      let spend = BigInt(Math.floor(want - have));
      if (spend > cash) spend = cash;
      if (spend < minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= spend;
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
