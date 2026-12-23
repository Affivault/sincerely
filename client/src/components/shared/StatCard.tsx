import { type LucideIcon, ArrowUp, ArrowDown } from 'lucide-react';
import { cn } from '../../lib/utils';

interface StatCardProps {
  label: string;
  value: string | number;
  /** Secondary metric or unit eg "of 1,200" or "%" */
  hint?: string;
  /** Trend delta as percentage (positive or negative) */
  delta?: number;
  /** Inverted means "negative is good" eg bounce rate */
  deltaInverted?: boolean;
  icon?: LucideIcon;
  /** Accent colour for the small icon (kept restrained) */
  accent?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'violet' | 'cyan' | 'blue' | 'slate';
  /** The trend behind the number, drawn as a small area line under it. */
  sparkline?: number[];
  className?: string;
  onClick?: () => void;
  /** A cell in a .fact-strip ledger rather than a card of its own. */
  inStrip?: boolean;
}

/* Restrained single-tone accents — used only for the small icon */
const ACCENT_HEX: Record<string, string> = {
  indigo: 'var(--c-indigo)', violet: 'var(--c-violet)', cyan: 'var(--c-cyan)', blue: 'var(--c-blue)',
  emerald: 'var(--c-emerald)', amber: 'var(--c-amber)', rose: 'var(--c-rose)', slate: 'var(--text-tertiary)',
};

/**
 * Calm stat tile — icon + sentence-case label + big number + optional trend.
 * Matches the dashboard KPI language: no uppercase microtext, no sparkline,
 * no hover spotlight. Hierarchy and whitespace carry it.
 */
export function StatCard({
  label,
  value,
  hint,
  delta,
  deltaInverted = false,
  icon: Icon,
  accent = 'indigo',
  className,
  onClick,
  inStrip,
  sparkline,
}: StatCardProps) {
  const color = ACCENT_HEX[accent] ?? ACCENT_HEX.indigo;
  const deltaGood = delta != null ? (deltaInverted ? delta < 0 : delta > 0) : null;
  const flat = delta != null && Math.abs(delta) < 0.05;

  return (
    <div
      onClick={onClick}
      // A clickable card must be reachable and operable from the keyboard.
      {...(onClick ? {
        role: 'button' as const,
        tabIndex: 0,
        onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
        },
      } : {})}
      className={cn(inStrip ? 'px-5 py-4' : 'panel p-4', onClick && (inStrip ? 'cursor-pointer hover:bg-[var(--bg-muted)]' : 'panel-hover cursor-pointer'), className)}
    >
      {/* Wraps: on a phone the delta chip drops below rather than cutting
          the label to "Click ra...". */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--text-tertiary)]">
        {Icon && (
          <span
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md"
            style={{ color, background: `color-mix(in srgb, ${color} 12%, transparent)` }}
          >
            <Icon className="h-3.5 w-3.5" strokeWidth={2} />
          </span>
        )}
        <span className="min-w-0 text-body font-medium truncate">{label}</span>
        {delta != null && (
          <span className={cn(
            'ml-auto flex items-center gap-0.5 h-5 px-1.5 rounded-full text-micro font-semibold tabular flex-shrink-0 ring-1 ring-inset',
            flat ? 'text-[var(--text-tertiary)] bg-[var(--bg-elevated)] ring-[var(--border-subtle)]' : deltaGood ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/[0.12] ring-emerald-600/20' : 'text-rose-700 dark:text-rose-300 bg-rose-500/[0.12] ring-rose-600/20'
          )}>
            {!flat && (delta > 0
              ? <ArrowUp aria-hidden className="h-3 w-3" strokeWidth={2.5} />
              : <ArrowDown aria-hidden className="h-3 w-3" strokeWidth={2.5} />)}
            {!flat && <span className="sr-only">{delta > 0 ? 'Up' : 'Down'}</span>}
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
      </div>

      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="text-hero font-semibold text-[var(--text-primary)] tabular leading-none tracking-[-0.03em]">
          {value}
        </div>
        {sparkline && sparkline.length > 1 && <Spark values={sparkline} color={color} />}
      </div>
      {hint && <div className="mt-2 text-body text-[var(--text-tertiary)] truncate">{hint}</div>}
    </div>
  );
}

/* A 72x24 area line of the recent trend: shape only, no axes. */
function Spark({ values, color }: { values: number[]; color: string }) {
  const w = 72, h = 24;
  const max = Math.max(...values), min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [ (i / (values.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4) ]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const id = `spark-${Math.round(values.reduce((a, b) => a + b, 0) * 1000) % 100000}-${values.length}`;
  return (
    <svg aria-hidden width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="flex-shrink-0 overflow-visible">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.22" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
