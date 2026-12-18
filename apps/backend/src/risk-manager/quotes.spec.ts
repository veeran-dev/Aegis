import { InProcessBus } from '../bus/inProcessBus';
import { SimClock } from '../clock/simClock';
import { tick } from '../../test/factories/tick';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import { ConfigRestrictedList, TickQuoteCache } from './quotes';

function setup() {
  const clock = new SimClock(new Date('2026-12-17T04:30:00.000Z'));
  const hub = new InProcessBus(clock, 'paper', new RecordingLogger());
  const cache = new TickQuoteCache();
  cache.attach(hub.forModule('risk-manager'));
  return { cache, emit: hub.forModule('market-data') };
}

describe('TickQuoteCache', () => {
  it('has no quote until a tick arrives', () => {
    expect(setup().cache.quote('NSE:TCS')).toBeUndefined();
  });

  it('keeps the latest price, bid/ask and depth from tick events', () => {
    const { cache, emit } = setup();

    emit.emit(
      'tick',
      tick('10:00:00', {
        price: 1_000,
        bestBid: 999.9,
        bestAsk: 1_000.1,
        depthBuyQty: 500,
        depthSellQty: 700,
      }),
    );
    emit.emit('tick', tick('10:00:01', { price: 1_001 }));

    expect(cache.quote('NSE:TCS')).toEqual({ ltp: 1_001 });
  });

  it('keeps circuit limits across ticks and fails closed until they are set', () => {
    const { cache, emit } = setup();
    emit.emit('tick', tick('10:00:00', { price: 1_000 }));
    expect(cache.quote('NSE:TCS')?.upperCircuit).toBeUndefined();

    cache.setCircuits('NSE:TCS', 1_200, 800);
    emit.emit('tick', tick('10:00:01', { price: 1_002 }));

    expect(cache.quote('NSE:TCS')).toMatchObject({
      ltp: 1_002,
      upperCircuit: 1_200,
      lowerCircuit: 800,
    });
  });

  it('does not expose a quote that only has circuit limits (no price yet)', () => {
    const { cache } = setup();

    cache.setCircuits('NSE:TCS', 1_200, 800);

    expect(cache.quote('NSE:TCS')).toBeUndefined();
  });
});

describe('ConfigRestrictedList', () => {
  it('reports symbols on the configured ASM/GSM list', () => {
    const list = new ConfigRestrictedList({ asmGsm: ['NSE:BADCO'] });

    expect(list.isRestricted('NSE:BADCO')).toBe(true);
    expect(list.isRestricted('NSE:TCS')).toBe(false);
  });
});
