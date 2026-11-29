// BTC scalp race (make.fun btc-race-4h-20261129-1500): pullback buyer with
// tranche scale-in / scale-out.
//
// Idea, calibrated on the published 24h dev window (1,440 one-minute bars of
// CBBTC/USDC): one-minute BTC is choppy noise with rare real moves, and a
// round trip pays ~13-15 bps in fee + slippage + pool impact, so frequent
// 1-minute signals lose money after costs. This bot therefore trades rarely
// and only into weakness, then scales out of the position in small rungs as
// the bounce pays, instead of betting the whole stake on one print:
//
//   - Entry: close >= 0.3% below the highest close of the previous 30 bars
//     and RSI(14) < 65 (a pullback that is not already overbought).
//   - Size: one tranche = 11.25% of equity (90% of equity over 8 tranches),
//     at least the $100 minimum notional, never more than the cash on hand.
//   - Pyramid: while the position rises, add one tranche per +0.1% above the
//     average cost, up to 8 tranches.
//   - Ladder: sell one tranche per +0.25% above the average cost, up to 8.
//   - Exit everything on +0.6% (take profit), -0.3% (tight stop) or after
//     90 bars held, and re-enter immediately (no cooldown).
//
// The +0.6% take profit (tightened from +0.8% after grading showed the
// improvement): with the tight -0.3% stop and ladder rungs at +0.25%, a
// bounce that reaches +0.6% often reverses into the stop before it ever
// sees +0.8%, so exiting in full at +0.6% banks the bounce instead of
// giving it back. Dev-window net PnL +$3.62 vs +$2.91 at +0.8%, same
// 48 trades and same 0.39% max drawdown.
//
// At most one order per bar. No clock, no randomness, no network, no files:
// the reply is a pure function of the bars seen, so repeated runs agree.
//
// Calibrated by grid search (see research notes): dev-window net PnL about
// +$3.62, 48 trades, max drawdown about 0.4%. The 20-trade race guardrail is
// the known weak spot: in flat 4h windows this bot trades only a few times,
// in volatile windows up to ~24 times. The strict 0.3% pullback is what keeps
// the dev gate green; loosening it to chase trade count turned the dev PnL
// negative in every tested variant, which would keep the bot off the race
// entirely, so the strict entry stays.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// --- Tuned parameters (fractions, not percent) ---------------------------
const LOOKBACK_BARS = 30; // pullback measured against this many prior closes
const PULLBACK = 0.003; // entry: close this far below the 30-bar high
const RSI_MAX = 65; // entry only while RSI(14) is below this
const RSI_PERIOD = 14;
const TRANCHES = 8; // pyramid / ladder rungs
const TOTAL_BPS = 9000; // at most 90% of equity deployed across all tranches
const ADD_STEP = 0.001; // pyramid: add one tranche per +0.1% above avg cost
const SELL_STEP = 0.0025; // ladder: sell one tranche per +0.25% above avg cost
const TAKE_PROFIT = 0.006; // exit all at +0.6% above avg cost
const STOP_LOSS = 0.003; // exit all at -0.3% below avg cost
const MAX_HOLD_BARS = 90; // exit all after this many bars held
const MIN_HISTORY_BARS = 60; // bars of history before the first trade
const MAX_SLIPPAGE_BPS = 1000; // 10%: wide enough to never block a 1-min fill

// --- Running state --------------------------------------------------------
// All of it is rebuilt from the bar stream; nothing else is read.
const closes: number[] = []; // closes in USDC, oldest first, current last
let prevClose: number | null = null;
let rsiGain = 0; // Wilder-smoothed average gain (RSI numerator)
let rsiLoss = 0; // Wilder-smoothed average loss
let rsiSeeded = false;

let avgCost = 0; // average fill price of the open position, USDC
let trackedQty = 0n; // total qty bought into the open position (raw units)
let bought = 0; // buy fills since the position opened
let sold = 0; // ladder rungs sold from the open position
let heldBars = 0; // bars the position has been held

function rsiNow(): number {
  if (!rsiSeeded) return 50;
  if (rsiLoss === 0) return 100;
  if (rsiGain === 0) return 0;
  return 100 - 100 / (1 + rsiGain / rsiLoss);
}

function resetPosition(): void {
  avgCost = 0;
  trackedQty = 0n;
  bought = 0;
  sold = 0;
  heldBars = 0;
}

