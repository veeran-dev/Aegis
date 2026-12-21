import * as fc from 'fast-check';
import { riskConfig } from '../config/risk';
import { istDate } from '../clock/ist';
import { computeCharges, ratesFor } from '../shared/charges';
import {
  riskAccount,
  riskMarket,
  riskSignal,
  istTime,
} from '../../test/factories/risk';
import { decideRisk } from './decide';
import { RISK_CHECKS } from './checks';

const NOW = istTime('10:30:00');

describe('decideRisk', () => {
  it('approves a healthy signal with the sized quantity and every check passed', () => {
    const decision = decideRisk(
      riskSignal(),
      riskAccount(),
      riskMarket(),
      riskConfig,
      NOW,
    );

    expect(decision).toMatchObject({
      signalId: 'sig-1',
      approved: true,
      quantity: 50,
      decidedAt: NOW,
    });
    expect(decision.checks.every((c) => c.passed)).toBe(true);
    expect(decision.checks.map((c) => c.id)).toEqual([
      ...RISK_CHECKS.map(() => expect.any(String)),
      'QTY_POSITIVE',
    ]);
  });

  it('runs every check even after the first failure and lists all failures', () => {
    const decision = decideRisk(
      riskSignal(),
      riskAccount({ killSwitch: true, lossesInARow: 3 }),
      riskMarket({ feed: 'DOWN', restricted: true }),
      riskConfig,
      NOW,
    );

    expect(decision.approved).toBe(false);
    expect(decision.quantity).toBe(0);
    expect(decision.checks.filter((c) => !c.passed).map((c) => c.id)).toEqual([
      'KILL_SWITCH',
      'LOSS_STREAK',
      'ASM_GSM',
      'FEED_HEALTH',
    ]);
    expect(decision.checks).toHaveLength(RISK_CHECKS.length + 1);
  });

  it('rejects when the final quantity is 0 even if every other check passed', () => {
    const decision = decideRisk(
      riskSignal(),
      riskAccount({ availableMargin: 100 }),
      riskMarket(),
      riskConfig,
      NOW,
    );

    expect(decision.approved).toBe(false);
    expect(decision.checks.find((c) => c.id === 'QTY_POSITIVE')?.passed).toBe(
      false,
    );
  });

  it('is reproducible: the same inputs give an identical decision', () => {
    const run = () =>
      JSON.stringify(
        decideRisk(riskSignal(), riskAccount(), riskMarket(), riskConfig, NOW),
      );

    expect(run()).toBe(run());
  });

  it('rejects with a reported cost check when no rates exist for the IST date', () => {
    const now = istTime('10:30:00', '2020-01-01');
    const decision = decideRisk(
      riskSignal(),
      riskAccount(),
      riskMarket({ now }),
      riskConfig,
      now,
    );

    expect(decision.approved).toBe(false);
    expect(
      decision.checks.find((check) => check.id === 'COST_TO_RISK'),
    ).toEqual({
      id: 'COST_TO_RISK',
      passed: false,
      detail: 'No cost rates are effective on 2020-01-01',
    });
    expect(decision.checks).toHaveLength(RISK_CHECKS.length + 1);
  });

  it('does not mutate its inputs', () => {
    const signal = riskSignal();
    const account = riskAccount();
    const before = JSON.stringify([signal, account]);

    decideRisk(signal, account, riskMarket(), riskConfig, NOW);

    expect(JSON.stringify([signal, account])).toBe(before);
  });
});

