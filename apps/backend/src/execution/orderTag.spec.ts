import { randomUUID } from 'node:crypto';
import type { ExitReason } from '../types/order';
import {
  buildTag,
  exitReason,
  EXIT_REASON_CODES,
  parseTag,
  shortId,
  type TagKind,
} from './orderTag';

describe('broker order tags', () => {
  it('round-trips every kind and exit reason in an alphanumeric tag', () => {
    const id = shortId('signal');
    for (const kind of ['E', 'S', 'T', 'X'] satisfies TagKind[]) {
      expect(parseTag(buildTag(id, kind))).toEqual({ shortId: id, kind });
      for (const [reason, code] of Object.entries(EXIT_REASON_CODES)) {
        const tag = buildTag(id, kind, code);
        expect(tag).toMatch(/^[A-Za-z0-9]{1,20}$/);
        expect(parseTag(tag)).toEqual({ shortId: id, kind, reasonCode: code });
        expect(exitReason(code)).toBe(reason as ExitReason);
      }
    }
    expect(new Set(Object.values(EXIT_REASON_CODES)).size).toBe(
      Object.keys(EXIT_REASON_CODES).length,
    );
  });

  it('rejects malformed tag components and malformed tags', () => {
    expect(() => buildTag('too-short', 'E')).toThrow();
    expect(() => buildTag(shortId('signal'), 'E', ':')).toThrow();
    expect(() => buildTag(shortId('signal'), 'E', 'AB')).toThrow();
    expect(parseTag('signal:ENTRY')).toBeUndefined();
    expect(parseTag(`${buildTag(shortId('signal'), 'E')}ab`)).toBeUndefined();
  });

  it('is deterministic and distinct across 10,000 random UUIDs', () => {
    const signalId = randomUUID();
    expect(shortId(signalId)).toBe(shortId(signalId));
    const ids = new Set(
      Array.from({ length: 10_000 }, () => shortId(randomUUID())),
    );
    expect(ids.size).toBe(10_000);
    expect(shortId(signalId)).toMatch(/^[a-z0-9]{12}$/);
  });
});
