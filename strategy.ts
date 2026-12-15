// SPDX-License-Identifier: MIT
// Cushion-sized runner capture for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Risk engine (the core of this bot): every position is sized from the CUSHION, equity minus a floor,
// never from raw equity (constant-proportion insurance). The floor starts at floorFrac x capital and
// ratchets up with new equity highs, so losses shrink the next bet geometrically and the bot cannot
// bleed far below the floor, while realised runner gains grow the cushion and the stake.
//   - per-position fraction: stake = min(mult x cushion / slots, posCap x equity)
//   - per-coin stop: exit when the curve's real reserve falls stopFrac below our entry reserve
//   - loss streak: after `streak` consecutive losing exits the multiplier is halved until a win
//   - max concurrent exposure: open cost basis never above expCap x equity, at most maxOpen positions
//
// Signals (causal, from the event stream only):
//   R "runner": a young curve crossing entryR SOL of real reserve within ageMinR..ageMaxR slots of
//     create, with breadth and no concentrated holders. Held toward completion; scaled out in steps
//     as the curve approaches completion, trailing stop on the remainder.
//   G "grinder": an older curve at lvlG+ SOL whose reserve climbed momG SOL in winG slots with net buy
//     flow over the last 30 slots; tight stop, take-profit ladder below the dump zone. Disabled by default
//     (lvlG = 0): in local sweeps it cost 10 SOL on dev and made fold 2 worse.
//   C "confirm" (mechanism 2 trial): enter late, on the first cross of confC SOL within ageMaxC slots of
//     create, and ride to completion with only a stop and a stall exit. In the data 71-91% of such curves
//     complete, but after the 2-slot latency and the 1%-of-reserve order cap the fills land near the top, so
//     alone it made ~0 SOL locally (+0.3 dev at confC 40). Disabled by default (confC = 0).
//   D "dip-ladder" (mechanism 3 trial, built around the execution limits): buy only into a short dip
//     (net flow over 30 slots < d30D) inside a strong 300-slot uptrend (net flow >= u300D) at loD..hiD SOL,
//     add only while the curve is at or under the entry level, trailing stop trailD. Buying into sells
//     means the 2-slot-late fill lands near the decision price. Locally alone +1.5 SOL dev (ex-top3 -1.2);
//     as an add-on to R its neighbours span +33..+55 vs R alone +48.9, i.e. noise. Disabled (loD = 0).
//   S "seed" (mechanism 3 trial): pre-position cap-limited buys in young curves so that latency and the
//     1%-of-reserve cap are paid before the R signal; a seed that fires R becomes the R position. At
//     5-20 SOL of reserve the cap allows only ~0.05-0.2 SOL per batch and most young curves die, so the
//     seeds' round-trip costs exceed what they add: best variant +45.0 dev vs +48.9 without. Disabled (seedS = 0).
//   Mechanism 4 (exit / holding side of R, all off by default): earlier full exits (sellAllR 60-84),
//     tighter high trails (hiArmR/trailHiR), stall and time stops (stallR / maxHoldR 100-600 slots) and capital
//     recycling (freeAfterStep / rotateR) all scored at or below the default locally (best: smaller ladder
//     fraction 0.2, +53.7 dev). Recycling never triggers: the cushion, not the slot count, limits exposure.
//   Mechanism 5 (completion-probability add, pyrR = 0 off): add to an R position once its curve passes pyrR
//     SOL (76-92% of curves past 65-80 SOL complete in the dev data). Adds +0..+3 SOL: the 1% order cap and
//     posCap leave almost no room to add, and buying every curve past 60-75 SOL loses money offline.
//   Mechanism 6 (session 6, no new default): probe fill quality at 20-30 SOL does not predict completion
//     (a probe's fill is a function of the public reserve 2 slots later, so it adds no information);
//     loosening breadth (buyers, top-3, age window, entry level) only lowers dev; sizing saturates near
//     +66 SOL at posCap 0.8 because the 1%-of-reserve order cap limits how much a runner can absorb.
//   Mechanism 7 (second-wind re-entry, reR = 0 off): re-enter an R coin that left early if it re-crosses
//     reR SOL within reWin slots. Locally -0.1..-12 SOL vs no re-entry: second winds mostly fail.
//   Mechanism 10 (late family L, shipped on): curves that first cross 42 SOL at age 61-600 slots with
//     30-slot inflow >= 8 SOL and top-3 holders <= 25% - slow starters R never sees. Alone +20.9 SOL
//     local dev, ex-top3 +3.7, folds +0.5/-0.5/+5.1/+11.4; capped at 40% of equity so it cannot starve
//     R. Combined with R + confirm (confC 38, age <= 120, top3 <= 0.3) + second-wind re-entry (reR 35,
//     reF30 3) + top-up at posCap 0.8 / maxOpen 1 / floor 0.6 / stop 30%: local dev +99.8 SOL, DD 26%,
//     ex-top3 +49.1, folds all positive. Each family alone was weak; the combination is the mechanism.
//   Mechanism 8 (order-cap top-up, topUp = 0 off): R winners used only 18% (32% at posCap 0.8) of the
//     1%-of-reserve cap offered between entry and ladder1, all of it left unused because the entry-time
//     target was reached. Re-sizing the target every batch adds +10 SOL at posCap 0.45 / mult 4 but only
//     +2 SOL on the best sizing cell (67.2 -> 69.2); what stays unused is then bound by posCap and cash/expCap.
//     Sell side (mechanism 9 check): exits lose ~0 SOL to latency and winners close at completion.
// Pure and deterministic: decisions read only the hello and the batches. No clock, env, network or randomness.

