import { swingConfig, type SwingConfig } from '../config/swing';
import type { SwingAction } from './types';

type Parsed = Pick<SwingAction, 'kind' | 'factor'>;

/** Split ratios used to complete a purpose that NSE cut off. */
const COMMON_SPLITS = [
  1 / 2,
  2 / 5,
  1 / 5,
  1 / 10,
  1 / 4,
  1 / 20,
  1 / 50,
  1 / 100,
];

/**
 * Reads NSE's short purpose text, e.g. "BONUS 1:1", "FVSPLT FRM RS 10 TO RS 2",
 * "BONUS1:1/FVSPLIT10TO5", "DEMERGER". Undefined = the price is not adjusted
 * (dividends, meetings, bonus debentures).
 */
export function parsePurpose(purpose: string): Parsed | undefined {
  const text = purpose.toUpperCase();
  let factor = 1;
  const bonus = /BON(?:US)?\s*-?\s*(\d+)\s*:\s*(\d+)/.exec(text);
  if (bonus && !/DEBT|DEBENTURE|NCRPS|NCD/.test(text)) {
    factor *= Number(bonus[2]) / (Number(bonus[1]) + Number(bonus[2]));
  }
  if (/F\.?V\.?\s*SPL|FACE VALUE SPL|CONSOL/.test(text)) {
    const split =
      /(?:SPL\w*?|CONSOL\w*?)\s*(?:FRM|FROM)?\s*(?:RS|RE)?\.?\s*(\d+(?:\.\d+)?)\D*?TO\s*(?:RS|RE)?\.?\s*(\d+(?:\.\d+)?)/.exec(
        text,
      );
    if (!split) return { kind: 'SPLIT' };
    factor *= Number(split[2]) / Number(split[1]);
  }
  if (factor !== 1 && Number.isFinite(factor) && factor > 0) {
    return { kind: 'RATIO', factor };
  }
  return /DEMERG|RI?GH?TS|RIGHT|SCHEME|ARRANGEMENT/.test(text)
    ? { kind: 'VALUE' }
    : undefined;
}

export interface PriceChange {
  /** Multiply earlier prices by this. 1 = no change. */
  factor: number;
  /** SHARES: the number of shares changes. CASH: value left the share. */
  effect: 'NONE' | 'SHARES' | 'CASH';
  warning?: string;
}

/**
 * The price change of one ex-date, checked against how the share opened, so
 * that a wrong or postponed entry cannot distort prices.
 */
export function priceChange(
  actions: readonly SwingAction[],
  previousClose: number,
  open: number,
  cfg: SwingConfig['corporateActions'] = swingConfig.corporateActions,
): PriceChange {
  const none: PriceChange = { factor: 1, effect: 'NONE' };
  if (actions.length === 0 || !(previousClose > 0) || !(open > 0)) return none;
  const moved = open / previousClose;
  const known = new Map(actions.map((a) => [a.purpose, a]));
  let ratio = 1;
  for (const a of known.values()) if (a.factor) ratio *= a.factor;
  if ([...known.values()].some((a) => a.kind === 'SPLIT')) {
    const left = moved / ratio;
    const distance = (f: number) => Math.abs(Math.log(left / f));
    ratio *= COMMON_SPLITS.reduce((a, b) =>
      distance(b) < distance(a) ? b : a,
    );
  }
  if (ratio !== 1) {
    if (Math.abs(moved / ratio - 1) <= cfg.ratioTolerance) {
      return { factor: ratio, effect: 'SHARES' };
    }
    const first = actions[0];
    return {
      ...none,
      warning: `${first.symbol}: "${first.purpose}" on ${
        first.exDate
      } does not match the open (${moved.toFixed(
        2,
      )} of the last close), ignored`,
    };
  }
  return moved < cfg.valueDropBelow && actions.some((a) => a.kind === 'VALUE')
    ? { factor: moved, effect: 'CASH' }
    : none;
}
