import type { ISODate, Repeat } from '../data/types';
import { addDays, toISODate } from '../lib/date';

export type AccessRole = 'owner' | 'writer' | 'reader' | 'freeBusyReader';

export interface CalendarInfo {
  id: string;
  name: string;
  /** Google's calendar color (hex). */
  color: string;
  accessRole: AccessRole;
  primary: boolean;
  /** Its default popup reminders (minutes before), for its timed events that use them; unknown in an older snapshot. */
  defaultAlerts?: number[];
}

/**
 * Why the household cannot change an event's times and text: a birthday
 * from Google Contacts, an event Gmail added from an email, a calendar
 * shared with the household to read only, a locked copy of someone
 * else's event, or an invitation only its organizer may change.
 */
export type ReadOnly = 'birthday' | 'gmail' | 'calendar' | 'locked' | 'invited';

/** One concrete occurrence, as shown on the wall. */
export interface CalEvent {
  /** eventKey(calendarId, id) */
  key: string;
  calendarId: string;
  /** Google event id (instance id for recurring occurrences). */
  id: string;
  /** Recurring series id, for occurrences of a recurring event. */
  seriesId?: string;
  /**
   * Occurrences: where the series put it (Google's originalStartTime), which
   * differs from `start` when the occurrence was moved. Series edits cut here.
   */
  originalStart?: Date;
  title: string;
  allDay: boolean;
  /** Timed events: instants. All-day events: local midnight of the first day / day after the last day. */
  start: Date;
  end: Date;
  location?: string;
  description?: string;
  /** Organizer email, when it differs from the calendar's own account. */
  organizer?: string;
  /** Can the household account edit this event? `readOnly` says why not. */
  editable: boolean;
  /** Set exactly when `editable` is false (both come from one reading of the event). */
  readOnly?: ReadOnly;
  /** Minutes-before popup reminder, if the event overrides the calendar default. */
  reminderMinutes?: number | null;
  /**
   * The popup reminders Google delivers for it, in minutes before the start:
   * the event's own, or (a timed event using them) its calendar's defaults.
   * The wall shows them (features/reminders).
   */
  alerts: number[];
  /** `alerts` are its calendar's defaults: they change when the calendar's do, which `updated` does not show. */
  usesDefaults?: true;
  /**
   * When the event last changed (Google's `updated`, ms), when known: a
   * reminder whose time passed before then never comes up late
   * (features/reminders: the edit moved it into the past).
   */
  updated?: number;
  /** Timed events: the time zones Google keeps the start and end in, when set (edits keep them). */
  timeZone?: string;
  endTimeZone?: string;
}

/** What the editor produces. */
export interface EventDraft {
  title: string;
  allDay: boolean;
  /** Timed: start/end instants. All-day: firstDay..lastDay inclusive. */
  start: Date;
  end: Date;
  firstDay?: ISODate;
  lastDay?: ISODate;
  repeat?: Repeat;
  /** Keep the series' original RRULE lines when the repeat was not edited. */
  keepRecurrence?: boolean;
  location?: string;
  /** Notes: '' clears them; left out, the event keeps its own (they may not have been loaded). */
  description?: string;
  reminderMinutes?: number | null;
  /**
   * Keep the event's own reminders (the editor's reminder was not changed):
   * an event can carry email and several popup reminders the editor does not show.
   */
  keepReminders?: boolean;
}

export type EditScope = 'this' | 'following' | 'all';

/**
 * The calendar service asked the app to slow down (Google: 429, or 403 with
 * reason rateLimitExceeded or userRateLimitExceeded). `retryAfterMs` is the
 * wait it named, when it named one.
 */
export class RateLimited extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
  }
}

export interface CalendarChanges {
  events: CalEvent[];
  gone: string[];
  whole: boolean;
}

export interface CalendarSource {
  listCalendars(): Promise<CalendarInfo[]>;
  /** Occurrences overlapping [timeMin, timeMax), recurring events expanded. */
  listEvents(calendarId: string, timeMin: Date, timeMax: Date): Promise<CalEvent[]>;
  /**
   * What changed on a calendar since `since` (on the source's clock,
   * `now()`), wherever it is in time: events that do not repeat to put on
   * the wall (`events`), and ids to take off (`gone`: an event or a whole
   * series deleted, cancelled, declined or otherwise not shown). `whole`
   * when that cannot say it all (a series changed, or `since` too far back):
   * fetch the calendar whole instead.
   */
  listChanges(calendarId: string, since: number): Promise<CalendarChanges>;
  /** The source's clock (Google's, read from its answers), which listChanges' `since` is on. */
  now(): number;
  /**
   * The first occurrence of an event, a series or one occurrence (by id) that
   * has not ended by `after`; null when there is none. For countdowns beyond
   * the fetched window.
   */
  nextOccurrence(calendarId: string, id: string, after: Date): Promise<CalEvent | null>;
  /** The series' recurrence lines (RRULE/EXDATE), for the editor. */
  seriesRecurrence(calendarId: string, seriesId: string): Promise<string[]>;
  /**
   * Add an event under an id the app chose (newEventId), so a save retried
   * after a lost response updates the event instead of adding it twice.
   * `earlier` are other calendars a failed save of this id went to: one of
   * them may hold the event, which is then moved here rather than added
   * again.
   */
  insert(calendarId: string, id: string, draft: EventDraft, earlier: string[]): Promise<void>;
  update(ev: CalEvent, draft: EventDraft, scope: EditScope): Promise<{ newSeriesId?: string }>;
  remove(ev: CalEvent, scope: EditScope): Promise<void>;
}

export const eventKey = (calendarId: string, id: string) => `${calendarId}::${id}`;

/** The key of an event's series, or of the event itself when it does not repeat: one row of the triage queue, one countdown. */
export const seriesOf = (ev: CalEvent) => eventKey(ev.calendarId, ev.seriesId ?? ev.id);

/** End instant for overlap tests: a zero-length event counts as an instant long, so it lands on its start day. */
export const endMs = (ev: CalEvent) => Math.max(ev.end.getTime(), ev.start.getTime() + 1);

/** ISO dates an event covers (all-day end is exclusive; a zero-length event is on its start day). */
export function daysOf(ev: CalEvent): ISODate[] {
  const first = toISODate(ev.start);
  const last = toISODate(new Date(endMs(ev) - 1));
  const out: ISODate[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * One of Google's holiday calendars ("Holidays in United States", "Islamic
 * holidays", ...: ids like `en.usa#holiday@group.v.calendar.google.com`).
 * Its events are the whole family's until someone assigns them otherwise.
 */
export const isHolidayCalendar = (calendarId: string): boolean => calendarId.endsWith('#holiday@group.v.calendar.google.com');

/** A new event id in Google's alphabet (base32hex: 0-9, a-v), 26 characters (130 random bits). */
export function newEventId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  return Array.from(bytes, (b) => '0123456789abcdefghijklmnopqrstuv'[b & 31]).join('');
}
