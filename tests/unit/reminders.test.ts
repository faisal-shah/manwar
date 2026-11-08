import { describe, expect, it } from 'vitest';
import type { CalEvent } from '../../src/calendar/types';
import { DEFAULT_SETTINGS } from '../../src/data/settings';
import type { ReminderDismissal } from '../../src/data/types';
import {
  dismissalId,
  dismissalsOf,
  dueKey,
  dueReminders,
  quietAt,
  REMINDER_KEPT_MS,
  soonText,
  speechFor,
  staleDismissals,
  whenText,
} from '../../src/features/reminders/logic';

/** Calendar reminders on the wall (features/reminders/logic.ts). TZ=America/Chicago. */

const at = (s: string) => new Date(s).getTime();
const ev = (id: string, start: string, alerts: number[], over: Partial<CalEvent> = {}): CalEvent => ({
  key: `fam::${id}`,
  calendarId: 'fam',
  id,
  title: id,
  allDay: false,
  start: new Date(start),
  end: new Date(new Date(start).getTime() + 3_600_000),
  editable: true,
  alerts,
  ...over,
});
const dismissed = (e: CalEvent, upTo: number): ReminderDismissal => ({
  id: dismissalId(e.key),
  eventKey: e.key,
  upTo,
  dismissedAt: upTo,
});
const SINCE = at('2026-11-01T00:00');
const keys = (d: { ev: CalEvent; at: number }[]) => d.map((x) => [x.ev.id, new Date(x.at).toTimeString().slice(0, 5)]);

describe('which reminders are up', () => {
  const dentist = ev('dentist', '2026-11-08T14:30', [30]);

  it('none before the wall marks when it began showing them', () => {
    expect(dueReminders([dentist], at('2026-11-08T14:00'), undefined, [])).toEqual([]);
  });

  it('comes up at its time and stays after the event is over, until dismissed', () => {
    expect(dueReminders([dentist], at('2026-11-08T13:59'), SINCE, [])).toEqual([]);
    expect(keys(dueReminders([dentist], at('2026-11-08T14:00'), SINCE, []))).toEqual([['dentist', '14:00']]);
    expect(keys(dueReminders([dentist], at('2026-11-09T09:00'), SINCE, []))).toEqual([['dentist', '14:00']]);
    expect(dueReminders([dentist], at('2026-11-09T09:00'), SINCE, [dismissed(dentist, at('2026-11-08T14:00'))])).toEqual([]);
  });

  it('shows an event once, by its latest reminder; a later reminder comes back after a dismissal', () => {
    const homework = ev('homework', '2026-11-10T08:00', [1440, 60]);
    const day = at('2026-11-09T08:00');
    expect(keys(dueReminders([homework], at('2026-11-09T12:00'), SINCE, []))).toEqual([['homework', '08:00']]);
    const gone = [dismissed(homework, day)];
    expect(dueReminders([homework], at('2026-11-10T06:59'), SINCE, gone)).toEqual([]);
    expect(keys(dueReminders([homework], at('2026-11-10T07:00'), SINCE, gone))).toEqual([['homework', '07:00']]);
  });

  it('leaves out what came up before the stamp, or more than four weeks ago', () => {
    const old = ev('old', '2026-10-31T10:00', [30]);
    expect(dueReminders([old], at('2026-11-02T00:00'), SINCE, [])).toEqual([]);
    const ignored = ev('ignored', '2026-11-02T10:00', [0]);
    expect(dueReminders([ignored], at('2026-11-02T10:00') + REMINDER_KEPT_MS, SINCE, [])).toHaveLength(1);
    expect(dueReminders([ignored], at('2026-11-02T10:00') + REMINDER_KEPT_MS + 60_000, SINCE, [])).toEqual([]);
  });

  it('stacks newest first, and skips events with no reminder', () => {
    const evs = [
      ev('swim', '2026-11-08T16:00', [10]),
      dentist,
      ev('none', '2026-11-08T15:00', []),
      ev('a-soccer', '2026-11-08T14:30', [30]),
    ];
    expect(keys(dueReminders(evs, at('2026-11-08T16:00'), SINCE, []))).toEqual([
      ['swim', '15:50'],
      ['a-soccer', '14:00'],
      ['dentist', '14:00'],
    ]);
  });

  it('times an all-day reminder from the start of its day', () => {
    const trip = ev('trip', '2026-11-21T00:00', [900], { allDay: true, end: new Date('2026-11-23T00:00') });
    expect(keys(dueReminders([trip], at('2026-11-20T09:00'), SINCE, []))).toEqual([['trip', '09:00']]);
    expect(dueReminders([trip], at('2026-11-20T08:59'), SINCE, [])).toEqual([]);
  });
});

