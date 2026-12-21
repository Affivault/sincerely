import { cn } from '../../lib/utils';
import { PERSON_TONE_CLASS, toneFor } from '../../lib/personTone';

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
  // One of six soft person tones, picked by name so a person keeps theirs.
  const tone = gradient || PERSON_TONE_CLASS[toneFor(name || email)];

  return (
    <span
      className={cn(
        'inline-flex items-center justify-center rounded-full font-semibold flex-shrink-0 tracking-[0.01em] shadow-[inset_0_0_0_1px_rgba(11,11,13,0.05)]',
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
