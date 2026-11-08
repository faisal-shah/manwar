import { describe, expect, it } from 'vitest';
import type { CalEvent } from '../../src/calendar/types';
import { DEFAULT_SETTINGS } from '../../src/data/settings';
import type { Reminder } from '../../src/data/types';
import {
  alertTimes,
  ANNOUNCE_WITHIN_MS,
  cameUp,
  quietAt,
  REMINDER_KEPT_MS,
  reminderId,
  remindersUp,
  soonText,
  speechFor,
  staleReminders,
  toAnnounce,
  whenText,
  type Up,
} from '../../src/features/reminders/logic';

/** Calendar reminders on the wall (features/reminders/logic.ts). TZ=America/Chicago. */

const at = (s: string) => new Date(s).getTime();
const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5);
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
const allDay = (id: string, day: string, alerts: number[], days = 1): CalEvent =>
  ev(id, `${day}T00:00`, alerts, { allDay: true, end: new Date(new Date(`${day}T00:00`).getTime() + days * 86_400_000) });
const came = (e: CalEvent, t: number, over: Partial<Reminder> = {}): Reminder => ({
  id: reminderId(e.key, t),
  eventKey: e.key,
  at: t,
  ...over,
});
const rows = (r: Up[]) => r.map((x) => [x.ev.id, hhmm(x.at), x.ids.length]);

describe('when a reminder comes up', () => {
  it("a timed event's: its minutes before the start", () => {
    expect(alertTimes(ev('a', '2026-11-08T14:30', [30, 1440])).map(hhmm)).toEqual(['14:00', '14:30']);
    expect(new Date(alertTimes(ev('a', '2026-11-08T14:30', [1440]))[0]).getDate()).toBe(7);
  });

  it("an all-day event's: days before its first day at a time of day, on the wall clock across a clock change", () => {
    // Google's "1 day before at 9 AM" is 900 minutes; "2 days before at 9 AM" 2340, across the change of Nov 1.
    const [dayBefore] = alertTimes(allDay('trip', '2026-11-21', [900]));
    expect(new Date(dayBefore)).toEqual(new Date('2026-11-20T09:00'));
    const [acrossDst] = alertTimes(allDay('party', '2026-11-02', [2340]));
    expect(new Date(acrossDst)).toEqual(new Date('2026-10-31T09:00'));
    expect(new Date(alertTimes(allDay('x', '2026-11-21', [0]))[0])).toEqual(new Date('2026-11-21T00:00'));
    expect(new Date(alertTimes(allDay('x', '2026-11-21', [1440]))[0])).toEqual(new Date('2026-11-20T00:00'));
    // Under 0: on the day, after midnight.
    expect(new Date(alertTimes(allDay('x', '2026-11-21', [-540]))[0])).toEqual(new Date('2026-11-21T09:00'));
  });

  it('is written down once its time passes in the window the wall looks at', () => {
    const dentist = ev('dentist', '2026-11-08T14:30', [30, 10]);
    const found = cameUp([dentist, ev('none', '2026-11-08T14:00', [])], at('2026-11-08T13:59'), at('2026-11-08T14:19'));
    expect(found).toEqual([
      { id: reminderId(dentist.key, at('2026-11-08T14:00')), eventKey: dentist.key, at: at('2026-11-08T14:00') },
    ]);
    expect(cameUp([dentist], at('2026-11-08T14:00'), at('2026-11-08T14:19'))).toEqual([]);
  });

  it('only for an event unchanged since its time: an edit that put a reminder in the past brings it up nowhere', () => {
    const window = [at('2026-11-08T13:50'), at('2026-11-08T14:05')] as const;
    // Added at 13:58 (the wall hears of it after 14:00): it was there when its reminder came up.
    const added = ev('added', '2026-11-08T14:30', [30], { updated: at('2026-11-08T13:58') });
    expect(cameUp([added], ...window)).toHaveLength(1);
    // Given its reminder, or moved earlier, at 14:03: Google never showed that reminder.
    const edited = ev('edited', '2026-11-08T14:30', [30], { updated: at('2026-11-08T14:03') });
    expect(cameUp([edited], ...window)).toEqual([]);
  });
});