describe('dismissing', () => {
  it('writes one document per event, up to the reminder dismissed', () => {
    const d = { ev: ev('dentist', '2026-11-08T14:30', [30]), at: at('2026-11-08T14:00') };
    expect(dismissalsOf([d], 5)).toEqual([
      { id: dismissalId('fam::dentist'), eventKey: 'fam::dentist', upTo: d.at, dismissedAt: 5 },
    ]);
    expect(dueKey(d)).toBe(`fam::dentist@${d.at}`);
    expect(dismissalId('fam::dentist')).not.toBe(dismissalId('fam::dentist2'));
  });

  it('prunes dismissals older than a reminder can stay', () => {
    const now = at('2026-12-01T12:00');
    const e = ev('x', '2026-11-01T10:00', [0]);
    const recent = { ...dismissed(e, now - REMINDER_KEPT_MS), id: 'recent' };
    const old = { ...dismissed(e, now - REMINDER_KEPT_MS - 1), id: 'old' };
    expect(staleDismissals([recent, old], now)).toEqual(['old']);
  });
});

describe('quiet hours', () => {
  const s = {
    night: { enabled: true, from: '21:30', to: '06:30' },
    sleep: { enabled: false, from: '22:30', to: '06:00' },
  };
  it('are the night window, and the sleep window when it is on', () => {
    expect(quietAt(s, 21 * 60 + 29)).toBe(false);
    expect(quietAt(s, 21 * 60 + 30)).toBe(true);
    expect(quietAt(s, 4 * 60)).toBe(true);
    expect(quietAt(s, 6 * 60 + 30)).toBe(false);
    expect(quietAt({ ...s, night: { ...s.night, enabled: false } }, 4 * 60)).toBe(false);
    expect(quietAt({ ...s, sleep: { enabled: true, from: '13:00', to: '15:00' } }, 14 * 60)).toBe(true);
    expect(quietAt(DEFAULT_SETTINGS, 3 * 60)).toBe(false);
  });
});

describe('what the wall says', () => {
  const now = new Date('2026-11-08T14:00');
  it('names the day and the time', () => {
    expect(whenText(ev('a', '2026-11-08T14:30', []), now, '12h')).toBe('today at 2:30 PM');
    expect(whenText(ev('a', '2026-11-09T09:00', []), now, '12h')).toBe('tomorrow at 9 AM');
    expect(whenText(ev('a', '2026-11-07T16:00', []), now, '24h')).toBe('yesterday at 16:00');
    expect(whenText(ev('a', '2026-11-12T08:15', []), now, '12h')).toBe('on Thursday at 8:15 AM');
    expect(whenText(ev('a', '2026-11-20T08:00', []), now, '12h')).toBe('on Nov 20 at 8 AM');
    expect(whenText(ev('a', '2026-11-02T08:00', []), now, '12h')).toBe('on Nov 2 at 8 AM');
    const allDay = { allDay: true, end: new Date('2026-11-10T00:00') };
    expect(whenText(ev('a', '2026-11-09T00:00', [], allDay), now, '12h')).toBe('tomorrow');
    expect(whenText(ev('a', '2026-11-06T00:00', [], allDay), now, '12h')).toBe('today');
  });

  it('says how soon a timed event starts', () => {
    const t = now.getTime();
    expect(soonText(ev('a', '2026-11-08T14:25', []), t)).toBe('in 25 min');
    expect(soonText(ev('a', '2026-11-08T15:05', []), t)).toBe('in 1 hr 5 min');
    expect(soonText(ev('a', '2026-11-08T16:00', []), t)).toBe('in 2 hr');
    expect(soonText(ev('a', '2026-11-08T13:30', []), t)).toBe('now');
    expect(soonText(ev('a', '2026-11-08T12:00', []), t)).toBeNull();
    expect(soonText(ev('a', '2026-11-09T09:00', []), t)).toBeNull();
    expect(soonText(ev('a', '2026-11-09T00:00', [], { allDay: true }), t)).toBeNull();
  });

  it('reads reminders announced together as one', () => {
    const one = [{ ev: ev('Dentist', '2026-11-08T14:30', [30]), at: 0 }];
    expect(speechFor(one, now, '12h')).toBe('Reminder: Dentist, today at 2:30 PM.');
    const two = [...one, { ev: ev('Homework due', '2026-11-09T00:00', [], { allDay: true }), at: 0 }];
    expect(speechFor(two, now, '12h')).toBe('Reminders: Dentist, today at 2:30 PM. Homework due, tomorrow.');
  });
});
