/*
 * PROTOTYPE ONLY - a floating bar that flips a page between layout variants
 * via ?variant=. Never merge to main: it exists to pick a design, then goes.
 * Shows in dev, or on any build when the URL already carries ?variant=.
 */
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface ProtoVariant { key: string; name: string }

export function PrototypeSwitcher({ variants }: { variants: ProtoVariant[] }) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const current = (params.get('variant') || variants[0].key).toUpperCase();
  const idx = Math.max(0, variants.findIndex((v) => v.key === current));
  const visible = import.meta.env.DEV || params.has('variant');

  const go = (step: number) => {
    const next = variants[(idx + step + variants.length) % variants.length];
    const p = new URLSearchParams(location.search);
    p.set('variant', next.key);
    navigate({ pathname: location.pathname, search: p.toString() }, { replace: true, state: location.state });
  };

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!visible) return null;
  const v = variants[idx];
  return (
    <div className="fixed bottom-5 left-1/2 z-[100] -translate-x-1/2 flex items-center gap-1 rounded-full bg-black px-1.5 py-1.5 text-white shadow-[0_8px_30px_rgba(0,0,0,0.35)] ring-1 ring-white/10" data-prototype-switcher>
      <button type="button" onClick={() => go(-1)} aria-label="Previous variant" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15">
        <ChevronLeft className="h-4 w-4" />
      </button>
      <span className="min-w-[13rem] px-2 text-center text-[13px] font-medium tabular-nums">
        <span className="mr-1.5 rounded bg-white/15 px-1.5 py-px font-semibold">{v.key}</span>{v.name}
        <span className="ml-2 text-white/50">{idx + 1}/{variants.length}</span>
      </span>
      <button type="button" onClick={() => go(1)} aria-label="Next variant" className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15">
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