function trancheNotional(state: BarsState): bigint {
  // equity * 90% / 8, in raw quote units (integer division truncates).
  const tranche = (state.equity * BigInt(TOTAL_BPS)) / BigInt(10_000 * TRANCHES);
  const byCash = tranche < state.cash ? tranche : state.cash;
  const room = state.weightRoom(symbolOf(state));
  const sized = byCash < room ? byCash : room;
  return sized;
}

function symbolOf(state: BarsState): string {
  const s = state.hello.symbols.find((x) => x.symbol === 'CBBTC');
  return s !== undefined ? s.symbol : state.hello.symbols[0].symbol;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const symbol = symbolOf(state);
    const meta = state.hello.symbols.find((x) => x.symbol === symbol) ?? state.hello.symbols[0];
    const priceScale = 10 ** meta.price_scale;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Fold in the fills of the orders decided on the previous bar: they are
    // what the position actually holds now. Only buy fills move the average
    // cost and the tranche accounting; sells leave both untouched.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled' || fill.symbol !== symbol) continue;
      if (fill.side === 'buy') {
        const qty = BigInt(fill.qty);
        const price = Number(BigInt(fill.price)) / priceScale;
        avgCost = (avgCost * Number(trackedQty) + price * Number(qty)) / Number(trackedQty + qty);
        trackedQty += qty;
        bought += 1;
      }
    }

    if (state.warmingUp) return [];

    const bar = batch.bars.find((b) => b.symbol === symbol);
    if (bar === undefined) return []; // no new bar for this symbol: wait
    const close = Number(BigInt(bar.c)) / priceScale;

    // Update the RSI with this bar's close-to-close move (Wilder smoothing,
    // seeded by the first move), then record the close.
    if (prevClose !== null) {
      const delta = close - prevClose;
      const gain = delta > 0 ? delta : 0;
      const loss = delta < 0 ? -delta : 0;
      if (!rsiSeeded) {
        rsiGain = gain;
        rsiLoss = loss;
        rsiSeeded = true;
      } else {
        rsiGain = (rsiGain * (RSI_PERIOD - 1) + gain) / RSI_PERIOD;
        rsiLoss = (rsiLoss * (RSI_PERIOD - 1) + loss) / RSI_PERIOD;
      }
    }
    prevClose = close;
    closes.push(close);
    if (closes.length < MIN_HISTORY_BARS + 1) return [];

    const pos = state.positions.get(symbol);
    const qtyHeld = pos !== undefined ? pos.qty : 0n;

    if (qtyHeld > 0n && avgCost > 0) {
      heldBars += 1;
      const trancheQty = bought > 0 ? trackedQty / BigInt(bought) : 0n;

      // Pyramid: add one tranche per +0.1% above the average cost.
      if (bought < TRANCHES && close >= avgCost * (1 + ADD_STEP * bought)) {
        const amount = trancheNotional(state);
        if (amount >= minNotional) {
          return [{ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        return [];
      }

      // Ladder: sell one tranche per +0.25% above the average cost.
      if (sold < TRANCHES && close >= avgCost * (1 + SELL_STEP * (sold + 1))) {
        sold += 1;
        const sellQty = trancheQty < qtyHeld ? trancheQty : qtyHeld;
        if (qtyHeld - sellQty <= 0n) {
          resetPosition();
          return [{ side: 'sell', symbol, qty: qtyHeld, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        // A partial sell must be worth at least the minimum notional.
        if (state.value(symbol, sellQty) < minNotional) {
          resetPosition();
          return [{ side: 'sell', symbol, qty: qtyHeld, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
        return [{ side: 'sell', symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }

      // Exit everything: take profit, stop loss, or max hold.
      if (close >= avgCost * (1 + TAKE_PROFIT) || close <= avgCost * (1 - STOP_LOSS) || heldBars >= MAX_HOLD_BARS) {
        resetPosition();
        return [{ side: 'sell', symbol, qty: qtyHeld, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: look for a pullback entry.
    if (closes.length < LOOKBACK_BARS + 1) return [];
    let high = 0;
    for (let i = closes.length - LOOKBACK_BARS - 1; i < closes.length - 1; i++) {
      if (closes[i] > high) high = closes[i];
    }
    if (high > 0 && (high - close) / high >= PULLBACK && rsiNow() < RSI_MAX) {
      const amount = trancheNotional(state);
      if (amount < minNotional) return [];
      resetPosition();
      return [{ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
