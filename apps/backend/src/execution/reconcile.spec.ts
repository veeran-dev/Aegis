import { ratesFor } from '../shared/charges';
import { riskSignal } from '../../test/factories/risk';
import type { BrokerOrder, BrokerPosition } from './broker';
import { newPosition, step, type PositionCtx } from './positionMachine';
import { planReconcile } from './reconcile';
import { buildTag, shortId } from './orderTag';

const signal = riskSignal({ id: 'sig-1', symbol: 'NSE:TCS' });
const openPosition = (): PositionCtx =>
  step(newPosition(signal, 50, 0.05, ratesFor('2026-12-17')), {
    type: 'ENTRY_FILL',
    qty: 50,
    price: 500.65,
  }).ctx;

const position = (netQty: number, symbol = 'NSE:TCS'): BrokerPosition => ({
  symbol,
  netQty,
  avgPrice: 500,
});
const stopOrder = (status: BrokerOrder['status']): BrokerOrder => ({
  brokerOrderId: 'B1',
  symbol: 'NSE:TCS',
  side: 'SELL',
  quantity: 50,
  filledQty: 0,
  orderType: 'SL-M',
  triggerPrice: 497.7,
  status,
  tag: buildTag(shortId('sig-1'), 'S'),
  updatedAt: new Date('2026-12-17T04:30:00.000Z'),
});

describe('planReconcile', () => {
  it('reports nothing when the broker agrees', () => {
    const plan = planReconcile(
      [openPosition()],
      [position(50)],
      [stopOrder('OPEN')],
    );

    expect(plan).toEqual({
      missingStops: [],
      unknownPositions: [],
      quantityMismatches: [],
      closedAtBroker: [],
    });
  });

  it('recognizes a protective stop created before the tag migration', () => {
    const legacy = { ...stopOrder('OPEN'), tag: 'sig-1:STOP' };
    expect(
      planReconcile([openPosition()], [position(50)], [legacy]).missingStops,
    ).toEqual([]);
  });

  it('flags an open position whose stop is gone or finished', () => {
    expect(
      planReconcile([openPosition()], [position(50)], []).missingStops,
    ).toEqual(['sig-1']);
    expect(
      planReconcile([openPosition()], [position(50)], [stopOrder('CANCELLED')])
        .missingStops,
    ).toEqual(['sig-1']);
  });

  it('flags a broker position it did not open, long or short', () => {
    const plan = planReconcile(
      [],
      [position(-20, 'NSE:INFY'), position(0)],
      [],
    );

    expect(plan.unknownPositions).toEqual([position(-20, 'NSE:INFY')]);
  });

  it('flags a quantity mismatch and a position the broker reports flat', () => {
    expect(
      planReconcile([openPosition()], [position(30)], [stopOrder('OPEN')])
        .quantityMismatches,
    ).toEqual([{ signalId: 'sig-1', ours: 50, broker: 30 }]);
    expect(planReconcile([openPosition()], [], []).closedAtBroker).toEqual([
      'sig-1',
    ]);
  });

  it('ignores positions that are not open yet', () => {
    const pending = newPosition(signal, 50, 0.05, ratesFor('2026-12-17'));

    const plan = planReconcile([pending], [], []);

    expect(plan.closedAtBroker).toEqual([]);
    expect(plan.missingStops).toEqual([]);
  });
});