export interface Params {
  floorFrac: number; ratchet: number; mult: number; posCap: number; expCap: number; maxOpen: number;
  streak: number; stopFrac: number;
  entryR: number; ageMinR: number; ageMaxR: number; minBuyersR: number; maxTop3R: number; waitR: number;
  trailArmR: number; trailR: number; ladder1: number; ladder2: number; ladderFrac: number;
  lvlG: number; momG: number; winG: number; minBuyersG: number; maxTop3G: number; maxRqG: number;
  flowG: number; trailG: number; tpG: number; stallG: number; wG: number;
  probes: number; probeLamports: number; probeHold: number;
  // C "confirm": late entry on curves that proved speed (reached confC SOL within ageMaxC slots of create)
  confC: number; ageMaxC: number; minBuyersC: number; maxTop3C: number; addMaxC: number;
  stopC: number; stallC: number; wC: number;
  // D "dip-ladder" (mechanism 3): buy only into short-term sell pressure inside a strong 300-slot uptrend
  loD: number; hiD: number; ageMinD: number; d30D: number; u300D: number; trailD: number; holdD: number;
  stopD: number; addSlackD: number; coolD: number; wD: number;
  // S "seed" (mechanism 3b): pre-position small cap-limited buys in young curves before the R signal
  seedS: number; ageS: number; loS: number; hiS: number; minBuyersS: number; f30S: number; trailS: number; holdS: number; maxS: number;
  // mechanism 4 (exit / holding side of R): full exit at a reserve level below completion (0 = off), exit
  // when no new reserve high for stallR slots (0 = off), hard time stop maxHoldR slots after entry (0 = off),
  // trail tightened to trailHiR once the peak passes hiArmR (0 = off)
  sellAllR: number; stallR: number; maxHoldR: number; hiArmR: number; trailHiR: number;
  // mechanism 4c (capital recycling): positions that already scaled out stop counting as a main slot
  // (freeAfterStep), and a new R signal may rotate out the stalest un-laddered R position (rotateR slots stale, 0 = off)
  freeAfterStep: number; rotateR: number;
  // mechanism 5 (completion-probability weighting): once an R curve crosses pyrR SOL (dev data: 76-92% of
  // curves past 65-80 SOL complete) add pyrW x the cushion stake, buying only while rq <= pyrMaxR.
  // Total cost of the position stays <= posCap x equity, so the per-position cap is unchanged (0 = off).
  pyrR: number; pyrW: number; pyrMaxR: number;
  // mechanism 7 (second-wind re-entry): an R position that left before its first ladder step (stop or
  // wait exit) re-arms its coin; if the curve then re-crosses reR SOL within reWin slots of that exit,
  // with net inflow >= reF30 SOL over 30 slots, enter R once more at reW x the normal stake (0 = off).
  reR: number; reWin: number; reF30: number; reW: number;
  // mechanism 8 (order-cap utilisation / top-up): on every batch while an R position is open, has not
  // scaled out and its curve is at or below topMaxR SOL (and >= topGain above entry), raise its target to
  // min(topUp x mult x cushion / maxOpen, posCap x current equity) so the 1%-of-reserve cap keeps filling as
  // equity grows. The cost basis stays <= posCap x equity and expCap still applies; stops unchanged (0 = off).
  topUp: number; topMaxR: number; topGain: number;
  // mechanism 10 (late family, age > 60): independent entry family on curves R never sees because they
  // crossed entryR too slowly. crossL=1: only the first cross of lvlL counts, and only if it happens at
  // ageMinL..ageMaxL. crossL=0: first time at ageMinL..ageMaxL that rq sits in [lvlL, hiL] with the
  // breadth/flow/momentum filters met. Managed like R (stop, trail, wait, ladder, top-up). 0 = off.
  lvlL: number; hiL: number; crossL: number; ageMinL: number; ageMaxL: number; minBuyersL: number;
  maxTop3L: number; flowL: number; momL: number; winL: number; wL: number; capL: number;
  // mechanism 11 (downside budget, session 11): eqFloor = absolute equity floor in SOL; while marked equity is
  // below it no new main entry and no top-up is made (exits, ladders and probes continue). riskK / riskBase =
  // loss-budget stake cap: every main target and top-up target is also <= riskK x (equity - riskBase SOL), so
  // the first stakes out of a fresh 10 SOL are small and the cap only stops binding once profits exist (0 = off).
  eqFloor: number; riskK: number; riskBase: number;
}

