# Replay configurations

Each `*.json` file is one rule configuration for replays (`npm run sim:compare`)
and the nightly comparison. It changes nothing live: the live rules stay in
`src/config/rules.ts`, and `src/config/risk.ts` cannot be overridden.

```json
{
  "name": "orb-lite",
  "description": "What this tests, in one sentence.",
  "experiments": ["orbLite", "sidewaysAllSetups"],
  "overrides": { "orb.minVolRatio": 1.2 }
}
```

- `experiments`: named switches (see `RULE_EXPERIMENTS` in
  `src/simulator/ruleOverrides.ts`): `orbTrendGate`, `volByTimeOfDay`, `orbLite`,
  `sidewaysAllSetups`, `scoring`, `practice`,
  `dayRank`, `roomCheck`, `minProfit`, `costFilter`, `biggerMoves`, `atrPlan`, `dailyMovers`, `morningPlan`,
  `planByProfit`, `planByExpected`, `planByScanner`,
  `nextLevel`, `volumeExit`.
- `overrides`: numeric thresholds from the allowlist (`orb.*`, `breakout.*`,
  `pullback.*`, `filters.*`, `stop.*`, `targets.*`, `manage.*`, `practice.*`, `scoring.*`,
  `dayRank.*`, `room.*`, `plannedProfit.*`, `costFilter.*`, `biggerMoves.*`, `atrPlan.*`, `dailyMovers.*`, `morningPlan.*`, `planRank.*`, `nextLevel.*`, `volumeExit.*`,
  `regime.minNiftyMovePct`, ...). The simulator screen can write such a file for you.
- Keep 2-4 configs at a time, and decide them before looking at results: with
  many configs one always wins by luck.
