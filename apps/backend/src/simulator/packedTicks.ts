import type { KiteTickEvent } from '../market-data/kiteTickerAdapter';

/** A read-only list of ticks: a plain array, or PackedTicks for a whole day. */
export interface TickSeries extends Iterable<KiteTickEvent> {
  readonly length: number;
  at(index: number): KiteTickEvent | undefined;
}

const MODES = ['ltp', 'quote', 'full'] as const;
/** Numbers per block of storage (8 MB); a tick never spans two blocks. */
const BLOCK_NUMBERS = 1_000_000;
/** Order levels a tick may hold on one side (Kite sends 5). */
const MAX_LEVELS = 1_000;

const TRADABLE = 1;
const QUOTE = 2;
const OPEN_INTEREST = 4;
const DEPTH = 8;

type Quote = NonNullable<KiteTickEvent['quote']>;
type Levels = NonNullable<KiteTickEvent['depth']>['buy'];

const pack = (value: number | null): number => value ?? Number.NaN;
const unpack = (value: number): number | null =>
  Number.isNaN(value) ? null : value;

/** The time when it converts back to exactly the same text, else undefined. */
function exactTime(text: string): number | undefined {
  const time = Date.parse(text);
  return Number.isFinite(time) && new Date(time).toISOString() === text
    ? time
    : undefined;
}

/**
 * One instrument's ticks as plain numbers, about 0.4 KB each instead of
 * several KB as objects. `at` rebuilds the event exactly as it was added.
 */
class TickPack {
  private readonly blocks: Float64Array[] = [];
  private used = BLOCK_NUMBERS;
  private readonly offsets: number[] = [];
  /** Timestamps that are not standard ISO text, kept as they were. */
  private readonly texts = new Map<string, string>();

  constructor(
    private readonly instrument: string,
    private readonly instrumentToken: number,
  ) {}

  get length(): number {
    return this.offsets.length;
  }

  add(event: KiteTickEvent): void {
    const { quote, openInterest, depth } = event;
    const index = this.offsets.length;
    const numbers = [
      MODES.indexOf(event.mode),
      (event.tradable ? TRADABLE : 0) |
        (quote ? QUOTE : 0) |
        (openInterest ? OPEN_INTEREST : 0) |
        (depth ? DEPTH : 0),
      event.lastPrice,
      this.packTime(index, 'r', event.receivedAt),
      this.packTime(index, 'e', event.exchangeTimestamp),
      this.packTime(index, 'l', event.lastTradeTimestamp),
    ];
    if (quote) {
      const { ohlc } = quote;
      numbers.push(
        ohlc.open,
        ohlc.high,
        ohlc.low,
        ohlc.close,
        pack(quote.changePercent),
        pack(quote.lastTradedQuantity),
        pack(quote.averageTradedPrice),
        pack(quote.volumeTraded),
        pack(quote.totalBuyQuantity),
        pack(quote.totalSellQuantity),
      );
    }
    if (openInterest) {
      numbers.push(
        openInterest.current,
        openInterest.dayHigh,
        openInterest.dayLow,
      );
    }
    for (const levels of depth ? [depth.buy, depth.sell] : []) {
      if (levels.length > MAX_LEVELS) {
        throw new Error(`${this.instrument}: ${levels.length} order levels`);
      }
      numbers.push(levels.length);
      for (const l of levels) numbers.push(l.quantity, l.price, l.orders);
    }
    if (this.used + numbers.length > BLOCK_NUMBERS) {
      this.blocks.push(new Float64Array(BLOCK_NUMBERS));
      this.used = 0;
    }
    this.blocks[this.blocks.length - 1].set(numbers, this.used);
    this.offsets.push((this.blocks.length - 1) * BLOCK_NUMBERS + this.used);
    this.used += numbers.length;
  }

  /** Drops the unused end of the last block. */
  finish(): void {
    const last = this.blocks.length - 1;
    if (last >= 0) this.blocks[last] = this.blocks[last].slice(0, this.used);
  }

  exchangeTime(index: number): number {
    return this.time(index, 'e', 4);
  }

  receivedTime(index: number): number {
    return this.time(index, 'r', 3);
  }