export const DEFAULTS: Params = {
  floorFrac: 0.6, ratchet: 0.3, mult: 8, posCap: 0.8, expCap: 0.9, maxOpen: 1,
  streak: 3, stopFrac: 0.3,
  entryR: 30, ageMinR: 16, ageMaxR: 60, minBuyersR: 15, maxTop3R: 0.5, waitR: 300,
  trailArmR: 60, trailR: 0.35, ladder1: 55, ladder2: 75, ladderFrac: 0.33,
  lvlG: 0, momG: 10, winG: 100, minBuyersG: 30, maxTop3G: 0.5, maxRqG: 60,
  flowG: 0.2, trailG: 0.2, tpG: 72, stallG: 600, wG: 0.4,
  probes: 24, probeLamports: 10_200_000, probeHold: 6,
  confC: 38, ageMaxC: 120, minBuyersC: 20, maxTop3C: 0.3, addMaxC: 75,
  stopC: 0.15, stallC: 150, wC: 1,
  loD: 0, hiD: 65, ageMinD: 100, d30D: -2, u300D: 12, trailD: 0.15, holdD: 300,
  stopD: 0.15, addSlackD: 0.02, coolD: 50, wD: 1,
  seedS: 0, ageS: 30, loS: 5, hiS: 30, minBuyersS: 8, f30S: 2, trailS: 0.3, holdS: 60, maxS: 1,
  sellAllR: 0, stallR: 0, maxHoldR: 0, hiArmR: 0, trailHiR: 0.15,
  freeAfterStep: 0, rotateR: 0,
  pyrR: 0, pyrW: 1, pyrMaxR: 82,
  reR: 35, reWin: 600, reF30: 3, reW: 1,
  topUp: 1, topMaxR: 55, topGain: 0,
  lvlL: 42, hiL: 55, crossL: 1, ageMinL: 61, ageMaxL: 600, minBuyersL: 15,
  maxTop3L: 0.25, flowL: 8, momL: 0, winL: 100, wL: 1, capL: 0.4,
  eqFloor: 9.5, riskK: 0, riskBase: 0,
};

const TOKENS_FOR_SALE = 793_100_000_000_000;
const VT_AT_COMPLETE = 279_900_000_000_000;
const MIN_ORDER = 10_000_000;

interface MintState {
  create: number;
  rq: number;
  vt: number;
  holders: Map<string, number>;
  buyers: Set<string>;
  hs: number[];
  hr: number[];
  fs: number[]; // slot of each trade
  fq: number[]; // signed SOL of each trade
  complete: boolean;
  seenR: boolean;
  seenL: boolean;
  usedG: boolean;
  seenC: boolean;
  coolUntil: number; // D family: no re-entry before this slot
  reUntil?: number; // mechanism 7: second-wind R re-entry allowed until this slot (set on an early R exit)
}

