// Drift Rider — a long-biased scalp bot for cbBTC 1-minute bars.
//
// Strategy (tuned on the frozen 24h dev window; see STRATEGY.md):
//   - A CORE position (60% of equity) rides the drift: BTC's 1-minute closes
//     drift up about +0.2 bps a minute on the dev window with weak positive
//     lag-1 autocorrelation, while 1-minute mean reversion does not pay after
//     the ~26 bps full-size round-trip cost. The core enters on an EMA 8/21
//     cross up, on a dip while the trend is up, on a 12-bar momentum push, or
//     unconditionally once 60 bars have passed without an entry, and exits
//     only on a wide -4% stop (no take-profit, no cross-down exit: whipsaw
//     exits were the biggest loser in backtests).
//   - A SLEEVE of $120 lots trades around the core for the 20-trade guardrail:
//     buy a dip (close >= 0.15 sigma below its 20-bar mean while EMA8 > EMA21),
//     sell the lot at +0.20%, -0.15%, or after 8 bars. $120 keeps every sell
//     above the $100 minimum notional even after a stop-out. Lots are tracked
//     from the fills the harness reports, so the bookkeeping is exact.
//   - A PACE KEEPER targets one filled trade per 10 bars: while the bot is
//     behind pace it enters dips more eagerly (z <= 0) and shortens sleeve
//     holds to 6 bars, so a quiet 240-bar race window still clears 20 trades.
//   - Deterministic: pure float64 functions of the bars seen so far. No
//     network, no wall clock, no files, no environment reads, no randomness.
//
// Wire protocol: agent-fun/bars-replay/v1, via the kit's SDK shim in
// vendor/makefun-bars.ts (a byte-identical copy of the kit's sdk file).
// History starts from a `makefun init` drand anchor, so the kit submitter
// can verify freshness; the entry logic below is unchanged from the graded
// version (+$3.77 net, 169 trades on the dev window).

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

// --- tunables (grid-searched on the dev window; see STRATEGY.md) ---
const MEAN_WIN = 20; // bars for the z-score mean / std
const CORE_FRAC_NUM = 60n; // core buys 60% of equity
const CORE_FRAC_DEN = 100n;
const CORE_Z = 0.8; // dip (in sigmas) that enters the core while trending up
const CORE_MOM = 0.002; // 12-bar return that enters the core
const FORCE_BAR = 60; // enter the core unconditionally after this many bars
const CORE_SL = 0.04; // core stop: -4% vs blended average cost
const SLEEVE_SIZE = 120_000_000n; // $120 per sleeve lot (quote units)
const SLEEVE_Z = 0.15; // dip (in sigmas) that buys a sleeve lot
const SLEEVE_Z_BEHIND = 0.0; // ... loosened to 0 while behind pace
const SLEEVE_TP = 0.002; // +0.20% sells a sleeve lot
const SLEEVE_SL = 0.0015; // -0.15% sells a sleeve lot
const SLEEVE_HOLD = 8; // bars, then a sleeve lot is sold
const SLEEVE_HOLD_BEHIND = 6; // ... shortened while behind pace
const MAX_POS_NUM = 98n; // never hold more than 98% of equity
const MAX_POS_DEN = 100n;
const COOLDOWN = 1; // bars to wait after a sell before entering again
const PACE_BARS = 10; // pace keeper: one filled trade per 10 bars
const MAX_SLIPPAGE_BPS = 100; // 1% past the close the order was decided on
const MIN_NOTIONAL = 100_000_000n; // $100, from hello.fees

const SYMBOL = 'CBBTC';

interface Lot {
  qty: bigint;
  price: number; // fill price, raw price-scale units (ratios only: scale-free)
  bar: number; // seq the lot filled on
  core: boolean;
}

const closes: number[] = [];
const lots: Lot[] = [];
let ema8: number | null = null;
let ema21: number | null = null;
let prevEma8: number | null = null;
let prevEma21: number | null = null;
let trades = 0; // filled orders so far
let lastSellSeq = -100;
let coreEntries = 0;
let buySeq = 0;

function pushClose(c: number): void {
  closes.push(c);
  prevEma8 = ema8;
  prevEma21 = ema21;
  if (ema8 === null) ema8 = c;
  else ema8 = c * (2 / 9) + ema8 * (7 / 9);
  if (ema21 === null) ema21 = c;
  else ema21 = c * (2 / 22) + ema21 * (20 / 22);
}

/** z-score of the latest close vs the last MEAN_WIN closes (population std). */
function zScore(): number {
  const n = Math.min(MEAN_WIN, closes.length);
  if (n < 2) return 0;
  const win = closes.slice(closes.length - n);
  const mean = win.reduce((a, x) => a + x, 0) / n;
  const variance = win.reduce((a, x) => a + (x - mean) * (x - mean), 0) / n;
  const sd = Math.sqrt(variance);
  return sd === 0 ? 0 : (closes[closes.length - 1] - mean) / sd;
}

function totalQty(): bigint {
  return lots.reduce((a, l) => a + l.qty, 0n);
}

function avgCost(): number {
  const q = totalQty();
  if (q === 0n) return 0;
  let num = 0;
  let den = 0;
  for (const l of lots) {
    const w = Number(l.qty);
    num += w * l.price;
    den += w;
  }
  return den === 0 ? 0 : num / den;
}

