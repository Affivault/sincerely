import { cn } from '../../lib/utils';

interface AvatarProps {
  /** Display name — used for initials + colour seed */
  name?: string | null;
  /** Optional email — fallback if name is missing */
  email?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
  /** Force specific tone classes instead of deriving them from the name */
  gradient?: string;
}

const sizeMap = {
  xs: 'h-4 w-4 text-micro',
  sm: 'h-5 w-5 text-micro',
  md: 'h-7 w-7 text-micro',
  lg: 'h-9 w-9 text-body',
  xl: 'h-12 w-12 text-heading',
};

/*
 * Eight stable pigments, each a soft two-step gradient with white initials
 * and a hairline of light on top. The pale discs made every person in a
 * list look the same at a glance; these tell Maud from Tomas before the name
 * is read, and still sit together as one set (no rainbow neons).
 */
const TONES = [
  'bg-gradient-to-br from-indigo-400 to-indigo-600 text-white',
  'bg-gradient-to-br from-emerald-400 to-emerald-600 text-white',
  'bg-gradient-to-br from-amber-400 to-orange-500 text-white',
  'bg-gradient-to-br from-violet-400 to-violet-600 text-white',
  'bg-gradient-to-br from-sky-400 to-sky-600 text-white',
  'bg-gradient-to-br from-rose-400 to-rose-600 text-white',
  'bg-gradient-to-br from-teal-400 to-cyan-600 text-white',
  'bg-gradient-to-br from-slate-400 to-slate-600 text-white',
];

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function initials(name?: string | null, email?: string | null): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }
  if (email) return email.slice(0, 2).toUpperCase();
  return '··';
}

export function Avatar({ name, email, size = 'md', className, gradient }: AvatarProps) {
  const seed = (name || email || '?').toLowerCase();
  const tone = gradient || TONES[hashCode(seed) % TONES.length];

  return (
    <span
      className={cn(
        'inline-flex items-center justify-center rounded-full font-semibold flex-shrink-0 tracking-[0.01em] shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_0_0_1px_rgba(16,18,24,0.06)]',
        tone,
        sizeMap[size],
        className
      )}
      aria-label={name || email || ''}
    >
      {initials(name, email)}
    </span>
  );
}