interface Pos {
  fam: 'R' | 'G' | 'C' | 'D' | 'S' | 'P' | 'L';
  entryRq: number;
  peak: number;
  peakSlot: number;
  openSlot: number;
  target: number;
  spent: number;
  step: number; // ladder steps done
  exiting: boolean;
  busyUntil: number;
  pyr?: boolean; // mechanism 5: completion add armed
}

export class Strategy {
  p: Params;
  tx: number;
  start: number;
  mints = new Map<string, MintState>();
  pos = new Map<string, Pos>();
  seq = 0;
  probed = new Set<string>();
  peakEq: number;
  losses = 0; // consecutive losing exits
  proceeds = new Map<string, number>();

  constructor(hello: any, params: Partial<Params> = {}) {
    this.p = { ...DEFAULTS, ...params };
    this.tx = Number(hello.fees.base_fee_lamports) + Number(hello.fees.priority_fee_lamports);
    this.start = Number(hello.capital.lamports);
    this.peakEq = this.start;
  }

  private id(tag: string): string {
    return tag + (this.seq++).toString(36);
  }

  private ingest(batch: any): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        this.mints.set(e.mint, { create: e.slot, rq: 0, vt: Number(e.virtual_token_reserves), holders: new Map(), buyers: new Set(),
          hs: [], hr: [], fs: [], fq: [], complete: false, seenR: false, seenL: false, usedG: false, seenC: false, coolUntil: 0 });
        continue;
      }
      const m = this.mints.get(e.mint);
      if (!m) continue;
      if (e.event === 'CompleteEvent') { m.complete = true; continue; }
      const tok = Number(e.token_amount);
      if (e.is_buy) m.buyers.add(e.user);
      m.holders.set(e.user, (m.holders.get(e.user) ?? 0) + (e.is_buy ? tok : -tok));
      const prev = m.rq;
      m.rq = Number(e.real_quote_reserves); m.vt = Number(e.virtual_token_reserves);
      m.fs.push(e.slot); m.fq.push((m.rq - prev) / 1e9);
      const r = m.rq / 1e9, n = m.hs.length;
      if (n > 0 && m.hs[n - 1] === e.slot) m.hr[n - 1] = r; else { m.hs.push(e.slot); m.hr.push(r); }
    }
  }

  private seeds(): number {
    let n = 0;
    for (const ps of this.pos.values()) if (ps.fam === 'S') n++;
    return n;
  }

  private top3(m: MintState): number {
    const sold = TOKENS_FOR_SALE - (m.vt - VT_AT_COMPLETE);
    if (sold <= 0) return 1;
    let a = 0, b = 0, c = 0;
    for (const v of m.holders.values()) {
      if (v > a) { c = b; b = a; a = v; } else if (v > b) { c = b; b = v; } else if (v > c) c = v;
    }
    return (a + b + c) / sold;
  }

  private rqAt(m: MintState, s: number): number {
    let lo = 0, hi = m.hs.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (m.hs[mid] <= s) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans < 0 ? 0 : m.hr[ans];
  }

  /** Net SOL flow into the curve over the last w slots. */
  private flow(m: MintState, slot: number, w: number): number {
    let s = 0;
    for (let i = m.fs.length - 1; i >= 0 && m.fs[i] > slot - w; i--) s += m.fq[i];
    return s;
  }

  onBatch(batch: any): any[] {
    this.ingest(batch);
    const p = this.p;
    const slot: number = batch.slot;
    let cash = Number(batch.account.cash_lamports) - 4 * this.tx;
    const held = new Map<string, number>();
    for (const x of batch.account.positions) held.set(x.mint, Number(x.token_amount));
    const marks = new Map<string, any>();
    for (const k of batch.marks) marks.set(k.mint, k);
    // close bookkeeping for finished positions; a loss streak counts exits whose reserve ended below entry
    for (const [mint, ps] of this.pos) {
      if (!held.has(mint) && (ps.exiting || slot > ps.openSlot + 4)) {
        if (ps.fam !== 'P' && ps.fam !== 'S') {
          const m = this.mints.get(mint)!;
          if (ps.step === 0 && m.rq / 1e9 < ps.entryRq) this.losses++; else this.losses = 0;
        }
        this.pos.delete(mint);
      }
    }
    let equity = cash;
    let openCost = 0;
    for (const [mint, t] of held) {
      const k = marks.get(mint);
      if (!k) continue;
      const vq = Number(k.virtual_quote_reserves), vt = Number(k.virtual_token_reserves);
      equity += ((t * vq) / (vt + t)) * 0.9875;
    }
    for (const ps of this.pos.values()) if (ps.fam !== 'P' && !(p.freeAfterStep > 0 && ps.step >= p.freeAfterStep)) openCost += ps.spent;
    if (equity > this.peakEq) this.peakEq = equity;
    const floor = Math.max(p.floorFrac * this.start, this.start * p.floorFrac + p.ratchet * (this.peakEq - this.start));
    const cushion = Math.max(0, equity - floor);
    // mechanism 11: loss-budget cap on every main stake and the absolute equity floor for new risk
    const budget = p.riskK > 0 ? Math.max(0, p.riskK * (equity - p.riskBase * 1e9)) : Infinity;
    const halted = p.eqFloor > 0 && equity < p.eqFloor * 1e9;
    const orders: any[] = [];
    const sell = (mint: string, tokens: number, tag: string) => {
      orders.push({ side: 'sell', client_id: this.id(tag), mint, token_amount: String(Math.floor(tokens)), max_slippage_bps: 10_000 });
    };
    const capOf = (mint: string, m: MintState) => {
      const k = marks.get(mint);
      const eff = k ? Number(k.real_quote_reserves) : m.rq;
      return Math.floor(eff * 0.0099);
    };
    const buy = (mint: string, amt: number, tag: string) => {
      orders.push({ side: 'buy', client_id: this.id(tag), mint, quote_lamports: String(Math.floor(amt)), max_slippage_bps: 2_000 });
      cash -= Math.floor(amt) + this.tx;
    };
    for (const [mint, t] of held) if (!this.pos.has(mint) && t > 0) sell(mint, t, 'o');
    // ---- manage open positions
    let mains = 0;
    const expRoom = () => p.expCap * equity - openCost;
    for (const [mint, ps] of this.pos) {
      const m = this.mints.get(mint)!;
      const t = held.get(mint) ?? 0;
      if (ps.fam !== 'P' && ps.fam !== 'S' && !(p.freeAfterStep > 0 && ps.step >= p.freeAfterStep)) mains++;
      if (ps.exiting) { if (t > 0) sell(mint, t, 'x'); continue; }
      const rq = m.rq / 1e9;
      if (rq > ps.peak) { ps.peak = rq; ps.peakSlot = slot; }
      if (ps.fam === 'P') {
        if (t > 0 && slot - ps.openSlot >= p.probeHold) { ps.exiting = true; sell(mint, t, 'q'); }
        continue;
      }
      if (ps.fam === 'C') {
        // confirm family: ride to completion (the engine closes at the curve's final price);
        // leave only on a stop under entry or when the curve stops making new highs.
        if (rq < ps.entryRq * (1 - p.stopC) || slot - ps.peakSlot > p.stallC) { ps.exiting = true; if (t > 0) sell(mint, t, 'x'); continue; }
        if (ps.spent < ps.target && rq <= p.addMaxC) {
          const amt = Math.min(capOf(mint, m), ps.target - ps.spent, cash, expRoom());
          if (amt >= MIN_ORDER) { buy(mint, amt, 'a'); ps.spent += amt; openCost += amt; }
        }
        continue;
      }
      if (ps.fam === 'S') {
        // seed: keep buying at the per-batch cap while the curve is young and below hiS; drop it on a
        // trailing stop or when it has not turned into a runner within holdS slots.
        if (rq < ps.peak * (1 - p.trailS) || slot - ps.openSlot > p.holdS) { ps.exiting = true; if (t > 0) sell(mint, t, 'x'); continue; }
        if (ps.spent < ps.target && rq < p.hiS) {
          const amt = Math.min(capOf(mint, m), ps.target - ps.spent, cash);
          if (amt >= MIN_ORDER) { buy(mint, amt, 'a'); ps.spent += amt; }
        }
        continue;
      }
      if (ps.fam === 'D') {
        // dip-ladder: trailing stop off the post-entry peak, hard stop under entry, time stop.
        // Adds only while the curve is still at or under the entry level (we buy into sells, so the
        // 2-slot-late fill lands near or under the decision price instead of chasing a pump).
        if (rq < ps.peak * (1 - p.trailD) || rq < ps.entryRq * (1 - p.stopD) || slot - ps.openSlot > p.holdD) {
          ps.exiting = true; m.coolUntil = slot + p.coolD; if (t > 0) sell(mint, t, 'x'); continue;
        }
        if (ps.spent < ps.target && rq <= ps.entryRq * (1 + p.addSlackD)) {
          const amt = Math.min(capOf(mint, m), ps.target - ps.spent, cash, expRoom());
          if (amt >= MIN_ORDER) { buy(mint, amt, 'a'); ps.spent += amt; openCost += amt; }
        }
        continue;
      }
      let exit = rq < ps.entryRq * (1 - p.stopFrac);
      if (ps.fam === 'R' || ps.fam === 'L') {
        if (ps.peak >= p.trailArmR && rq < ps.peak * (1 - p.trailR)) exit = true;
        if (ps.step === 0 && slot - ps.openSlot > p.waitR && ps.peak < p.ladder1) exit = true;
        // mechanism 4 exits
        if (p.sellAllR > 0 && rq >= p.sellAllR) exit = true;
        if (p.stallR > 0 && slot - ps.peakSlot > p.stallR) exit = true;
        if (p.maxHoldR > 0 && slot - ps.openSlot > p.maxHoldR) exit = true;
        if (p.hiArmR > 0 && ps.peak >= p.hiArmR && rq < ps.peak * (1 - p.trailHiR)) exit = true;
      } else {
        if (rq < ps.peak * (1 - p.trailG)) exit = true;
        if (rq >= p.tpG) exit = true;
        if (slot - ps.peakSlot > p.stallG) exit = true;
      }
      if (exit) {
        ps.exiting = true;
        if (p.reR > 0 && ps.fam === 'R' && ps.step === 0 && !ps.pyr && m.reUntil === undefined) m.reUntil = slot + p.reWin;
        if (t > 0) sell(mint, t, 'x');
        continue;
      }
      // scale-out ladder: sell ladderFrac of the bag at each level
      const lv = ps.step === 0 ? p.ladder1 : ps.step === 1 ? p.ladder2 : Infinity;
      if (rq >= lv && slot >= ps.busyUntil && t > 0) {
        sell(mint, t * p.ladderFrac, 'r'); ps.step++; ps.busyUntil = slot + 3; ps.target = 0; continue;
      }
      // mechanism 5: completion add. Arm once when the curve crosses pyrR; the add stake comes from the
      // cushion like any entry and the position's total cost stays <= posCap x equity.
      if (p.pyrR > 0 && ps.fam === 'R' && !ps.pyr && rq >= p.pyrR) {
        ps.pyr = true;
        const mlt = this.losses >= p.streak ? p.mult / 2 : p.mult;
        ps.target = ps.spent + Math.max(0, Math.floor(Math.min((p.pyrW * mlt * cushion) / p.maxOpen, p.posCap * equity - ps.spent)));
      }
      if (ps.pyr && ps.spent < ps.target && rq >= p.pyrR && rq <= p.pyrMaxR) {
        const amt = Math.min(capOf(mint, m), ps.target - ps.spent, cash, expRoom());
        if (amt >= MIN_ORDER) { buy(mint, amt, 'y'); ps.spent += amt; openCost += amt; }
        continue;
      }
      // mechanism 8: top-up. Re-size the target on every batch from the current cushion and equity so the
      // per-batch 1%-of-reserve cap keeps filling while the runner climbs (the entry-time target is what left
      // 60-80% of the cap unused on winners). Cost basis stays <= posCap x equity; expCap and stops unchanged.
      if (p.topUp > 0 && (ps.fam === 'R' || ps.fam === 'L') && ps.step === 0 && !ps.pyr && rq <= p.topMaxR && rq >= ps.entryRq * (1 + p.topGain)) {
        const mlt = this.losses >= p.streak ? p.mult / 2 : p.mult;
        const t2 = Math.floor(Math.min((p.topUp * mlt * cushion) / p.maxOpen, p.posCap * equity, ps.fam === 'L' ? p.capL * equity : Infinity, budget));
        if (t2 > ps.target && !halted) ps.target = t2;
      }
      if (ps.spent < ps.target && rq <= p.ladder1 && !halted) {
        const amt = Math.min(capOf(mint, m), ps.target - ps.spent, cash, expRoom());
        if (amt >= MIN_ORDER) { buy(mint, amt, 'a'); ps.spent += amt; openCost += amt; }
      }
    }
    // ---- new entries sized from the cushion
    const mult = this.losses >= p.streak ? p.mult / 2 : p.mult;
    const touched: string[] = [];
    for (const e of batch.events) if (e.event === 'TradeEvent' && touched[touched.length - 1] !== e.mint) touched.push(e.mint);
    for (const mint of touched) {
      const m = this.mints.get(mint);
      if (!m || m.complete) continue;
      const rq = m.rq / 1e9;
      const age = slot - m.create;
      const sp = this.pos.get(mint);
      if (sp && sp.fam === 'S' && !sp.exiting && !m.seenR && rq >= p.entryR) {
        // a seed whose curve fires the runner signal becomes an R position (seed tokens already held cheaply)
        m.seenR = true;
        if (mains < p.maxOpen && age >= p.ageMinR && age <= p.ageMaxR && m.buyers.size >= p.minBuyersR && this.top3(m) <= p.maxTop3R) {
          sp.fam = 'R'; sp.entryRq = rq; sp.peak = rq; sp.peakSlot = slot; sp.openSlot = slot;
          sp.target = Math.floor(Math.min((mult * cushion) / p.maxOpen, p.posCap * equity)) + sp.spent;
          mains++;
        }
        continue;
      }
      if (sp) continue;
      // mechanism 4c: capital recycling. When every main slot is taken and this coin fires the R signal,
      // sell the stalest R position that has not scaled out yet (no new high for rotateR slots).
      if (p.rotateR > 0 && mains >= p.maxOpen && !m.seenR && rq >= p.entryR && age >= p.ageMinR && age <= p.ageMaxR
        && m.buyers.size >= p.minBuyersR && this.top3(m) <= p.maxTop3R) {
        let worst: string | null = null, wStale = p.rotateR;
        for (const [mm, q] of this.pos) {
          if (q.fam !== 'R' || q.exiting || q.step > 0) continue;
          const stale = slot - q.peakSlot;
          if (stale > wStale) { wStale = stale; worst = mm; }
        }
        if (worst) {
          const q = this.pos.get(worst)!;
          q.exiting = true;
          const tw = held.get(worst) ?? 0;
          if (tw > 0) sell(worst, tw, 'x');
          mains--;
          openCost -= q.spent;
        }
      }
      if (p.seedS > 0 && this.pos.size < 5 && this.seeds() < p.maxS && age <= p.ageS && rq >= p.loS && rq < p.hiS
        && m.buyers.size >= p.minBuyersS && this.flow(m, slot, 30) >= p.f30S && cash > p.seedS) {
        const amt = Math.min(capOf(mint, m), p.seedS, cash);
        if (amt >= MIN_ORDER) {
          buy(mint, amt, 's');
          this.pos.set(mint, { fam: 'S', entryRq: rq, peak: rq, peakSlot: slot, openSlot: slot, target: p.seedS, spent: amt, step: 0, exiting: false, busyUntil: 0 });
          continue;
        }
      }
      if (halted || mains >= p.maxOpen || this.pos.size >= 5) break;
      let fam: 'R' | 'G' | 'C' | 'D' | 'L' | null = null;
      if (p.confC > 0 && !m.seenC && rq >= p.confC) {
        m.seenC = true;
        if (age <= p.ageMaxC && rq <= p.addMaxC && m.buyers.size >= p.minBuyersC && this.top3(m) <= p.maxTop3C) fam = 'C';
      }
      if (fam === null && !m.seenR && rq >= p.entryR) {
        m.seenR = true;
        if (age >= p.ageMinR && age <= p.ageMaxR && m.buyers.size >= p.minBuyersR && this.top3(m) <= p.maxTop3R) fam = 'R';
      }
      let reEntry = false;
      if (fam === null && p.reR > 0 && m.reUntil !== undefined && m.reUntil > 0 && slot <= m.reUntil && rq >= p.reR
        && rq <= p.ladder1 && this.flow(m, slot, 30) >= p.reF30 && this.top3(m) <= p.maxTop3R) {
        m.reUntil = 0; // one re-entry per coin
        fam = 'R'; reEntry = true;
      }
      if (fam === null && p.lvlG > 0 && !m.usedG && rq >= p.lvlG && rq <= p.maxRqG) {
        const past = this.rqAt(m, slot - p.winG);
        if (past > 0 && rq - past >= p.momG && this.flow(m, slot, 30) >= p.flowG && m.buyers.size >= p.minBuyersG && this.top3(m) <= p.maxTop3G) fam = 'G';
      }
      if (fam === null && p.loD > 0 && rq >= p.loD && rq < p.hiD && age >= p.ageMinD && slot >= m.coolUntil
        && this.flow(m, slot, 30) < p.d30D && this.flow(m, slot, 300) >= p.u300D) fam = 'D';
      if (p.lvlL > 0 && p.crossL > 0 && !m.seenL && rq >= p.lvlL) {
        m.seenL = true;
        if (fam === null && age >= p.ageMinL && age <= p.ageMaxL && rq <= p.hiL && m.buyers.size >= p.minBuyersL
          && this.top3(m) <= p.maxTop3L && this.flow(m, slot, 30) >= p.flowL
          && (p.momL <= 0 || rq - this.rqAt(m, slot - p.winL) >= p.momL)) fam = 'L';
      }
      if (fam === null && p.lvlL > 0 && p.crossL <= 0 && !m.seenL && age >= p.ageMinL && age <= p.ageMaxL
        && rq >= p.lvlL && rq <= p.hiL && m.buyers.size >= p.minBuyersL && this.top3(m) <= p.maxTop3L
        && this.flow(m, slot, 30) >= p.flowL
        && (p.momL <= 0 || rq - this.rqAt(m, slot - p.winL) >= p.momL)) { m.seenL = true; fam = 'L'; }
      if (fam === null) continue;
      const w = fam === 'R' ? (reEntry ? p.reW : 1) : fam === 'C' ? p.wC : fam === 'D' ? p.wD : fam === 'L' ? p.wL : p.wG;
      const target = Math.floor(Math.min((mult * cushion * w) / p.maxOpen, p.posCap * equity, fam === 'L' ? p.capL * equity : Infinity, budget * w));
      const amt = Math.min(capOf(mint, m), target, cash, expRoom());
      if (amt < MIN_ORDER) continue;
      buy(mint, amt, fam === 'R' ? 'e' : fam === 'C' ? 'c' : fam === 'D' ? 'd' : fam === 'L' ? 'l' : 'g');
      if (fam === 'G') m.usedG = true;
      this.pos.set(mint, { fam, entryRq: rq, peak: rq, peakSlot: slot, openSlot: slot, target, spent: amt, step: 0, exiting: false, busyUntil: 0 });
      openCost += amt;
      mains++;
    }
    // ---- guardrail probes: tiny round trips on distinct coins, one at a time
    if (this.probed.size < p.probes) {
      let open = 0;
      for (const ps of this.pos.values()) if (ps.fam === 'P') open++;
      for (const mint of touched) {
        if (open >= 1 || this.pos.size >= 5 - Math.max(0, p.maxOpen - mains)) break;
        const m = this.mints.get(mint);
        if (!m || m.complete || this.probed.has(mint) || this.pos.has(mint)) continue;
        if (m.rq * 0.0099 < p.probeLamports || m.rq > 20e9) continue;
        if (cash < p.probeLamports) break;
        this.probed.add(mint);
        buy(mint, p.probeLamports, 'p');
        this.pos.set(mint, { fam: 'P', entryRq: m.rq / 1e9, peak: 0, peakSlot: slot, openSlot: slot, target: 0, spent: p.probeLamports, step: 0, exiting: false, busyUntil: 0 });
        open++;
      }
    }
    return orders.slice(0, 16);
  }
}
