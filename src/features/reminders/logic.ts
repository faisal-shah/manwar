import type { CalEvent } from '../../calendar/types';
import { inWindow } from '../../core/sleep';
import type { Reminder, Settings } from '../../data/types';
import { hash53 } from '../../lib/hash';
import {
  addDays,
  dateAt,
  dayLong,
  diffDays,
  formatTime,
  minutesToHHMM,
  monthShort,
  toISODate,
  type TimeFormat,
} from '../../lib/date';

/*
 * Calendar reminders on the wall, pure (features/reminders/state.ts applies
 * them; tests/unit/reminders.test.ts). A reminder comes up when its time
 * passes: the wall writes it down then (`cameUp`), and the card shows what
 * was written down (`remindersUp`). Working it out from the events alone
 * would bring back every past reminder an edit moved (a series given a
 * reminder, or a later time, for all its events). A wall that looks late
 * (an event the polling brought after its reminder's time, a wall that was
 * off or offline) writes down only reminders of events unchanged since
 * their time, as Google itself would have shown them then.
 */

/** An undismissed reminder stays up this long after it came up, then drops off; older ones are pruned. */
export const REMINDER_KEPT_MS = 28 * 86_400_000;

/**
 * How far before its last look a wall looks again: the calendar is fetched
 * every few minutes, so an event added just before its reminder reaches the
 * wall after the reminder's time.
 */
export const NOTICE_GRACE_MS = 15 * 60_000;

/** Only reminders that came up this recently are announced; an older one up (a tablet that was off, a new one) shows silently. */
export const ANNOUNCE_WITHIN_MS = 12 * 3_600_000;

export const reminderId = (eventKey: string, at: number): string => hash53(`${eventKey}@${at}`);

/**
 * When each of the event's reminders comes up. A timed event's: its
 * minutes before the start. An all-day event's: on the wall clock, whole
 * days before its first day at a time of day (900 minutes is the day
 * before at 9 AM), so a clock change in between does not move it.
 */
export function alertTimes(ev: CalEvent): number[] {
  if (!ev.allDay) return ev.alerts.map((m) => ev.start.getTime() - m * 60_000);
  const first = toISODate(ev.start);
  return ev.alerts.map((m) => {
    const days = Math.max(0, Math.ceil(m / 1440));
    return dateAt(addDays(first, -days), minutesToHHMM(days * 1440 - m)).getTime();
  });
}

/**
 * The reminders of `events` that came up in (from, to], to write down: each
 * whose time is in it, of an event that has not changed since that time
 * (an edit that moved a reminder into the past brings it up nowhere).
 */
export function cameUp(events: readonly CalEvent[], from: number, to: number): Reminder[] {
  const out: Reminder[] = [];
  for (const ev of events)
    for (const at of alertTimes(ev))
      if (at > from && at <= to && (ev.updated ?? 0) <= at) out.push({ id: reminderId(ev.key, at), eventKey: ev.key, at });
  return out;
}

/** A row of the wall's card: an event occurrence, shown by its latest reminder up. */
export interface Up {
  /** The latest reminder's id: announced and woken for once. */
  id: string;
  ev: CalEvent;
  at: number;
  /** Every undismissed reminder of the row, which Dismiss dismisses together. */
  ids: string[];
}

/**
 * The rows up at `now`: undismissed reminders no older than
 * REMINDER_KEPT_MS whose event is on the wall with that reminder still
 * (one deleted, on a calendar hidden, or moved, or its reminder changed,
 * since: a wall that wrote it from out-of-date events, offline, is
 * overruled by the events as they are), one row per occurrence with its
 * latest reminder. Newest first.
 */
export function remindersUp(reminders: readonly Reminder[], events: readonly CalEvent[], now: number): Up[] {
  const byKey = new Map(events.map((e) => [e.key, e]));
  const times = new Map<string, number[]>();
  const rows = new Map<string, Up>();
  for (const r of reminders) {
    if (r.dismissedAt !== undefined || r.at > now || r.at < now - REMINDER_KEPT_MS) continue;
    const ev = byKey.get(r.eventKey);
    if (!ev) continue;
    if (!times.has(ev.key)) times.set(ev.key, alertTimes(ev));
    if (!times.get(ev.key)!.includes(r.at)) continue;
    const row = rows.get(ev.key);
    if (!row) rows.set(ev.key, { id: r.id, ev, at: r.at, ids: [r.id] });
    else {
      row.ids.push(r.id);
      if (r.at > row.at) Object.assign(row, { id: r.id, at: r.at });
    }
  }
  return [...rows.values()].sort(
    (a, b) => b.at - a.at || a.ev.start.getTime() - b.ev.start.getTime() || a.ev.title.localeCompare(b.ev.title),
  );
}

/** Reminders past REMINDER_KEPT_MS, which nothing shows any more: removed. */
export function staleReminders(reminders: readonly Reminder[], now: number): string[] {
  return reminders.filter((r) => r.at < now - REMINDER_KEPT_MS).map((r) => r.id);
}

/** The rows still to announce: not announced on this wall yet, and up for less than ANNOUNCE_WITHIN_MS. */
export function toAnnounce(rows: readonly Up[], announced: ReadonlySet<string>, now: number): Up[] {
  return rows.filter((r) => !announced.has(r.id) && r.at >= now - ANNOUNCE_WITHIN_MS);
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

/** At most this many reminders are read out by name; the rest are counted. */
const SPOKEN_MAX = 3;

/** What the wall says aloud for reminders announced together: "Reminder: Dentist, today at 2:30 PM." */
export function speechFor(rows: readonly Up[], now: Date, fmt: TimeFormat): string {
  const items = rows.slice(0, SPOKEN_MAX).map((r) => `${r.ev.title}, ${whenText(r.ev, now, fmt)}.`);
  const more = rows.length - SPOKEN_MAX;
  if (more > 0) items.push(`And ${more} more.`);
  return `${rows.length === 1 ? 'Reminder' : 'Reminders'}: ${items.join(' ')}`;
}
