# Proposals: why no trades are placed, and what to change

Status: **proposed, nothing applied.** `src/config/risk.ts` is human-edited only, and live `src/config/rules.ts` was not changed. Every proposal below is for the owner to decide.

Evidence comes from:
- read-only queries on the paper database (2026-12-21 and 2026-12-22)
- simulator runs (`npm run sim`), whose logs are in `apps/backend/logs/sim/`

Re-run any of them with the commands in [How to check a proposal](#how-to-check-a-proposal).

---

## Summary

| # | Proposal | Area | Effect if accepted | Priority |
|---|---|---|---|---|
| 1 | Make the position-value cap and cost-to-risk limit compatible | `risk.ts` (human) | Signals with normal intraday stops stop being rejected | **High** |
| 2 | Align the signal engine's stop with risk's minimum stop distance | signal-engine L5 / `rules.ts` | No more signals that risk can never approve | **High** |
| 3 | Measure volume against the same time slot on previous days | indicators + `rules.ts` | Volume rules (B5, A4, C6, C4) judge a candle against comparable candles | **High** |
| 4 | Move the C3 "2 pullback candles" into config and review it | signal-engine + `rules.ts` | Removes a hard-coded threshold; pullback can fire in steady trends | Medium |
| 5 | Find the periodic feed drop (~every 16 min) | market-data | Fewer dirty candles and skipped evaluations | Medium |
| 6 | Keep the app running from 09:00; alert on restarts | orchestrator / operations | The opening-range (ORB) window is not missed | Medium |
| 7 | Stop the engine reliably at the close | orchestrator | No evaluations after 15:30 | Low |
| 8 | Refresh reference data (ASM/GSM, event calendar) | data-ref | Reference-data warnings go away; G7 gate works | Low |
| 9 | Check every threshold change in the simulator first | process | Changes are backed by replayed days, not guesses | Process |

---

## Findings behind the proposals

The pipeline itself works. Ticks become candles, candles become indicators, and the signal engine evaluates every 5-minute candle. Two things stop trades:

1. **The signal engine rarely produces a signal.** It created 0 signals in 613 evaluations over two days.
2. **When it does, risk rejects it.** In simulator runs with looser rules, every signal that reached risk was rejected.

Where the 613 live evaluations stopped:

| Stopped at | Count | Main reason |
|---|---|---|
| L3, no setup fired | 242 | volume, pullback length (C3), trigger candle (C6), breakout close (B4) |
| L2, bias not allowed by regime | 135 | regime was TREND_DOWN most of 12-22, so shorts only |
| L0, dirty snapshot | 120 | all on 12-21: feed drops |
| L0, gates | 72 | before 09:30 (G3) or after 14:45 (G4) |
| L0, symbol disabled | 43 | 12-21 restarts / missing levels |
| L4, filters | 1 | the only candle that passed every setup rule; blocked by F3 (VWAP distance) |

---

## 1. Make the position-value cap and cost-to-risk limit compatible (`risk.ts`, human decision)

**Problem.** With the current values, the risk manager rejects almost any signal with a normal intraday stop.

**How it happens.** Current values: `capital 200000`, `riskPerTradePct 0.01`, `maxPositionValuePct 0.25`, `maxCostToRiskR 0.15`.

1. The position-value cap limits any position to ₹50,000 (25% of ₹2L).
2. Round-trip charges on a ₹50,000 position are about ₹52 (observed: ₹52.17 and ₹52.89).
3. COST_TO_RISK requires charges ≤ 15% of the rupees at risk, so the risk must be at least ₹52 / 0.15 ≈ **₹350**.
4. On a ₹50,000 position, ₹350 of risk means a stop at least **0.7% from entry**.
5. The 1% risk budget (₹2,000) is never reached; the value cap binds first.

Observed in the simulator:

| Signal | Entry | Stop | Stop distance | Qty | Risk | Charges | Result |
|---|---|---|---|---|---|---|---|
| ADANIENSOL SELL, 12-22 09:45 | 1259.40 | 1264.40 | 0.40% | 39 | ₹195 | ₹52.17 (0.27R) | rejected: COST_TO_RISK |
| TATASTEEL SELL, 12-21 10:10 | 161.33 | 161.53 | 0.12% | 309 | ₹62 | ₹52.89 (0.86R) | rejected: COST_TO_RISK, MIN_STOP_DISTANCE |

**Options** (pick one; all are `risk.ts` edits):

- **A. Raise `maxPositionValuePct`**, e.g. to 0.5. That allows ₹1L positions, so the minimum stop for COST_TO_RISK drops to about 0.35%. It still sits inside the 5× margin (`marginFactor 0.2`), but it doubles the exposure per trade.
- **B. Raise `maxCostToRiskR`**, e.g. to 0.25. That accepts stops from about 0.42%, but charges take a bigger share of each win.
- **C. Keep both and accept fewer, wider-stop trades.** The rules would then need to produce stops of 0.7% or more (see proposal 2).

**Recommendation:** decide this before tuning the rules. Otherwise looser rules will just produce more rejected signals.

---

## 2. Align the signal engine's stop with risk's minimum stop distance

**Problem.** The signal engine sizes its stop from ATR (`stop.minRiskAtr 0.5`, `stop.maxRiskAtr 1.5`). The risk manager separately requires `minStopDistancePct 0.003` (0.3%). On calm stocks the engine produces stops risk can never accept; TATASTEEL above had a 0.12% stop.

**Proposal.** Add a check to signal-engine layer 5 (stop):

- Read `riskConfig.minStopDistancePct`. The engine already reads `riskConfig.maxTradesPerDay`, so this is read-only use, not a loosening.
- Either widen the stop to that minimum and re-check room-to-target (F1), or skip the candle.
- Either way, record it with a rule ID (e.g. `S5: stop below risk minimum`), so the reason shows up in `rule_evaluations` and the simulator.

**Why:** a signal that is guaranteed to be rejected still holds the symbol in the signal state machine and adds noise. Rejecting it at the source with a clear rule ID is cleaner.

**Also consider:** once proposal 1 is decided, add the effective minimum stop (from COST_TO_RISK) to the same check.

---

## 3. Measure volume against the same time slot on previous days

**Problem.** Volume ratio is `volume / average of the last 20 five-minute candles`. In the morning that window contains the previous afternoon and the large 09:15 candle, so ordinary candles look quiet. On 12-22, TMCV showed volume ratios of 0.11–0.9 nearly all day. The volume rules then fail:

| Rule | Threshold | Failed (live, of evaluations that reached it) |
|---|---|---|
| B5 breakout volume | ≥ 1.8 | 126 / 140 |
| A4 ORB volume | ≥ 1.5 | 13 / 13 |
| C6 pullback trigger (includes volume ≥ 1.2) | | 148 / 154 |

I checked that the candle volumes are correct: the live 5m candles for TMCV on 12-22 add up to 5.53M, against 5.55M from the exchange's day total. So this is a design issue, not a data bug. 12-22 was simply quieter than 12-18 and 12-21.

**Proposal.** Add a second indicator, **relative volume by time slot**: this candle's volume divided by the average volume of the same 5-minute slot over the last N days (N = 10–20, in config). Keep the current ratio for comparison, and switch the B5 / A4 / C6 / C4 checks to the new one behind a config switch.

- **Inputs needed:** historical 5m candles per slot. The HistoryLoader already loads previous days; it would need N days instead of `seedDays: 2`.
- **Then:** re-tune the thresholds in the simulator (proposal 9), since 1.8× by slot is a different bar from 1.8× a rolling average.

---

## 4. Move the C3 "2 pullback candles" into config and review it

**Problem.** In `signal-engine/setups/pullback.ts`, C3 fails unless at least **2 candles** follow the latest swing extreme. The 2 is written in the code, which breaks the project rule "config, not constants". In a steady trend the latest candle is often the new extreme, so the count is 0 or 1. That accounted for 75 of C3's 154 live failures, and most of the pullback near misses in the simulator.

**Proposal:**
1. Move it to `rules.pullback.minPullbackCandles` (default 2, so live behaviour is unchanged).
2. Check in the simulator whether 1 gives better trades. This is a strategy question, not a bug: a 1-candle pullback is a weaker setup.

---

## 5. Find the periodic feed drop

**Problem.** On 12-21 the market feed dropped for about 1.2 seconds roughly every 16 minutes (13:01, 13:17, 13:34, 13:50, 14:07, …). Each drop marks the overlapping candles dirty. That skipped 120 evaluations, 10 per symbol. Two repairs also failed (NIFTY 50 and SBIN).

**Proposal:**
- Check the Kite ticker connection for a periodic reconnect: heartbeat or ping timeout, token refresh, or the process's own resubscribe.
- The regular interval points to a timer, not to network trouble.
- The repair error messages now show the real cause instead of "[object Object]", so the next occurrence will say why it failed.

**Possible follow-up:** whether a gap of about 1 second with no missing trades needs to mark a whole 5-minute candle dirty. The repair confirms "no trades in the gap" and clears the flag, but by then the evaluation has already been skipped. A short grace period (in config) before marking dirty would avoid this. This touches market-data's contract, so it needs a careful look.

---

## 6. Keep the app running from 09:00; alert on restarts

**Problem.** On 12-21 the trading day started 4 times (08:27, 09:06, 10:57, 11:36), and evaluations only began at 11:00. The ORB setup is only allowed 09:30–10:30, so it never had a chance that day. NSE:M&M history also failed to load.

**Proposal:**
- Run the backend under a process supervisor.
- Send a `system.alert` when a trading day starts after 09:15, or when it restarts mid-session.
- Show "day started at" on the dashboard.

---

## 7. Stop the engine reliably at the close

**Problem.** There were rule evaluations at 15:30 and a regime update at 16:02 IST, after the close. That suggests `endDay` did not stop every module that day (possibly linked to the restarts).

**Proposal:** add a test that no `rule.evaluated` or `regime.updated` is emitted after `endDay`. Also log when `endDay` runs and when it finishes; the new logging partly covers this already.

---

## 8. Refresh reference data

**Problem.** Every start warns that the ASM/GSM list is dated `1970-01-01`, and that there is no scheduled event (all-stock scope) in the next 30 days. Without events, gate G7 ("no event within 15 minutes") can never block anything.

**Proposal:** update `data-ref` (ASM/GSM list with a real `asOf`, plus the event calendar) and add the refresh to the daily checklist in the user manual.

---

## 9. Check every threshold change in the simulator first

**Proposal.** Before changing any value in `rules.ts` (or proposing one for `risk.ts`):

1. Replay every recorded day in the simulator with the change as a what-if override.
2. Compare the funnel, the signals, the risk decisions and the simulated P&L against the live rules.
3. Put the comparison in the change's pull request.

Two recorded days is not enough to judge a strategy. Keep collecting ticks, and repeat this as days accumulate.

---

## How to check a proposal

```bash
# Server + UI
cd apps/backend && npm run sim
cd apps/simulator && npm run dev          # http://127.0.0.1:5174

# Headless: live rules
cd apps/backend && npm run sim -- --date 2026-12-22 --symbol NSE:TMCV

# Headless: what-if (rules.ts thresholds only; risk.ts cannot be overridden)
npm run sim -- --date 2026-12-22 --symbol NSE:TMCV \
  --set breakout.minVolRatio=1.2 --set pullback.triggerVolRatio=0.8
```

The report prints:
- the funnel and the stage where trades stop
- skip reasons, and blocking rules per setup
- near misses (evaluations where exactly one rule failed)
- every risk decision with its failed checks

The full debug log is in `apps/backend/logs/sim/`.

Proposals 1 and 2 cannot be tried as what-if runs, because risk limits are deliberately not overridable. To check them, someone has to change `risk.ts` on a branch and replay.
