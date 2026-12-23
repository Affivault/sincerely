/* ═══════════════════════════════════════════════════════════════════════
   What a calendar needs to be a calendar.

   The old one drew a week as seven tall boxes with chips stacked inside
   them, which is a month view with more air. It could not show when
   anything started, how long it ran, or that two things clashed - and those
   three facts are most of what a calendar is for. A 9am standup and a
   two-hour workshop looked identical.

   So the geometry lives here: resolving how long something runs, turning a
   time into a position, and working out what to do when things overlap.
   Pure functions, because this is the part worth testing and the part that
   is invisible until it is wrong.
   ═══════════════════════════════════════════════════════════════════════ */

export type EventLocationKind = 'video' | 'phone' | 'in_person' | 'other';

export const EVENT_LOCATION_KINDS: { id: EventLocationKind; label: string; hint: string }[] = [
  { id: 'video',     label: 'Video call', hint: 'A link, added to the invite.' },
  { id: 'phone',     label: 'Phone',      hint: 'You call them, or they call you.' },
  { id: 'in_person', label: 'In person',  hint: 'An address on the invite.' },
  { id: 'other',     label: 'Something else', hint: 'Anything that is none of the above.' },
];

/** 'no_show' arrived with migration 096: it happened on the calendar, they did not. */
export type CalendarEventStatus = 'confirmed' | 'tentative' | 'cancelled' | 'no_show';