describe('risk invariants (property based)', () => {
  // Mostly plausible values (so approvals really happen) with a share of
  // hostile ones (wrong side, huge multipliers, stale, thin books, ...).
  const mostly = <T>(plausible: fc.Arbitrary<T>, hostile: fc.Arbitrary<T>) =>
    fc.oneof(
      { weight: 8, arbitrary: plausible },
      { weight: 2, arbitrary: hostile },
    );
  const num = (min: number, max: number) =>
    fc.double({ min, max, noNaN: true });

  const signalArb = fc
    .record({
      side: fc.constantFrom('BUY' as const, 'SELL' as const),
      entry: num(50, 5_000),
      stopFraction: mostly(num(0.004, 0.014), num(-0.01, 0.03)),
      rewardMultiple: mostly(num(1.6, 3), num(0, 4)),
      sizeMultiplier: mostly(num(0.1, 1), num(-1, 3)),
      claimedRiskFactor: mostly(fc.constant(1), fc.constantFrom(0.5, 2)),
      ageSeconds: mostly(
        fc.integer({ min: 0, max: 250 }),
        fc.integer({ min: 0, max: 700 }),
      ),
    })
    .map((s) => {
      const dir = s.side === 'BUY' ? 1 : -1;
      const risk = s.entry * Math.abs(s.stopFraction);
      const stopLoss = s.entry - dir * Math.sign(s.stopFraction || 1) * risk;
      const trueRisk = Math.abs(s.entry - stopLoss);
      return riskSignal({
        side: s.side,
        entry: s.entry,
        stopLoss,
        riskPerShare: trueRisk * s.claimedRiskFactor,
        t1: s.entry + dir * trueRisk,
        t2: s.entry + dir * trueRisk * s.rewardMultiple,
        sizeMultiplier: s.sizeMultiplier,
        createdAt: new Date(NOW.getTime() - s.ageSeconds * 1_000),
        validUntil: new Date(NOW.getTime() + 300_000),
      });
    });

  const accountArb = fc.record({
    capital: num(100_000, 5_000_000),
    availableMargin: mostly(num(1_000_000, 50_000_000), num(0, 50_000_000)),
    realizedPnl: mostly(num(-1_000, 1_000), num(-20_000, 20_000)),
    unrealizedPnl: mostly(num(-1_000, 1_000), num(-20_000, 20_000)),
    tradesToday: mostly(
      fc.integer({ min: 0, max: 4 }),
      fc.integer({ min: 0, max: 7 }),
    ),
    lossesInARow: mostly(
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 0, max: 5 }),
    ),
    killSwitch: mostly(fc.constant(false), fc.boolean()),
  });

  const marketArb = fc.record({
    ltpOffset: mostly(num(-0.004, 0.004), num(-0.01, 0.01)),
    spread: mostly(num(0, 0.0009), num(0, 0.003)),
    depth: mostly(
      fc.integer({ min: 100_000, max: 200_000 }),
      fc.integer({ min: 0, max: 5_000 }),
    ),
    feed: mostly(fc.constant('HEALTHY' as const), fc.constant('DOWN' as const)),
    restricted: mostly(fc.constant(false), fc.constant(true)),
  });

  it('an approved decision never exceeds the risk budget, position cap or margin', () => {
    let approvals = 0;
    fc.assert(
      fc.property(signalArb, accountArb, marketArb, (signal, acct, mkt) => {
        const ltp = signal.entry * (1 + mkt.ltpOffset);
        const decision = decideRisk(
          signal,
          riskAccount(acct),
          riskMarket({
            feed: mkt.feed,
            restricted: mkt.restricted,
            quote: {
              ltp,
              bestBid: ltp * (1 - mkt.spread / 2),
              bestAsk: ltp * (1 + mkt.spread / 2),
              upperCircuit: ltp * 1.2,
              lowerCircuit: ltp * 0.8,
              depthBuyQty: mkt.depth,
              depthSellQty: mkt.depth,
            },
          }),
          riskConfig,
          NOW,
        );

        if (!decision.approved) {
          expect(decision.quantity).toBe(0);
          return;
        }
        approvals += 1;
        const risk = Math.abs(signal.entry - signal.stopLoss);
        const tolerance = 1 + 1e-9;
        expect(decision.quantity).toBeGreaterThanOrEqual(1);
        expect(Number.isInteger(decision.quantity)).toBe(true);
        expect(decision.quantity * risk).toBeLessThanOrEqual(
          acct.capital * riskConfig.riskPerTradePct * tolerance,
        );
        expect(decision.quantity * signal.entry).toBeLessThanOrEqual(
          acct.capital * riskConfig.maxPositionValuePct * tolerance,
        );
        expect(
          decision.quantity * signal.entry * riskConfig.marginFactor,
        ).toBeLessThanOrEqual(acct.availableMargin * tolerance);
        const entryValue = decision.quantity * signal.entry;
        const exitValue =
          decision.quantity * Math.max(signal.t2, signal.stopLoss);
        const charges = computeCharges(
          signal.side === 'BUY' ? entryValue : exitValue,
          signal.side === 'BUY' ? exitValue : entryValue,
          ratesFor(istDate(NOW)),
        ).total;
        expect(charges / (decision.quantity * risk)).toBeLessThanOrEqual(
          riskConfig.maxCostToRiskR + 1e-9,
        );
        expect(acct.killSwitch).toBe(false);
        expect(acct.tradesToday).toBeLessThan(riskConfig.maxTradesPerDay);
        expect(decision.checks.every((c) => c.passed)).toBe(true);
      }),
      { numRuns: 3_000 },
    );

    // The property must not be vacuous: some generated cases are approvals.
    expect(approvals).toBeGreaterThan(50);
  });

  it('a signal can never obtain more than the risk budget by lying about its size or risk', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 10, noNaN: true }),
        fc.double({ min: 0.001, max: 50, noNaN: true }),
        (multiplier, claimed) => {
          const decision = decideRisk(
            riskSignal({ sizeMultiplier: multiplier, riskPerShare: claimed }),
            riskAccount(),
            riskMarket(),
            riskConfig,
            NOW,
          );

          if (decision.approved) {
            expect(decision.quantity * 8).toBeLessThanOrEqual(
              riskConfig.capital * riskConfig.riskPerTradePct,
            );
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});
