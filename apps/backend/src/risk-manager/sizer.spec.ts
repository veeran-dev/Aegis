import { riskConfig } from '../config/risk';
import { positionSize } from './sizer';

const cfg = riskConfig; // capital 2,00,000; risk 1%; position value 25%; margin factor 0.2

describe('positionSize', () => {
  it('matches the worked example: 250 by risk, 50 by position value -> 50 shares', () => {
    // risk budget 2,000 / 8 per share = 250; 25% of 2,00,000 = 50,000 / 1,000 = 50
    const size = positionSize(
      { entry: 1_000, stopLoss: 992, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size).toMatchObject({
      byRisk: 250,
      byValue: 50,
      quantity: 50,
      riskPerShare: 8,
    });
  });

  it('is limited by the risk budget when the stop is wide relative to the price', () => {
    const size = positionSize(
      { entry: 100, stopLoss: 98, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    // byRisk 2000/2 = 1000, byValue 50000/100 = 500 -> value binds; widen the stop
    expect(size.quantity).toBe(500);
    const wide = positionSize(
      { entry: 100, stopLoss: 95, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );
    expect(wide).toMatchObject({ byRisk: 400, quantity: 400 });
  });

  it('is limited by available margin', () => {
    const size = positionSize(
      { entry: 1_000, stopLoss: 992, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 4_000 },
      cfg,
    );

    // margin per share 1,000 x 0.2 = 200 -> 4,000 / 200 = 20
    expect(size).toMatchObject({ byMargin: 20, quantity: 20 });
  });

  it('floors every cap (never rounds up)', () => {
    const size = positionSize(
      { entry: 1_000, stopLoss: 993, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size.byRisk).toBe(285); // 2000 / 7 = 285.71
  });

  it('scales the risk budget by the size multiplier (SIDEWAYS regime = 0.5)', () => {
    const size = positionSize(
      { entry: 100, stopLoss: 95, sizeMultiplier: 0.5 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size.byRisk).toBe(200);
  });

  it('halves the shares when the position value cap binds (tight stops)', () => {
    const at = (sizeMultiplier: number) =>
      positionSize(
        { entry: 1_000, stopLoss: 992, sizeMultiplier },
        { capital: 200_000, availableMargin: 1_000_000 },
        cfg,
      );

    expect(at(1)).toMatchObject({ byValue: 50, quantity: 50 });
    expect(at(0.5)).toMatchObject({ byValue: 25, quantity: 25 });
  });

  it('clamps a multiplier above 1 so a signal cannot enlarge its own size', () => {
    const size = positionSize(
      { entry: 100, stopLoss: 95, sizeMultiplier: 5 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size.byRisk).toBe(400);
  });

  it('recomputes the risk per share from entry and stop for SELL signals too', () => {
    const size = positionSize(
      { entry: 100, stopLoss: 105, sizeMultiplier: 1 },
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size.riskPerShare).toBe(5);
    expect(size.byRisk).toBe(400);
  });

  it.each([
    ['zero stop distance', { entry: 100, stopLoss: 100, sizeMultiplier: 1 }],
    ['NaN entry', { entry: Number.NaN, stopLoss: 95, sizeMultiplier: 1 }],
    ['zero entry', { entry: 0, stopLoss: -5, sizeMultiplier: 1 }],
    ['negative multiplier', { entry: 100, stopLoss: 95, sizeMultiplier: -1 }],
  ])('sizes 0 for %s', (_name, signal) => {
    const size = positionSize(
      signal,
      { capital: 200_000, availableMargin: 1_000_000 },
      cfg,
    );

    expect(size.quantity).toBe(0);
  });

  it('sizes 0 when the margin is zero or unknown', () => {
    const base = { entry: 1_000, stopLoss: 992, sizeMultiplier: 1 };

    expect(
      positionSize(base, { capital: 200_000, availableMargin: 0 }, cfg)
        .quantity,
    ).toBe(0);
    expect(
      positionSize(base, { capital: 200_000, availableMargin: Number.NaN }, cfg)
        .quantity,
    ).toBe(0);
  });
});