/** A kind of meeting: its name, its colour, and how long it usually runs. */
export interface CalendarEventType {
  id: string;
  user_id: string;
  name: string;
  colour: string;
  duration_minutes: number;
  location_kind: EventLocationKind;
  is_default: boolean;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateEventTypeInput {
  name: string;
  colour?: string;
  duration_minutes?: number;
  location_kind?: EventLocationKind;
  is_default?: boolean;
}

/**
 * The palette offered when somebody makes a new kind of meeting.
 *
 * Picked to stay distinguishable side by side and to hold up on both a
 * light and a dark grid - a calendar is read at a glance and by colour, so
 * two greens that differ only in saturation are worse than useless.
 */
/*
 * The brand's own tones (2026-12): deep enough that white event titles stay
 * readable on them, and quiet enough to sit in a near-black and paper app.
 * Events saved with an older bright colour keep it.
 */
export const EVENT_COLOURS: { hex: string; name: string }[] = [
  { hex: '#2F48B8', name: 'Pen' },
  { hex: '#3C5560', name: 'Stone' },
  { hex: '#4F6B5C', name: 'Sage' },
  { hex: '#7A6A3F', name: 'Ochre' },
  { hex: '#9A5748', name: 'Rust' },
  { hex: '#8A5A44', name: 'Clay' },
  { hex: '#6B3F62', name: 'Plum' },
  { hex: '#5F5F5A', name: 'Graphite' },
];

export const DEFAULT_EVENT_COLOUR = '#2F48B8';

/** When no type and no explicit end say otherwise. */
export const DEFAULT_EVENT_MINUTES = 30;

/** Only these are real colours as far as the database is concerned. */
export function isHexColour(value: unknown): boolean {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * Why these two times are not a meeting, or null.
 *
 * MEASURED BEFORE THIS LANDED: NOTHING CHECKED THIS. Neither createEvent
 * nor updateEvent looked at the pair, so an end before its start was stored
 * exactly as sent - and the calendar then hid the damage, because
 * `resolveEnd` below ignores an end that is not after the start and quietly
 * falls back to the type's usual length. The grid drew a tidy 30-minute
 * block over a row that said something else entirely, and the agenda, an
 * export and every other reader saw the real value.
 *
 * An unparseable date was worse than unchecked: it reached Postgres, which
 * refused it in its own words, so "next tuesday" came back as a 500 and
 * read to the caller as the server having fallen over.
 *
 * Shared rather than written on the server alone so the form can say it
 * before the round trip, in the same words the server would use. Two copies
 * of this rule would agree right up until one of them was edited.
 */
export function eventTimeProblem(startRaw: unknown, endRaw: unknown): string | null {
  const start = new Date(String(startRaw));
  if (Number.isNaN(start.getTime())) return 'The start time is not a date.';

  // No end at all is entirely normal: most rows have none, and the length is
  // derived from the kind of meeting.
  if (endRaw === null || endRaw === undefined || endRaw === '') return null;

  const end = new Date(String(endRaw));
  if (Number.isNaN(end.getTime())) return 'The end time is not a date.';
  /*
   * Equal is refused as well as backwards. A meeting of zero length draws as
   * nothing, cannot be clicked, and is not a thing anybody meant.
   */
  if (end.getTime() <= start.getTime()) return 'A meeting has to end after it starts.';
  return null;
}

/* ── Geometry ─────────────────────────────────────────────────────── */

/** The shape the grid needs from an event, whatever else it carries. */
export interface TimedEvent {
  id: string;
  starts_at: string;
  ends_at?: string | null;
  all_day?: boolean;
  colour?: string | null;
  status?: CalendarEventStatus | string | null;
  event_type_id?: string | null;
}

/**
 * When something actually finishes.
 *
 * `ends_at` is nullable and plenty of existing rows have nothing in it, so
 * an end has to be derived rather than assumed present. The type's usual
 * length first, because that is what somebody agreed to; half an hour only
 * when there is nothing better. Never earlier than the start.
 */
export function resolveEnd(
  event: TimedEvent,
  typeMinutes?: number | null,
): Date {
  const start = new Date(event.starts_at);
  if (event.ends_at) {
    const end = new Date(event.ends_at);
    if (!Number.isNaN(end.getTime()) && end.getTime() > start.getTime()) return end;
  }
  const minutes = typeMinutes && typeMinutes > 0 ? typeMinutes : DEFAULT_EVENT_MINUTES;
  return new Date(start.getTime() + minutes * 60_000);
}

/** How long it runs, in minutes, floored at a clickable minimum. */
export function durationMinutes(event: TimedEvent, typeMinutes?: number | null): number {
  const start = new Date(event.starts_at).getTime();
  const end = resolveEnd(event, typeMinutes).getTime();
  return Math.max(1, Math.round((end - start) / 60_000));
}

/** Minutes since midnight local time. The grid's y axis. */
export function minutesIntoDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/**
 * One event's place on a day column, as fractions.
 *
 * Returned as 0..1 rather than pixels so the same numbers drive a 600px
 * column and a 1200px one, and nothing has to know the row height.
 */
export interface Placement<T> {
  event: T;
  /** Distance from the top of the day, 0..1. */
  top: number;
  /** Height as a fraction of the day, 0..1. */
  height: number;
  /** Horizontal offset within the column, 0..1. */
  left: number;
  /** Width as a fraction of the column, 0..1. */
  width: number;
  /** How many events this one clashes with. Drives the "3 more" affordance. */
  clashes: number;
}

const DAY_MINUTES = 24 * 60;

/**
 * Lay out a day's events so overlapping ones sit side by side.
 *
 * The algorithm every calendar uses and none of them explain. Sort by start.
 * Walk the list building a cluster of things that overlap each other, even
 * transitively - A overlaps B, B overlaps C, so all three share the width
 * even if A and C do not touch. Within a cluster, drop each event into the
 * leftmost column whose last event has already finished. The cluster's width
 * is the number of columns it needed.
 *
 * The transitive part is what naive versions get wrong: computing width
 * per-pair leaves two events claiming the same half of the column and drawn
 * on top of each other, which looks exactly like a rendering bug.
 *
 * `dayStart` is passed in rather than derived so an event running past
 * midnight is clipped to the day being drawn instead of overflowing it.
 */
export function layoutDay<T extends TimedEvent>(
  events: T[],
  dayStart: Date,
  typeMinutesFor?: (event: T) => number | null | undefined,
): Placement<T>[] {
  const dayBegin = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate()).getTime();
  const dayEnd = dayBegin + DAY_MINUTES * 60_000;

  const spans = events
    .filter((e) => !e.all_day)
    .map((e) => {
      const start = new Date(e.starts_at).getTime();
      const end = resolveEnd(e, typeMinutesFor?.(e)).getTime();
      return { event: e, start, end };
    })
    .filter((s) => Number.isFinite(s.start) && s.end > dayBegin && s.start < dayEnd)
    .map((s) => ({
      ...s,
      // Clipped, so a meeting that began yesterday evening draws from the
      // top of today rather than at a negative offset.
      start: Math.max(s.start, dayBegin),
      end: Math.min(s.end, dayEnd),
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const out: Placement<T>[] = [];

  let cluster: typeof spans = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    if (cluster.length === 0) return;

    // Greedy column packing within the cluster.
    const columns: number[] = [];       // end time of the last event in each column
    const assigned = new Map<number, number>();  // index in cluster -> column

    cluster.forEach((span, i) => {
      let col = columns.findIndex((endsAt) => endsAt <= span.start);
      if (col === -1) { columns.push(span.end); col = columns.length - 1; }
      else columns[col] = span.end;
      assigned.set(i, col);
    });

    const width = columns.length;
    cluster.forEach((span, i) => {
      const col = assigned.get(i)!;
      const startMin = (span.start - dayBegin) / 60_000;
      const endMin = (span.end - dayBegin) / 60_000;
      out.push({
        event: span.event,
        top: startMin / DAY_MINUTES,
        height: Math.max(endMin - startMin, 15) / DAY_MINUTES,
        left: col / width,
        width: 1 / width,
        clashes: width - 1,
      });
    });

    cluster = [];
    clusterEnd = -Infinity;
  };

  for (const span of spans) {
    // A gap means the previous cluster is closed: nothing after this point
    // can overlap anything in it.
    if (span.start >= clusterEnd && cluster.length > 0) flush();
    cluster.push(span);
    clusterEnd = Math.max(clusterEnd, span.end);
  }
  flush();

  return out;
}

/** The all-day events for a given day, which sit above the grid. */
export function allDayEvents<T extends TimedEvent>(events: T[], day: Date): T[] {
  const begin = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const end = begin + DAY_MINUTES * 60_000;
  return events.filter((e) => {
    if (!e.all_day) return false;
    const at = new Date(e.starts_at).getTime();
    return at >= begin && at < end;
  });
}

/**
 * Snap a click to the nearest bookable minute.
 *
 * Clicking the grid used to book at 9am whatever row you hit, which meant
 * the calendar was only ever an inbox for meetings made elsewhere.
 */
export function snapMinutes(minutes: number, step = 15): number {
  const snapped = Math.round(minutes / step) * step;
  return Math.max(0, Math.min(DAY_MINUTES - step, snapped));
}

/** A time as "9:00 am" / "14:30", following the viewer's locale. */
export function clockLabel(date: Date, locale?: string): string {
  return date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** "45m", "1h", "1h 30m" — how long a thing runs, said briefly. */
export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}
