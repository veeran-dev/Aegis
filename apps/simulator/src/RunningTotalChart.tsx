import { useEffect, useRef, useState } from 'react';
import { rupees, runningTotal } from './setups';
import type { TestSide } from './types';

const HEIGHT = 220;
const PAD = { top: 14, right: 14, bottom: 26, left: 66 };

/** Round axis values that cover `min` to `max`, always including zero. */
function ticksFor(min: number, max: number): number[] {
  const span = Math.max(1, max - min);
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  for (let t = Math.floor(min / step) * step; t <= Math.ceil(max / step) * step + step / 2; t += step) ticks.push(t);
  return ticks;
}

/** Profit or loss added up day by day, for both sides. */
export function RunningTotalChart({ setup, against }: { setup: TestSide; against: TestSide }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const series = [
    { side: against, tone: 'against', points: runningTotal(against.analysis.days) },
    { side: setup, tone: 'setup', points: runningTotal(setup.analysis.days) },
  ];
  const dates = setup.analysis.days.map((d) => d.date);
  const values = series.flatMap((s) => s.points.map((p) => p.total));
  const ticks = ticksFor(Math.min(0, ...values), Math.max(0, ...values));
  const low = ticks[0];
  const high = ticks[ticks.length - 1];
  const x = (i: number) => PAD.left + (i / Math.max(1, dates.length - 1)) * (width - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + ((high - v) / (high - low)) * (HEIGHT - PAD.top - PAD.bottom);
  const pick = (clientX: number, left: number) => {
    const share = (clientX - left - PAD.left) / (width - PAD.left - PAD.right);
    setHover(Math.min(dates.length - 1, Math.max(0, Math.round(share * (dates.length - 1)))));
  };

  return (
    <div className="chart" ref={box}>
      <div className="legend">
        {[...series].reverse().map((s) => (
          <span key={s.tone}>
            <i className={`key ${s.tone}`} aria-hidden="true" />
            {s.side.name}
          </span>
        ))}
      </div>
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        tabIndex={0}
        aria-label={`Running total after charges. ${setup.name} ends at ${rupees(setup.analysis.totals.netPnl)}, ${
          against.name
        } at ${rupees(against.analysis.totals.netPnl)}.`}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect().left)}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          const move = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (move === 0) return;
          e.preventDefault();
          setHover((i) => Math.min(dates.length - 1, Math.max(0, (i ?? (move > 0 ? -1 : dates.length)) + move)));
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={y(t)}
              y2={y(t)}
              className={Math.abs(t) < 1e-9 ? 'axis' : 'grid'}
            />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
              {rupees(t)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={HEIGHT - 6}>
          {dates[0]}
        </text>
        <text x={width - PAD.right} y={HEIGHT - 6} textAnchor="end">
          {dates[dates.length - 1]}
        </text>
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={HEIGHT - PAD.bottom} className="axis" />}
        {series.map((s) => {
          const at = hover ?? s.points.length - 1;
          return (
            <g key={s.tone} className={s.tone}>
              <polyline points={s.points.map((p, i) => `${x(i)},${y(p.total)}`).join(' ')} />
              {s.points[at] && <circle cx={x(at)} cy={y(s.points[at].total)} r={4.5} />}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="tip" style={x(hover) > width / 2 ? { right: width - x(hover) + 12 } : { left: x(hover) + 12 }}>
          <span>{dates[hover]}</span>
          {[...series].reverse().map((s) => (
            <div key={s.tone}>
              <i className={`key ${s.tone}`} aria-hidden="true" />
              <strong>{rupees(s.points[hover]?.total ?? 0)}</strong> {s.side.name}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
