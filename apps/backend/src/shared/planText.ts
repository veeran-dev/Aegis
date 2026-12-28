import type { StockPlan } from '../types/plan';

const rupees = (x: number): string =>
  `${x < 0 ? '-' : ''}₹${Math.abs(Math.round(x)).toLocaleString('en-IN')}`;

/** One row of the morning table in words, the same in every log. */
export function rankText({ sides, rank }: StockPlan): string | undefined {
  if (!rank) return undefined;
  const targets = sides.map((s) => `${s.side} target ${s.target}`).join(' / ');
  const expected =
    rank.expected === undefined
      ? ''
      : `, expected ${rupees(rank.expected)} from ${
          rank.breaks ?? 0
        } past breaks`;
  return (
    `${rank.place}. ${rank.verdict}: price ${rank.price}, ${targets}, ` +
    `move ${rank.movePct.toFixed(2)}%, ${rank.quantity} shares, ` +
    `profit ${rupees(rank.profit)}${expected}` +
    (rank.reason ? ` (${rank.reason})` : '')
  );
}
