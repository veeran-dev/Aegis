# Monthly swing rule (paper only)

Swing is separate from the intraday system. It has its own switch, tables (`swing_*`), paper money, holdings and
limits. It reads NSE's daily files, so it needs no Kite login, and it has no way to place a real order. Both can run
at the same time. The intraday app never reads a swing trade or setting (`src/swing/isolation.spec.ts`
checks this); only the paper trades of the daily picks look up splits and bonuses there.

## The rule

After the close on the last trading day of a month:

1. Take the 200 most traded NSE shares (EQ and BE) priced at ₹50 or more with 250 sessions of history. ETFs are left out.
2. Rank them by their return over 126 sessions, leaving out the latest 5, divided by how much they swing.
3. If NIFTYBEES closed below its 100-day average, sell everything and stay in cash.
4. Otherwise sell holdings ranked below 20 and fill up to 10 shares, about a tenth of the account each.

The paper account trades at the next session's open, 0.10% worse than the open, with Zerodha's delivery charges.

## Commands (from `apps/backend`)

| Command                     | What it does                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `npm run migrate`           | Once: creates the `swing_*` tables                                                                     |
| `npm run swing:list`        | Shows the ranking after the latest close. Records nothing in the account and works with the switch off |
| `npm run swing`             | Brings the paper account up to date. Needs `SWING_MODE=on` in `.env`                                   |
| `npm run swing -- --resume` | Allows buying again after the fall limit was reached                                                   |
| `npm run swing:test`        | Runs the rule over past months (see below). Touches no paper account                                   |

The first run downloads about 290 daily files (some minutes, about 110 MB in the database). Later runs take seconds.
NSE publishes the day's file in the evening, so run it after 18:00.

You don't have to run it daily. It catches up every missed day with the prices of that day, and gives the same result
as running it each evening. A stored day is never changed.

## Testing past months

```bash
npm run swing:test                                    # from January 2025
npm run swing:test -- --from 2021-03                  # the earliest month allowed
npm run swing:test -- --from 2023-01 --to 2024-12
```

It uses the same code and limits as the paper account, with its own ₹2,00,000 in memory. `SWING_MODE` can be on or off.
It never reads or writes the paper account, the monthly lists or anything of intraday.

- **Prices:** the 290 days that `swing:list` saved are only the history for one ranking, so a test needs older days. It
  downloads the missing ones once and keeps them, about 0.3 MB of database per day.
- **`--lists`** also prints the 20 best shares of each month.
- **`--keep-buying`** ignores the pause after a 20% fall. Without it buying stays off for the rest of the test, because
  nobody is there to run `--resume`.
- **ASM/GSM:** NSE's files start on 6 December 2024. For month ends before that no share is skipped, and the log says so.
  Older results therefore include shares the paper account would refuse.
- **Log:** every list, buy, sale and stop is printed and saved in `logs/swing/`.

The last table has the columns of the intraday comparison:

| Column     | Meaning for swing                                                                 |
| ---------- | --------------------------------------------------------------------------------- |
| `signals`  | Shares that ranked high enough for a free place at a month end                    |
| `approved` | Signals left after the ASM/GSM check and the check that one share fits in a place |
| `trades`   | Shares really bought, including those still held                                  |
| `net R`    | 1R is the loss at the emergency stop, 20% of the buying value                     |
| `max DD ₹` | Largest fall of the whole account at daily closing prices                         |

Do not adjust the rule until this table looks good. That fits the past and says nothing about the next months.

## Settings

`src/config/swingRisk.ts` holds the limits. Only the owner edits it, like `risk.ts`.

| Setting                  | Value | Meaning                                                                |
| ------------------------ | ----- | ---------------------------------------------------------------------- |
| `maxOpenPositions`       | 10    | Shares held at once                                                    |
| `maxPositionValuePct`    | 0.10  | Largest value of a new position                                        |
| `riskPerTradePct`        | 0.02  | Largest loss at the stop                                               |
| `emergencyStopPct`       | 0.20  | Stop below the buying price                                            |
| `pauseBuyingDrawdownPct` | 0.20  | Buying pauses when the account closes this far below its peak          |
| `skipSurveillance`       | true  | Shares on the ASM or GSM list are not bought. One already held is kept |

`src/config/swing.ts` holds the start date (31 December 2026), the capital (₹2,00,000), the rule and NSE's holidays up
to 31 December 2027. The command stops with a message when that list has ended.

A change applies from the next run. Each monthly list stores the settings that made it.

## How special cases are handled

- **Stop:** checked against each day's low. A gap below the stop sells at the open, so the loss can be larger than 20%.
- **Locked at one price:** no buying. A sale waits for the next open with normal trading.
- **Split or bonus:** quantity, price and stop change together. Fractions become cash. The ratio is used only if the open confirms it.
- **Demerger or rights issue:** the fall at the open is counted as cash, because you would receive that value.
- **Renamed share:** followed through NSE's symbol list.
- **Merger or suspension:** the share keeps its last price and a warning is shown. Check it by hand.
- **Dividends** are not counted, so results are slightly understated.

## What is known about the result

In tests on 2011 to 2019 the rule made 11.6% a year against 8.7% for NIFTYBEES, with a worst fall of 30%. It narrowly
missed its pass mark. With the 20% stop, this code makes 18.1% a year on December 2020 to December 2026, and the separate
test script made 18.0%. **It has trailed NIFTYBEES over 2025 and 2026.** The ASM and GSM skip could only be tested on those
two years, where it made little difference. It is a lead to follow on paper, not a proven strategy.