describe('the rows up', () => {
  const now = at('2026-11-08T15:00');
  const dentist = ev('dentist', '2026-11-08T14:30', [30]);

  it('show what came up and is not dismissed, whether or not the event is over', () => {
    const r = came(dentist, at('2026-11-08T14:00'));
    expect(rows(remindersUp([r], [dentist], at('2026-11-09T09:00')))).toEqual([['dentist', '14:00', 1]]);
    expect(remindersUp([{ ...r, dismissedAt: 1 }], [dentist], now)).toEqual([]);
  });

  it('show nothing for an event that is gone (deleted, its calendar hidden), or after four weeks', () => {
    const r = came(dentist, at('2026-11-08T14:00'));
    expect(remindersUp([r], [], now)).toEqual([]);
    expect(remindersUp([r], [dentist], r.at + REMINDER_KEPT_MS)).toHaveLength(1);
    expect(remindersUp([r], [dentist], r.at + REMINDER_KEPT_MS + 1)).toEqual([]);
    expect(staleReminders([r], r.at + REMINDER_KEPT_MS + 1)).toEqual([r.id]);
    expect(staleReminders([r], r.at + REMINDER_KEPT_MS)).toEqual([]);
  });

  it('show an occurrence once, by its latest reminder, and a daily series once a day', () => {
    const mon = ev('swim_1', '2026-11-02T16:00', [60], { seriesId: 'swim' });
    const tue = ev('swim_2', '2026-11-03T16:00', [60], { seriesId: 'swim' });
    const homework = ev('homework', '2026-11-03T08:00', [1440, 60]);
    const up = remindersUp(
      [
        came(mon, at('2026-11-02T15:00')),
        came(tue, at('2026-11-03T15:00')),
        came(homework, at('2026-11-02T08:00')),
        came(homework, at('2026-11-03T07:00')),
      ],
      [mon, tue, homework],
      now,
    );
    expect(rows(up)).toEqual([
      ['swim_2', '15:00', 1],
      ['homework', '07:00', 2],
      ['swim_1', '15:00', 1],
    ]);
    expect(up[1].id).toBe(reminderId(homework.key, at('2026-11-03T07:00')));
  });

  it('show nothing for a reminder its event no longer has: moved, or its reminder changed, since it was written', () => {
    // An offline wall wrote the 14:00 reminder from out-of-date events; the dentist had moved to 15:00.
    const r = came(dentist, at('2026-11-08T14:00'));
    expect(remindersUp([r], [{ ...dentist, start: new Date('2026-11-08T15:00') }], now)).toEqual([]);
    expect(remindersUp([r], [{ ...dentist, alerts: [15] }], now)).toEqual([]);
    expect(remindersUp([r], [dentist], now)).toHaveLength(1);
  });

  it('stack newest first', () => {
    const swim = ev('swim', '2026-11-08T16:00', [10]);
    const soccer = ev('a-soccer', '2026-11-08T14:30', [30]);
    const up = remindersUp(
      [came(dentist, at('2026-11-08T14:00')), came(swim, at('2026-11-08T15:50')), came(soccer, at('2026-11-08T14:00'))],
      [dentist, swim, soccer],
      at('2026-11-08T16:00'),
    );
    expect(rows(up)).toEqual([
      ['swim', '15:50', 1],
      ['a-soccer', '14:00', 1],
      ['dentist', '14:00', 1],
    ]);
  });
});

describe('announcing', () => {
  const now = at('2026-11-08T15:00');
  const row = (id: string, t: number): Up => ({ id, ev: ev(id, '2026-11-08T16:00', []), at: t, ids: [id] });

  it('announces each row once, and only one that came up in the last twelve hours', () => {
    const fresh = row('fresh', now - 60_000);
    const old = row('old', now - ANNOUNCE_WITHIN_MS - 1);
    expect(toAnnounce([fresh, old], new Set(), now)).toEqual([fresh]);
    expect(toAnnounce([fresh], new Set(['fresh']), now)).toEqual([]);
  });

  it('keeps quiet in the night window, and the sleep window when it is on', () => {
    const s = {
      night: { enabled: true, from: '21:30', to: '06:30' },
      sleep: { enabled: false, from: '22:30', to: '06:00' },
    };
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
    expect(whenText(allDay('a', '2026-11-09', []), now, '12h')).toBe('tomorrow');
    expect(whenText(allDay('a', '2026-11-06', [], 4), now, '12h')).toBe('today');
  });

  it('says how soon a timed event starts', () => {
    const t = now.getTime();
    expect(soonText(ev('a', '2026-11-08T14:25', []), t)).toBe('in 25 min');
    expect(soonText(ev('a', '2026-11-08T15:05', []), t)).toBe('in 1 hr 5 min');
    expect(soonText(ev('a', '2026-11-08T16:00', []), t)).toBe('in 2 hr');
    expect(soonText(ev('a', '2026-11-08T13:30', []), t)).toBe('now');
    expect(soonText(ev('a', '2026-11-08T12:00', []), t)).toBeNull();
    expect(soonText(ev('a', '2026-11-09T09:00', []), t)).toBeNull();
    expect(soonText(allDay('a', '2026-11-09', []), t)).toBeNull();
  });

  it('reads reminders announced together as one, naming at most three', () => {
    const r = (title: string, start: string): Up => ({ id: title, ev: ev(title, start, []), at: 0, ids: [] });
    expect(speechFor([r('Dentist', '2026-11-08T14:30')], now, '12h')).toBe('Reminder: Dentist, today at 2:30 PM.');
    const five = ['A', 'B', 'C', 'D', 'E'].map((t) => r(t, '2026-11-08T15:00'));
    expect(speechFor(five, now, '12h')).toBe('Reminders: A, today at 3 PM. B, today at 3 PM. C, today at 3 PM. And 2 more.');
  });
});