  at(index: number): KiteTickEvent {
    const offset = this.offsets[index];
    const block = this.blocks[Math.floor(offset / BLOCK_NUMBERS)];
    let next = offset % BLOCK_NUMBERS;
    const read = (): number => block[next++];
    const levels = (): Levels =>
      Array.from({ length: read() }, () => ({
        quantity: read(),
        price: read(),
        orders: read(),
      }));

    const mode = MODES[read()];
    const flags = read();
    const lastPrice = read();
    const receivedAt = this.unpackTime(index, 'r', read()) as string;
    const exchangeTimestamp = this.unpackTime(index, 'e', read());
    const lastTradeTimestamp = this.unpackTime(index, 'l', read());
    const quote: Quote | null =
      flags & QUOTE
        ? {
            ohlc: { open: read(), high: read(), low: read(), close: read() },
            changePercent: unpack(read()),
            lastTradedQuantity: unpack(read()),
            averageTradedPrice: unpack(read()),
            volumeTraded: unpack(read()),
            totalBuyQuantity: unpack(read()),
            totalSellQuantity: unpack(read()),
          }
        : null;
    const openInterest =
      flags & OPEN_INTEREST
        ? { current: read(), dayHigh: read(), dayLow: read() }
        : null;
    const depth = flags & DEPTH ? { buy: levels(), sell: levels() } : null;
    return {
      type: 'tick',
      instrument: this.instrument,
      instrumentToken: this.instrumentToken,
      lastPrice,
      receivedAt,
      exchangeTimestamp,
      mode,
      tradable: (flags & TRADABLE) !== 0,
      quote,
      lastTradeTimestamp,
      openInterest,
      depth,
    };
  }

  private packTime(index: number, field: string, text: string | null): number {
    if (text === null) return Number.NaN;
    const time = exactTime(text);
    if (time !== undefined) return time;
    this.texts.set(`${field}${index}`, text);
    return Number.NaN;
  }

  private unpackTime(
    index: number,
    field: string,
    time: number,
  ): string | null {
    return Number.isNaN(time)
      ? this.texts.get(`${field}${index}`) ?? null
      : new Date(time).toISOString();
  }

  private time(index: number, field: string, position: number): number {
    const offset = this.offsets[index];
    const time =
      this.blocks[Math.floor(offset / BLOCK_NUMBERS)][
        (offset % BLOCK_NUMBERS) + position
      ];
    return Number.isNaN(time)
      ? Date.parse(this.texts.get(`${field}${index}`) ?? '')
      : time;
  }
}

/**
 * A day of recorded ticks, held compactly. Fill it one instrument at a time;
 * `build` then orders all ticks by exchange time, received time and row id,
 * the same order as one query over the whole day.
 */
export class PackedTicksBuilder {
  private readonly packs: TickPack[] = [];
  private readonly ids: number[][] = [];

  addInstrument(
    rows: Iterable<{ id: number; event: KiteTickEvent }>,
  ): PackedTicksBuilder {
    let pack: TickPack | undefined;
    let token: number | undefined;
    let ids: number[] = [];
    for (const { id, event } of rows) {
      // Kite can give a stock a new token; each pack holds one.
      if (!pack || token !== event.instrumentToken) {
        pack?.finish();
        token = event.instrumentToken;
        pack = new TickPack(event.instrument, token);
        ids = [];
        this.packs.push(pack);
        this.ids.push(ids);
      }
      pack.add(event);
      ids.push(id);
    }
    pack?.finish();
    return this;
  }

  build(): TickSeries {
    const { packs, ids } = this;
    const total = packs.reduce((sum, p) => sum + p.length, 0);
    const packOf = new Uint32Array(total);
    const indexOf = new Uint32Array(total);
    const exchange = new Float64Array(total);
    const received = new Float64Array(total);
    const rowId = new Float64Array(total);
    let n = 0;
    packs.forEach((pack, p) => {
      for (let i = 0; i < pack.length; i += 1) {
        packOf[n] = p;
        indexOf[n] = i;
        exchange[n] = pack.exchangeTime(i);
        received[n] = pack.receivedTime(i);
        rowId[n] = ids[p][i];
        n += 1;
      }
    });
    const order = new Uint32Array(total)
      .map((_, i) => i)
      .sort(
        (a, b) =>
          exchange[a] - exchange[b] ||
          received[a] - received[b] ||
          rowId[a] - rowId[b],
      );
    const at = (index: number): KiteTickEvent | undefined => {
      const i = order[index < 0 ? total + index : index];
      return i === undefined ? undefined : packs[packOf[i]].at(indexOf[i]);
    };
    return {
      length: total,
      at,
      *[Symbol.iterator]() {
        for (let i = 0; i < total; i += 1) yield at(i) as KiteTickEvent;
      },
    };
  }
}