/** Retire `qty` from the lots: sleeve lots newest-first, then core oldest-first. */
function retire(qty: bigint): void {
  let rem = qty;
  const order = lots
    .map((l, i) => i)
    .sort((a, b) => {
      const la = lots[a];
      const lb = lots[b];
      if (la.core !== lb.core) return la.core ? 1 : -1; // sleeve first
      return la.core ? la.bar - lb.bar : lb.bar - la.bar; // sleeve newest, core oldest
    });
  for (const i of order) {
    if (rem <= 0n) break;
    const take = lots[i].qty < rem ? lots[i].qty : rem;
    lots[i].qty -= take;
    rem -= take;
  }
  for (let i = lots.length - 1; i >= 0; i--) {
    if (lots[i].qty <= 0n) lots.splice(i, 1);
  }
}

await runBars({
  onBatch(state: BarsState, batch) {
    // 1) Fold this batch's fills into the lot book (buy fills open lots).
    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.symbol !== SYMBOL) continue;
      trades += 1;
      if (f.side === 'buy') {
        lots.push({ qty: BigInt(f.qty), price: Number(f.price), bar: batch.seq, core: f.client_id.startsWith('c') });
        if (f.client_id.startsWith('c')) coreEntries += 1;
      } else {
        retire(BigInt(f.qty));
        lastSellSeq = batch.seq;
      }
    }

    // 2) Only the fresh CBBTC bar of this batch drives a decision.
    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined || state.warmingUp) return [];
    pushClose(Number(bar.c));
    const close = Number(bar.c);
    const seq = batch.seq;
    const k = closes.length - 1; // index of this close
    if (k < 20) return []; // need history for the z-score

    const z = zScore();
    const r12 = k >= 12 ? closes[k] / closes[k - 12] - 1 : 0;
    const trendUp = ema8 !== null && ema21 !== null && ema8 > ema21;
    const barsSeen = seq + 1;
    const behind = trades * PACE_BARS < barsSeen;

    const core = lots.filter((l) => l.core);
    const sleeve = lots.filter((l) => !l.core);
    const heldQty = totalQty();
    const orders: (BuyInput | SellInput)[] = [];
    const minSell = BigInt(state.hello.fees.min_notional_quote_units);

    // 3) Core exit: wide stop only (-4% vs blended average cost).
    if (core.length > 0) {
      const ret = close / avgCost() - 1;
      if (ret <= -CORE_SL) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        return orders;
      }
    }

    // 4) Sleeve exits: every lot at TP / SL / max hold sells (oldest first).
    const hold = behind ? SLEEVE_HOLD_BEHIND : SLEEVE_HOLD;
    let soldAny = false;
    for (const l of [...sleeve].sort((a, b) => a.bar - b.bar)) {
      const ret = close / l.price - 1;
      if (ret >= SLEEVE_TP || ret <= -SLEEVE_SL || seq - l.bar >= hold) {
        // A sell must be worth >= $100 unless it empties the position.
        const worth = state.value(SYMBOL, l.qty);
        if (worth < minSell && l.qty < heldQty) continue;
        orders.push({ side: 'sell', symbol: SYMBOL, qty: l.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        soldAny = true;
        if (orders.length >= state.hello.caps.max_orders_per_bar) break;
      }
    }
    if (soldAny) return orders;

    // 5) Entries (one buy per reply; none within COOLDOWN bars of a sell).
    // Note: entries only ever fire while no core is held (core branch) or
    // while a core is already held (sleeve branch) — never both at once.
    if (seq - lastSellSeq < COOLDOWN) return [];
    const equity = state.equity;
    const posVal = state.value(SYMBOL, heldQty);
    if (core.length === 0) {
      const dip = trendUp && z <= -CORE_Z;
      const mom = r12 >= CORE_MOM;
      const force = seq >= FORCE_BAR && coreEntries === 0;
      // EMA 8/21 cross up on this bar's close.
      const cross =
        ema8 !== null && ema21 !== null && prevEma8 !== null && prevEma21 !== null && ema8 > ema21 && prevEma8 <= prevEma21;
      if (dip || mom || force || cross) {
        let amt = (equity * CORE_FRAC_NUM) / CORE_FRAC_DEN;
        if (amt > state.cash) amt = state.cash;
        if (amt >= MIN_NOTIONAL) {
          buySeq += 1;
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `c${buySeq}` });
        }
      }
      return orders;
    }
    if (trendUp) {
      const zt = behind ? SLEEVE_Z_BEHIND : SLEEVE_Z;
      const room = (equity * MAX_POS_NUM) / MAX_POS_DEN - posVal;
      if (z <= -zt) {
        // Up to $120 a lot; a smaller lot is fine while it stays sellable:
        // at the -0.15% stop a $105 lot is still worth ~$104.80 > $100.
        let amt = SLEEVE_SIZE;
        if (amt > room) amt = room;
        if (amt > state.cash) amt = state.cash;
        if (amt >= 105_000_000n) {
          buySeq += 1;
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${buySeq}` });
        }
      }
    }
    return orders;
  },
});
