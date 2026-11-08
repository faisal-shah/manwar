import type { CalEvent } from '../../calendar/types';
import { inWindow } from '../../core/sleep';
import type { ReminderDismissal, Settings } from '../../data/types';
import { hash53 } from '../../lib/hash';
import { dayLong, diffDays, formatTime, monthShort, toISODate, type TimeFormat } from '../../lib/date';

/*
 * Calendar reminders on the wall, pure (features/reminders/state.ts applies
 * them; tests/unit/reminders.test.ts).
 */

/** A reminder up on the wall: its event, and when the event's latest reminder came up. */
export interface Due {
  ev: CalEvent;
  at: number;
}

/**
 * A reminder nobody dismissed stays this long after it came up, then drops
 * off (inside the six weeks back the calendar fetches, so its event is
 * still there to show; dismissals older than this are pruned).
 */
export const REMINDER_KEPT_MS = 28 * 86_400_000;

/** The dismissal document of an event occurrence (`dismissedReminders`). */
export const dismissalId = (eventKey: string): string => hash53(eventKey);

/** One reminder of one event: a later reminder of the same event is another, announced again. */
export const dueKey = (d: Due): string => `${d.ev.key}@${d.at}`;

/**
 * The reminders up at `now`: each event whose latest popup reminder came up
 * by `now`, no earlier than `since` (when the wall began showing them; none
 * before that is stamped) or REMINDER_KEPT_MS ago, and later than its
 * dismissal's `upTo`. The event being over does not end it. Newest first.
 */
export function dueReminders(
  events: readonly CalEvent[],
  now: number,
  since: number | undefined,
  dismissed: readonly ReminderDismissal[],
): Due[] {
  if (since === undefined) return [];
  const from = Math.max(since, now - REMINDER_KEPT_MS);
  const upTo = new Map(dismissed.map((d) => [d.eventKey, d.upTo]));
  const out: Due[] = [];
  for (const ev of events) {
    let at = -Infinity;
    for (const m of ev.alerts) {
      const t = ev.start.getTime() - m * 60_000;
      if (t <= now && t > at) at = t;
    }
    if (at >= from && at > (upTo.get(ev.key) ?? -Infinity)) out.push({ ev, at });
  }
  return out.sort((a, b) => b.at - a.at || a.ev.start.getTime() - b.ev.start.getTime() || a.ev.title.localeCompare(b.ev.title));
}

/** The documents that dismiss `due` (each written whole: every field follows from the reminder). */
export function dismissalsOf(due: readonly Due[], at: number): ReminderDismissal[] {
  return due.map((d) => ({ id: dismissalId(d.ev.key), eventKey: d.ev.key, upTo: d.at, dismissedAt: at }));
}

/** Dismissals no reminder still up could need (older than REMINDER_KEPT_MS). */
export function staleDismissals(dismissed: readonly ReminderDismissal[], now: number): string[] {
  return dismissed.filter((d) => d.upTo < now - REMINDER_KEPT_MS).map((d) => d.id);
}

/**
 * The household's quiet hours: its night window, and its sleep window. A
 * reminder that comes up in them shows without a sound and does not wake
 * the screen; it is announced when they end.
 */
export const quietAt = (s: Pick<Settings, 'night' | 'sleep'>, minutes: number): boolean =>
  inWindow(s.night, minutes) || inWindow(s.sleep, minutes);

/** "today at 2:30 PM", "tomorrow", "yesterday at 4 PM", "on Monday at 9 AM", "on Nov 20". */
export function whenText(ev: CalEvent, now: Date, fmt: TimeFormat): string {
  // An all-day event running today (begun on an earlier day) is today's.
  const running = ev.allDay && ev.start <= now && ev.end > now;
  const off = running ? 0 : diffDays(toISODate(now), toISODate(ev.start));
  const d = ev.start;
  const day =
    off === 0
      ? 'today'
      : off === 1
        ? 'tomorrow'
        : off === -1
          ? 'yesterday'
          : off > 1 && off < 7
            ? `on ${dayLong(d.getDay())}`
            : `on ${monthShort(d.getMonth())} ${d.getDate()}`;
  return ev.allDay ? day : `${day} at ${formatTime(d, fmt)}`;
}

/** "in 25 min", "in 1 hr 5 min", "now" (a timed event under way); null otherwise. */
export function soonText(ev: CalEvent, now: number): string | null {
  if (ev.allDay) return null;
  const start = ev.start.getTime();
  if (start <= now) return ev.end.getTime() > now ? 'now' : null;
  const min = Math.ceil((start - now) / 60_000);
  if (min >= 12 * 60) return null;
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  return `in ${h} hr${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** What the wall says aloud for reminders announced together: "Reminder: Dentist, today at 2:30 PM." */
export function speechFor(due: readonly Due[], now: Date, fmt: TimeFormat): string {
  const items = due.map((d) => `${d.ev.title}, ${whenText(d.ev, now, fmt)}.`);
  return `${due.length === 1 ? 'Reminder' : 'Reminders'}: ${items.join(' ')}`;
}
