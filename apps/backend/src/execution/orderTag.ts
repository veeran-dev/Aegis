import { createHash } from 'node:crypto';
import type { ExitReason } from '../types/order';

export type TagKind = 'E' | 'S' | 'T' | 'X';

export const EXIT_REASON_CODES: Record<ExitReason, string> = {
  STOP: 'S',
  T1: '1',
  TARGET: 'T',
  SQUARE_OFF: 'Q',
  KILL_SWITCH: 'K',
  VWAP_LOST: 'V',
  TIME_STOP: 'M',
  NEWS: 'N',
  TRAIL: 'R',
  VOLUME: 'H',
  UNPROTECTED: 'U',
};

export const isValidBrokerTag = (tag: string): boolean =>
  /^[A-Za-z0-9]{1,20}$/.test(tag);

export function shortId(signalId: string): string {
  const hash = createHash('sha256').update(signalId).digest('hex');
  return (BigInt(`0x${hash.slice(0, 16)}`) % BigInt(36) ** BigInt(12))
    .toString(36)
    .padStart(12, '0');
}

export function buildTag(
  id: string,
  kind: TagKind,
  reasonCode?: string,
): string {
  const tag = `A${id}${kind}${reasonCode ?? ''}`;
  if (
    !/^[a-z0-9]{12}$/.test(id) ||
    !/^[ESTX]$/.test(kind) ||
    (reasonCode !== undefined && !/^[A-Za-z0-9]$/.test(reasonCode)) ||
    !isValidBrokerTag(tag)
  ) {
    throw new Error('Invalid order tag components');
  }
  return tag;
}

export function parseTag(
  tag: string,
): { shortId: string; kind: TagKind; reasonCode?: string } | undefined {
  const match = /^A([a-z0-9]{12})([ESTX])([A-Za-z0-9])?$/.exec(tag);
  if (!match) return undefined;
  const kind = match[2];
  if (kind !== 'E' && kind !== 'S' && kind !== 'T' && kind !== 'X')
    return undefined;
  return {
    shortId: match[1],
    kind,
    ...(match[3] ? { reasonCode: match[3] } : {}),
  };
}

export function exitReason(code: string | undefined): ExitReason | undefined {
  return (
    Object.entries(EXIT_REASON_CODES) as Array<[ExitReason, string]>
  ).find(([, value]) => value === code)?.[0];
}
