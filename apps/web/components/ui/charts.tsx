'use client';
/**
 * Grafikler (dataviz yöntemi): tek eksen, ince işaretler, 4px yuvarlak uç, 2px boşluk,
 * ≥2 seri için gösterge, üzerine gelince ipucu ve her zaman tablo görünümü.
 */
import { useState } from 'react';
import { compactTl, monthShort, tl } from '@/lib/format';

export interface Series {
  key: string;
  label: string;
  color: string;
}

export function ColumnChart({ rows, series, xLabel, caption }: { rows: { x: string; values: Record<string, number | null>; note?: string }[]; series: Series[]; xLabel: (x: string) => string; caption: string }) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const W = 760;
  const H = 260;
  const pad = { l: 64, r: 8, t: 10, b: 28 };
  const all = rows.flatMap((r) => series.map((s) => r.values[s.key] ?? 0));
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const nice = (v: number) => {
    if (v === 0) return 0;
    const m = Math.pow(10, Math.floor(Math.log10(Math.abs(v))));
    return Math.sign(v) * Math.ceil(Math.abs(v) / m) * m;
  };
  const top = nice(max) || 1;
  const bottom = nice(min);
  const y = (v: number) => pad.t + ((top - v) / (top - bottom)) * (H - pad.t - pad.b);
  const band = (W - pad.l - pad.r) / rows.length;
  const barW = Math.min(24, (band - 10) / series.length - 2);
  const ticks = [bottom, ...[0.25, 0.5, 0.75, 1].map((f) => bottom + (top - bottom) * f)].filter((v, i, a) => a.indexOf(v) === i);
  return (
    <figure className="dj-chart" style={{ margin: 0 }}>
      {series.length > 1 ? (
        <div className="dj-legend">
          {series.map((s) => (
            <span key={s.key} style={{ ['--swatch' as string]: s.color }}>{s.label}</span>
          ))}
        </div>
      ) : null}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={caption} onMouseLeave={() => setTip(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? 'var(--dj-axis)' : 'var(--dj-grid)'} strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--dj-text-muted)" style={{ fontVariantNumeric: 'tabular-nums' }}>{compactTl(t)}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cx = pad.l + band * i + band / 2;
          const groupW = series.length * (barW + 2) - 2;
          return (
            <g key={r.x}>
              {series.map((s, j) => {
                const v = r.values[s.key];
                if (v === null || v === undefined) {
                  return <text key={s.key} x={cx} y={y(0) - 6} textAnchor="middle" fontSize={10} fill="var(--dj-text-muted)">{j === 0 ? 'eksik' : ''}</text>;
                }
                const x = cx - groupW / 2 + j * (barW + 2);
                const y0 = y(Math.max(v, 0));
                const h = Math.max(1, Math.abs(y(v) - y(0)));
                const rr = Math.min(4, h, barW / 2);
                const d = v >= 0
                  ? `M${x},${y0 + h} V${y0 + rr} Q${x},${y0} ${x + rr},${y0} H${x + barW - rr} Q${x + barW},${y0} ${x + barW},${y0 + rr} V${y0 + h} Z`
                  : `M${x},${y(0)} V${y(0) + h - rr} Q${x},${y(0) + h} ${x + rr},${y(0) + h} H${x + barW - rr} Q${x + barW},${y(0) + h} ${x + barW},${y(0) + h - rr} V${y(0)} Z`;
                return (
                  <path
                    key={s.key}
                    d={d}
                    fill={s.color}
                    onMouseEnter={() => setTip({ x: ((x + barW / 2) / W) * 100, y: (Math.min(y(v), y(0)) / H) * 100, text: `${xLabel(r.x)} · ${s.label}: ${tl(v)}` })}
                  >
                    <title>{`${xLabel(r.x)} · ${s.label}: ${tl(v)}`}</title>
                  </path>
                );
              })}
              <text x={cx} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--dj-text-secondary)">{xLabel(r.x)}</text>
            </g>
          );
        })}
      </svg>
      {tip ? <div className="dj-tip" style={{ left: `${tip.x}%`, top: `${tip.y}%` }}>{tip.text}</div> : null}
      <figcaption className="visually-hidden">{caption}</figcaption>
    </figure>
  );
}

export const monthLabel = (m: string) => monthShort(m);

/** Tek serili yatay çubuklar (faaliyet dağılımı gibi). Tıklama yalnız izinli görünümü değiştirir. */
export function HBarList({ items, onSelect, selected }: { items: { id: string | null; label: string; value: number }[]; onSelect?: (id: string | null) => void; selected?: string | null }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  return (
    <div className="dj-hbar">
      {items.map((i) => {
        const content = (
          <>
            <span style={{ fontWeight: selected === i.id ? 700 : undefined }}>{i.label}</span>
            <span style={{ display: 'block' }}>
              <span className="bar" style={{ display: 'block', width: `${(Math.abs(i.value) / max) * 100}%` }} />
            </span>
            <span className="num">{tl(i.value)}</span>
          </>
        );
        return onSelect && i.id ? (
          <button key={i.id} type="button" className="dj-hbar-row" onClick={() => onSelect(selected === i.id ? null : i.id)} aria-pressed={selected === i.id} aria-label={`${i.label}: ${tl(i.value)}. Bu faaliyete göre filtrele`}>
            {content}
          </button>
        ) : (
          <div key={i.id ?? 'x'} className="dj-hbar-row">{content}</div>
        );
      })}
    </div>
  );
}
