import { SimClock } from '../clock/simClock';
import { RecordingLogger } from '../../test/mocks/memoryEventStore';
import {
  InstrumentMaster,
  InstrumentTickSizes,
  KiteInstrumentSource,
  type InstrumentSource,
} from './instrumentMaster';
import { KiteAuthService } from './kite-auth/kite-auth.service';

const row = {
  symbol: 'NSE:TCS',
  instrumentToken: 123,
  tickSize: 0.1,
  lotSize: 1,
};

describe('InstrumentMaster and InstrumentTickSizes', () => {
  const setup = (source: InstrumentSource) => {
    const clock = new SimClock(new Date('2026-12-17T03:00:00Z'));
    const logger = new RecordingLogger();
    const master = new InstrumentMaster(clock, source, logger);
    const ticks = new InstrumentTickSizes(
      clock,
      master,
      { 'NSE:TCS': 0.5 },
      logger,
    );
    return { clock, logger, master, ticks };
  };

  it('loads once per IST day and prefers the master to close and override', async () => {
    const listInstruments = jest.fn().mockResolvedValue([row]);
    const { clock, master, ticks } = setup({ listInstruments });
    await Promise.all([master.load(), master.load()]);
    ticks.setPreviousCloses(new Map([['NSE:TCS', 100]]));
    expect(ticks.tickSize('NSE:TCS')).toBe(0.1);
    expect(listInstruments).toHaveBeenCalledTimes(1);
    expect(listInstruments).toHaveBeenCalledWith('NSE');

    clock.advanceBy(24 * 60 * 60_000);
    expect(master.tickSize('NSE:TCS')).toBeUndefined();
    expect(() => ticks.tickSize('NSE:TCS')).toThrow('not prepared');
    await master.load();
    expect(listInstruments).toHaveBeenCalledTimes(2);
  });

  describe('KiteInstrumentSource', () => {
    it('maps NSE cash instruments from the authenticated Kite client', async () => {
      const auth = new KiteAuthService();
      const getInstruments = jest.fn().mockResolvedValue([
        {
          exchange: 'NSE',
          segment: 'NSE',
          tradingsymbol: 'TCS',
          instrument_token: '123',
          tick_size: 0.1,
          lot_size: 1,
        },
        { exchange: 'NSE', segment: 'NFO', tradingsymbol: 'TCS-FUT' },
      ]);
      jest.spyOn(auth, 'marketDataClient').mockReturnValue({
        getInstruments,
        getLTP: jest.fn(),
        getQuote: jest.fn(),
        getHistoricalData: jest.fn(),
      });

      await expect(
        new KiteInstrumentSource(auth).listInstruments('NSE'),
      ).resolves.toEqual([row]);
      expect(getInstruments).toHaveBeenCalledWith('NSE');
    });

    it('lists F&O stock underlyings from NFO futures, without index futures', async () => {
      const auth = new KiteAuthService();
      const fut = (name: string, segment = 'NFO-FUT', type = 'FUT') => ({
        exchange: 'NFO',
        segment,
        instrument_type: type,
        name,
        tradingsymbol: `${name}26DECFUT`,
      });
      const getInstruments = jest
        .fn()
        .mockResolvedValue([
          fut('RELIANCE'),
          fut('RELIANCE'),
          fut('M&M'),
          fut('BAJAJ-AUTO'),
          fut('NIFTY'),
          fut('BANKNIFTY'),
          fut('TCS', 'NFO-OPT', 'CE'),
        ]);
      jest.spyOn(auth, 'marketDataClient').mockReturnValue({
        getInstruments,
        getLTP: jest.fn(),
        getQuote: jest.fn(),
        getHistoricalData: jest.fn(),
      });

      await expect(
        new KiteInstrumentSource(auth).fnoUnderlyings(),
      ).resolves.toEqual(['NSE:BAJAJ-AUTO', 'NSE:M&M', 'NSE:RELIANCE']);
      expect(getInstruments).toHaveBeenCalledWith('NFO');
    });
  });

  it('warns and uses the previous close when loading fails, then an override if no close', async () => {
    const { logger, master, ticks } = setup({
      listInstruments: async () => {
        throw new Error('offline');
      },
    });
    await master.load();
    ticks.setPreviousCloses(new Map([['NSE:TCS', 3412.65]]));
    expect(ticks.tickSize('NSE:TCS')).toBe(0.1);
    expect(ticks.tickSize('NSE:TCS')).toBe(0.1);
    expect(
      logger.lines.filter((line) => line.message.includes('previous-close')),
    ).toHaveLength(1);
    expect(
      logger.lines.some((line) => line.message.includes('unavailable')),
    ).toBe(true);

    ticks.setPreviousCloses(new Map());
    expect(ticks.tickSize('NSE:TCS')).toBe(0.5);
    expect(() => ticks.tickSize('NSE:UNKNOWN')).toThrow(
      'Tick size unavailable',
    );
  });

  it('does not use invalid or duplicate rows from the master', async () => {
    const { master, ticks } = setup({
      listInstruments: async () => [row, { ...row, tickSize: 0.001 }],
    });
    await master.load();
    ticks.setPreviousCloses(new Map());
    expect(ticks.tickSize('NSE:TCS')).toBe(0.1);

    const duplicate = setup({ listInstruments: async () => [row, row] });
    await duplicate.master.load();
    duplicate.ticks.setPreviousCloses(new Map([['NSE:TCS', 3412]]));
    expect(duplicate.ticks.tickSize('NSE:TCS')).toBe(0.1);
    expect(
      duplicate.logger.lines.some((line) =>
        line.message.includes('unavailable'),
      ),
    ).toBe(true);
  });
});
