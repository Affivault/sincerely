import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Avatar } from '../shared/Avatar';

export interface LaunchMomentProps {
  open: boolean;
  mode: 'now' | 'scheduled';
  campaignName: string;
  recipients: { id: string; name: string; email: string }[]; // up to 12 shown
  total: number; // all recipients
  emailsPerPerson: number;
  firstSendLabel: string; // already formatted by the caller
  fromLabel: string; // e.g. "alex@affivault.com" or "3 mailboxes"
  onOpenCampaign: () => void;
  onBackToCampaigns: () => void;
}

/* Timings (ms). Faces settle one by one; the checks start once the last
   face has landed; the headline and lines follow as the checks begin. */
const FACE_START = 80;
const FACE_STAGGER = 70;
const FACE_DURATION = 420;
const MAX_SHOWN_DESKTOP = 12;
const MAX_SHOWN_MOBILE = 8;
const CHECK_STAGGER_MAX = 60;
const CHECK_STAGGER_MIN = 40;

const MOBILE_QUERY = '(max-width: 639px)';
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false;
}

function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => matches(MOBILE_QUERY));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return mobile;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function delayStyle(ms: number): CSSProperties {
  return { '--bld-delay': `${ms}ms` } as CSSProperties;
}

export function LaunchMoment({
  open,
  mode,
  campaignName,
  recipients,
  total,
  emailsPerPerson,
  firstSendLabel,
  fromLabel,
  onOpenCampaign,
  onBackToCampaigns,
}: LaunchMomentProps) {
  const headingId = useId();
  const bodyId = useId();
  const primaryRef = useRef<HTMLButtonElement>(null);
  const secondaryRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef(onBackToCampaigns);
  backRef.current = onBackToCampaigns;

  const isMobile = useIsMobile();
  // Read once per opening: a user who flips the setting mid-moment gets it next time.
  const reduceMotion = useMemo(() => (open ? matches(REDUCED_QUERY) : false), [open]);

  // Focus the primary action, restore focus on close, lock page scroll.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    primaryRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);

  // Esc leaves; Tab cycles between the two buttons only.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        backRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const first = primaryRef.current;
      const last = secondaryRef.current;
      if (!first || !last) return;
      const active = document.activeElement;
      e.preventDefault();
      if (e.shiftKey) {
        (active === first ? last : first).focus();
      } else {
        (active === last ? first : last).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const maxShown = isMobile ? MAX_SHOWN_MOBILE : MAX_SHOWN_DESKTOP;
  const shown = recipients.slice(0, Math.min(maxShown, Math.max(total, 0) || recipients.length));
  const more = Math.max(0, total - shown.length);
  const items = shown.length + (more > 0 ? 1 : 0);

  const facesEnd = FACE_START + Math.max(items - 1, 0) * FACE_STAGGER + FACE_DURATION;
  const checkStagger = shown.length <= 6 ? CHECK_STAGGER_MAX : CHECK_STAGGER_MIN;
  const textStart = facesEnd + 60;

  // With reduced motion no bld-* animation classes are applied at all: the
  // final state is simply the resting state. The CSS block covers the case
  // where the OS setting changes after mount.
  const anim = (cls: string) => (reduceMotion ? '' : cls);

  const avatarSize = isMobile ? 'lg' : 'xl';
  // Barely overlapping: each face stays readable, the bg-app ring separates them.
  const overlap = '-ml-1';
  const badgeSize = isMobile ? 'h-4 w-4' : 'h-5 w-5';

  const people = `${total} ${plural(total, 'person', 'people')}`;
  const headline = mode === 'now' ? 'On its way.' : 'Scheduled.';
  const line =
    mode === 'now'
      ? `${people} ${plural(total, 'gets', 'get')} their first email ${firstSendLabel}, from ${fromLabel}.`
      : `Starts ${firstSendLabel}. ${people}, ${emailsPerPerson} ${plural(emailsPerPerson, 'email', 'emails')} each, from ${fromLabel}.`;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      aria-describedby={bodyId}
      className="fixed inset-0 z-[70] overflow-y-auto overflow-x-hidden bg-app"
    >
      <div className="flex min-h-full items-center justify-center px-6 py-16">
        <div className="w-full max-w-[34rem]">
          {/* Faces. Decorative: the sentence below says everything it says. */}
          <div aria-hidden="true" className="relative mb-8 inline-flex items-center sm:mb-10">
            <span
              className={`pointer-events-none absolute -inset-x-3 -inset-y-3 rounded-full ${anim('bld-ring')}`}
              style={delayStyle(facesEnd)}
            />
            {shown.map((p, i) => (
              <span
                key={p.id}
                className={`relative inline-flex rounded-full ${i === 0 ? '' : overlap} ${anim('bld-face')}`}
                style={{
                  ...delayStyle(FACE_START + i * FACE_STAGGER),
                  boxShadow: '0 0 0 3px var(--bg-app)',
                }}
              >
                <Avatar name={p.name} email={p.email} size={avatarSize} />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 inline-flex items-center justify-center rounded-full bg-emerald-600 ${badgeSize} ${anim('bld-badge')}`}
                  style={{
                    ...delayStyle(facesEnd + i * checkStagger),
                    boxShadow: '0 0 0 2px var(--bg-app)',
                  }}
                >
                  <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none">
                    <path
                      d="M2.5 6.3 4.9 8.6 9.5 3.6"
                      pathLength={1}
                      stroke="#fff"
                      strokeWidth={1.6}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={anim('bld-check')}
                    />
                  </svg>
                </span>
              </span>
            ))}
            {more > 0 && (
              <span
                className={`relative inline-flex ${overlap} ${anim('bld-face')}`}
                style={{
                  ...delayStyle(FACE_START + shown.length * FACE_STAGGER),
                  boxShadow: '0 0 0 3px var(--bg-app)',
                  borderRadius: '9999px',
                }}
              >
                <span
                  className={`tabular inline-flex items-center justify-center rounded-full bg-muted font-semibold text-secondary ${
                    isMobile ? 'h-9 min-w-9 px-2 text-body' : 'h-12 min-w-12 px-3 text-heading'
                  }`}
                >
                  +{more}
                </span>
              </span>
            )}
          </div>

          <h1
            id={headingId}
            className={`text-[32px] font-semibold leading-10 tracking-[-0.02em] text-primary sm:text-[40px] sm:leading-[48px] ${anim('bld-rise')}`}
            style={delayStyle(textStart)}
          >
            {headline}
            <span className="sr-only"> {campaignName}</span>
          </h1>

          <div id={bodyId}>
            <p
              className={`tabular mt-4 text-lead text-primary ${anim('bld-rise')}`}
              style={delayStyle(textStart + 80)}
            >
              {line}
            </p>
            <p
              className={`mt-3 text-copy text-secondary ${anim('bld-rise')}`}
              style={delayStyle(textStart + 160)}
            >
              Replies land in your Inbox. Anyone who replies stops getting follow-ups.
            </p>
          </div>

          <div
            className={`mt-8 flex flex-wrap items-center gap-x-2 gap-y-2 ${anim('bld-rise')}`}
            style={delayStyle(textStart + 240)}
          >
            <button
              ref={primaryRef}
              type="button"
              onClick={onOpenCampaign}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--indigo)] px-5 text-copy font-medium text-white transition-colors duration-150 hover:bg-[var(--indigo-hover)]"
            >
              Open campaign
            </button>
            <button
              ref={secondaryRef}
              type="button"
              onClick={onBackToCampaigns}
              className="inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-copy font-medium text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary"
            >
              Back to campaigns
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
