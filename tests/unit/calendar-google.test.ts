import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RateLimited, newEventId, type CalEvent, type EventDraft } from '../../src/calendar/types';

/** The session's token cache: dropping the current token makes the next one new. */
const tokens = vi.hoisted(() => ({ n: 0, dropped: [] as string[] }));
vi.mock('../../src/data/session', () => ({
  googleAccessToken: async () => `token${tokens.n}`,
  dropGoogleToken: (t: string) => {
    tokens.dropped.push(t);
    if (t === `token${tokens.n}`) tokens.n++;
  },
}));

const { googleSource } = await import('../../src/calendar/google');

/**
 * Google Calendar API boundary, against payloads shaped like real
 * events.list / calendarList responses (fields Google sends, including ones
 * the app ignores). Unit tests run with TZ=America/Chicago.
 */

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
  token: string;
}

let calls: Call[] = [];
let routes: ((c: Call) => { status?: number; body?: unknown; headers?: Record<string, string> } | undefined)[] = [];

beforeEach(() => {
  calls = [];
  routes = [];
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const c: Call = {
      method: init.method ?? 'GET',
      path: decodeURIComponent(url.pathname.replace('/calendar/v3', '')),
      query: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      token: String((init.headers as Record<string, string>).Authorization).replace('Bearer ', ''),
    };
    calls.push(c);
    for (const r of routes) {
      const res = r(c);
      if (res) {
        const status = res.status ?? 200;
        return new Response(status === 204 ? null : JSON.stringify(res.body ?? {}), { status, headers: res.headers });
      }
    }
    return new Response(JSON.stringify({ error: { message: `no route for ${c.method} ${c.path}` } }), { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const CAL = 'family.household@gmail.com';

const calendarList = (items: unknown[], nextPageToken?: string) => ({
  kind: 'calendar#calendarList',
  etag: '"p33k"',
  nextSyncToken: 'CPDAlvWDx70CEPDAlvWDx70CGAU=',
  ...(nextPageToken ? { nextPageToken } : {}),
  items,
});

const eventsPage = (items: unknown[], nextPageToken?: string) => ({
  kind: 'calendar#events',
  etag: '"p32c9n5q0hq6o80g"',
  summary: CAL,
  updated: '2026-11-04T17:00:00.000Z',
  timeZone: 'America/Chicago',
  accessRole: 'owner',
  defaultReminders: [{ method: 'popup', minutes: 10 }],
  ...(nextPageToken ? { nextPageToken } : {}),
  items,
});

const base = (over: Record<string, unknown>) => ({
  kind: 'calendar#event',
  etag: '"3400000000000000"',
  status: 'confirmed',
  htmlLink: 'https://www.google.com/calendar/event?eid=x',
  created: '2026-10-01T12:00:00.000Z',
  updated: '2026-10-01T12:00:00.000Z',
  creator: { email: CAL, self: true },
  organizer: { email: CAL, self: true },
  iCalUID: 'x@google.com',
  sequence: 0,
  reminders: { useDefault: true },
  eventType: 'default',
  ...over,
});

async function listOne(items: unknown[], role = 'owner', defaultReminders: unknown[] = []): Promise<CalEvent[]> {
  routes.push((c) =>
    c.path === '/users/me/calendarList'
      ? {
          body: calendarList([
            { id: CAL, summary: CAL, accessRole: role, backgroundColor: '#9fe1e7', primary: true, defaultReminders },
          ]),
        }
      : undefined,
  );
  routes.push((c) => (c.path === `/calendars/${CAL}/events` ? { body: eventsPage(items) } : undefined));
  await googleSource.listCalendars();
  return googleSource.listEvents(CAL, new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00'));
}

describe('google calendar: reading events', () => {
  it('maps a timed event with its time zone offset to the right instant', async () => {
    const [ev] = await listOne([
      base({
        id: 'dentist1',
        summary: 'Dentist',
        location: 'Smile Dental, 100 Main St',
        start: { dateTime: '2026-11-06T14:30:00-08:00', timeZone: 'America/Los_Angeles' },
        end: { dateTime: '2026-11-06T15:30:00-08:00', timeZone: 'America/Los_Angeles' },
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
      }),
    ]);
    expect(ev.start.toISOString()).toBe('2026-11-06T22:30:00.000Z');
    expect(ev.end.getTime() - ev.start.getTime()).toBe(3_600_000);
    expect([ev.allDay, ev.title, ev.location, ev.reminderMinutes, ev.editable, ev.organizer]).toEqual([
      false,
      'Dentist',
      'Smile Dental, 100 Main St',
      30,
      true,
      undefined,
    ]);
    expect(ev.key).toBe(`${CAL}::dentist1`);
    expect([ev.timeZone, ev.endTimeZone]).toEqual(['America/Los_Angeles', 'America/Los_Angeles']);
  });

  it('maps all-day dates to local midnights with an exclusive end', async () => {
    const [ev] = await listOne([
      base({ id: 'trip', summary: 'Camping trip', start: { date: '2026-11-21' }, end: { date: '2026-11-24' } }),
    ]);
    expect(ev.allDay).toBe(true);
    expect(ev.start).toEqual(new Date(2026, 10, 21));
    expect(ev.end).toEqual(new Date(2026, 10, 24));
    expect(ev.reminderMinutes).toBeUndefined();
  });

  it("reads the popup reminders Google delivers: the event's own, or its calendar's defaults for a timed event", async () => {
    const at = { start: { dateTime: '2026-11-06T14:30:00-06:00' }, end: { dateTime: '2026-11-06T15:30:00-06:00' } };
    const day = { start: { date: '2026-11-21' }, end: { date: '2026-11-22' } };
    const evs = await listOne(
      [
        base({
          id: 'own',
          ...at,
          reminders: {
            useDefault: false,
            overrides: [
              { method: 'email', minutes: 1440 },
              { method: 'popup', minutes: 60 },
              { method: 'popup', minutes: 10 },
            ],
          },
        }),
        base({ id: 'none', ...at, reminders: { useDefault: false } }),
        base({ id: 'calendars', ...at }),
        // The calendar's all-day defaults are not in the API: an all-day event using them has none here.
        base({ id: 'allDay', ...day }),
        base({ id: 'allDayOwn', ...day, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 900 }] } }),
      ],
      'owner',
      [
        { method: 'popup', minutes: 30 },
        { method: 'email', minutes: 60 },
      ],
    );
    expect(Object.fromEntries(evs.map((e) => [e.id, [e.alerts, e.reminderMinutes]]))).toEqual({
      own: [[60, 10], 60],
      none: [[], null],
      calendars: [[30], undefined],
      allDay: [[], undefined],
      allDayOwn: [[900], 900],
    });
    // Only a timed event on the calendar's defaults changes with them.
    expect(evs.filter((e) => e.usesDefaults).map((e) => e.id)).toEqual(['calendars']);
  });

  it('titles events without a summary', async () => {
    const evs = await listOne([
      base({ id: 'a', start: { dateTime: '2026-11-05T09:00:00-06:00' }, end: { dateTime: '2026-11-05T10:00:00-06:00' } }),
      base({
        id: 'b',
        summary: '   ',
        start: { dateTime: '2026-11-05T11:00:00-06:00' },
        end: { dateTime: '2026-11-05T12:00:00-06:00' },
      }),
    ]);
    expect(evs.map((e) => e.title)).toEqual(['(No title)', '(No title)']);
  });

  it('marks invitations from someone else read-only unless guests may modify', async () => {
    const invite = (id: string, guestsCanModify?: boolean) =>
      base({
        id,
        summary: 'Soccer practice',
        organizer: { email: 'coach@club.example', displayName: 'Coach' },
        creator: { email: 'coach@club.example' },
        attendees: [
          { email: 'coach@club.example', organizer: true, responseStatus: 'accepted' },
          { email: CAL, self: true, responseStatus: 'needsAction' },
        ],
        ...(guestsCanModify === undefined ? {} : { guestsCanModify }),
        start: { dateTime: '2026-11-07T09:00:00-06:00' },
        end: { dateTime: '2026-11-07T10:00:00-06:00' },
      });
    const [a, b] = await listOne([invite('inv1'), invite('inv2', true)]);
    expect([a.organizer, a.editable, a.readOnly]).toEqual(['coach@club.example', false, 'invited']);
    expect([b.organizer, b.editable, b.readOnly]).toEqual(['coach@club.example', true, undefined]);
  });

  it('keeps recurring instances apart and links them to their series', async () => {
    const inst = (day: string) =>
      base({
        id: `swim_${day.replace(/-/g, '')}T153000Z`,
        summary: 'Swim lesson',
        recurringEventId: 'swim',
        originalStartTime: { dateTime: `${day}T09:30:00-06:00`, timeZone: 'America/Chicago' },
        start: { dateTime: `${day}T09:30:00-06:00`, timeZone: 'America/Chicago' },
        end: { dateTime: `${day}T10:15:00-06:00`, timeZone: 'America/Chicago' },
      });
    const evs = await listOne([
      inst('2026-11-07'),
      // A cancelled exception (Google sends these with showDeleted or in incremental syncs).
      {
        kind: 'calendar#event',
        id: 'swim_20261114T153000Z',
        status: 'cancelled',
        recurringEventId: 'swim',
        originalStartTime: { dateTime: '2026-11-14T09:30:00-06:00' },
      },
      inst('2026-11-21'),
    ]);
    expect(evs.map((e) => [e.id, e.seriesId])).toEqual([
      ['swim_20261107T153000Z', 'swim'],
      ['swim_20261121T153000Z', 'swim'],
    ]);
  });

  it('keeps long descriptions whole', async () => {
    const description = `<b>Agenda</b><br>${'Bring water, sunscreen and snacks. '.repeat(400)}`;
    const [ev] = await listOne([
      base({ id: 'd', summary: 'Field day', description, start: { date: '2026-11-09' }, end: { date: '2026-11-10' } }),
    ]);
    expect(ev.description).toBe(description);
  });

  it('reads birthdays and holiday calendars as read-only', async () => {
    const [ev] = await listOne(
      [
        base({
          id: 'BIRTHDAY_contacts_abc_20261116',
          summary: "Grandma's birthday",
          eventType: 'birthday',
          birthdayProperties: { type: 'birthday', contact: 'people/c1' },
          organizer: { email: 'addressbook#contacts@group.v.calendar.google.com', displayName: 'Birthdays', self: true },
          recurringEventId: 'BIRTHDAY_contacts_abc',
          start: { date: '2026-11-16' },
          end: { date: '2026-11-17' },
          transparency: 'transparent',
          visibility: 'private',
        }),
      ],
      'reader',
    );
    expect([ev.title, ev.allDay, ev.editable, ev.seriesId]).toEqual(["Grandma's birthday", true, false, 'BIRTHDAY_contacts_abc']);
    // A birthday says where to change it, rather than that its calendar is read only.
    expect(ev.readOnly).toBe('birthday');
  });

  it('follows events.list pages', async () => {
    const ev = (i: number) =>
      base({
        id: `e${i}`,
        summary: `Event ${i}`,
        start: { dateTime: `2026-11-${String(2 + i).padStart(2, '0')}T09:00:00-06:00` },
        end: { dateTime: `2026-11-${String(2 + i).padStart(2, '0')}T10:00:00-06:00` },
      });
    routes.push((c) => {
      if (c.path !== `/calendars/${CAL}/events`) return undefined;
      if (!c.query.pageToken) return { body: eventsPage([ev(0), ev(1)], 'page2') };
      if (c.query.pageToken === 'page2') return { body: eventsPage([ev(2)], 'page3') };
      return { body: eventsPage([ev(3)]) };
    });
    const evs = await googleSource.listEvents(CAL, new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00'));
    expect(evs.map((e) => e.id)).toEqual(['e0', 'e1', 'e2', 'e3']);
    expect(calls.map((c) => c.query.pageToken ?? '')).toEqual(['', 'page2', 'page3']);
    expect(calls[0].query).toMatchObject({ singleEvents: 'true', timeMin: '2026-11-01T05:00:00.000Z' });
  });

  it('follows calendarList pages and prefers the user-set name', async () => {
    routes.push((c) => {
      if (c.path !== '/users/me/calendarList') return undefined;
      if (!c.query.pageToken)
        return {
          body: calendarList([{ id: CAL, summary: CAL, summaryOverride: 'Family', accessRole: 'owner', primary: true }], 'n'),
        };
      return {
        body: calendarList([
          {
            id: 'en.usa#holiday@group.v.calendar.google.com',
            summary: 'Holidays in United States',
            accessRole: 'reader',
            backgroundColor: '#16a765',
          },
        ]),
      };
    });
    const cals = await googleSource.listCalendars();
    expect(cals.map((c) => [c.name, c.accessRole, c.primary])).toEqual([
      ['Family', 'owner', true],
      ['Holidays in United States', 'reader', false],
    ]);
  });

  describe('what belongs on the wall', () => {
    const at = (h: number) => ({ dateTime: `2026-11-05T${String(h).padStart(2, '0')}:00:00-06:00`, timeZone: 'America/Chicago' });

    it('leaves out working locations and focus time, keeps out of office, birthdays and Gmail events', async () => {
      const evs = await listOne([
        base({
          id: 'wl',
          eventType: 'workingLocation',
          summary: 'Home',
          transparency: 'transparent',
          visibility: 'public',
          workingLocationProperties: { type: 'homeOffice', homeOffice: {} },
          start: { date: '2026-11-05' },
          end: { date: '2026-11-06' },
        }),
        base({
          id: 'ft',
          eventType: 'focusTime',
          summary: 'Focus time',
          focusTimeProperties: { autoDeclineMode: 'declineOnlyNewConflictingInvitations', chatStatus: 'doNotDisturb' },
          start: at(9),
          end: at(11),
        }),
        base({
          id: 'ooo',
          eventType: 'outOfOffice',
          summary: 'Out of office',
          outOfOfficeProperties: { autoDeclineMode: 'declineAllConflictingInvitations' },
          start: at(12),
          end: at(17),
        }),
        base({
          id: 'BIRTHDAY_c1_20261105',
          eventType: 'birthday',
          summary: "Grandma's birthday",
          birthdayProperties: { type: 'birthday', contact: 'people/c1' },
          recurringEventId: 'BIRTHDAY_c1',
          start: { date: '2026-11-05' },
          end: { date: '2026-11-06' },
        }),
        base({
          id: 'gmail1',
          eventType: 'fromGmail',
          summary: 'Flight to Istanbul (TK 6)',
          organizer: { email: 'unknownorganizer@calendar.google.com', displayName: 'Unknown Organizer' },
          start: { dateTime: '2026-11-05T21:00:00-06:00', timeZone: 'America/Chicago' },
          end: { dateTime: '2026-11-06T17:05:00+03:00', timeZone: 'Europe/Istanbul' },
        }),
      ]);
      expect(evs.map((e) => e.id)).toEqual(['ooo', 'BIRTHDAY_c1_20261105', 'gmail1']);
    });

    it('leaves out invitations the household declined and keeps ones it has not answered', async () => {
      const invite = (id: string, responseStatus: string, h: number) =>
        base({
          id,
          summary: `Party ${id}`,
          organizer: { email: 'neighbor@example.com' },
          creator: { email: 'neighbor@example.com' },
          attendees: [
            { email: 'neighbor@example.com', organizer: true, responseStatus: 'accepted' },
            { email: CAL, self: true, responseStatus },
          ],
          start: at(h),
          end: at(h + 1),
        });
      const evs = await listOne([
        invite('no', 'declined', 9),
        invite('maybe', 'tentative', 10),
        invite('new', 'needsAction', 11),
      ]);
      expect(evs.map((e) => e.id)).toEqual(['maybe', 'new']);
    });

    it('does not offer edits Google refuses: birthdays, Gmail events, locked copies', async () => {
      const evs = await listOne([
        base({
          id: 'bday',
          eventType: 'birthday',
          summary: 'Hashim turns 7',
          birthdayProperties: { type: 'birthday', contact: 'people/c2' },
          start: { date: '2026-11-05' },
          end: { date: '2026-11-06' },
        }),
        base({ id: 'locked', summary: 'Room booking', locked: true, start: at(8), end: at(9) }),
        base({ id: 'plain', summary: 'Dentist', start: at(10), end: at(11) }),
        base({
          id: 'resto',
          eventType: 'fromGmail',
          summary: 'Dinner reservation',
          organizer: { email: 'unknownorganizer@calendar.google.com' },
          start: at(18),
          end: at(20),
        }),
      ]);
      expect(evs.map((e) => [e.id, e.editable, e.readOnly])).toEqual([
        ['bday', false, 'birthday'],
        ['locked', false, 'locked'],
        ['plain', true, undefined],
        ['resto', false, 'gmail'],
      ]);
      // Gmail adds its events under a placeholder organizer, not someone who invited the family.
      expect(evs.find((e) => e.id === 'resto')!.organizer).toBeUndefined();
    });

    it('calls an event whose details are hidden from the household Busy', async () => {
      const priv = base({ id: 'p', visibility: 'private', start: at(9), end: at(10) });
      const [shared] = await listOne([priv], 'reader');
      expect(shared.title).toBe('Busy');
      routes = [];
      const [busy] = await listOne(
        [{ kind: 'calendar#event', id: 'fb', status: 'confirmed', start: at(9), end: at(10) }],
        'freeBusyReader',
      );
      expect([busy.title, busy.editable, busy.readOnly]).toEqual(['Busy', false, 'calendar']);
      // On its own calendar an untitled private event is just untitled.
      routes = [];
      const [own] = await listOne([priv], 'owner');
      expect(own.title).toBe('(No title)');
    });

    it('keeps the original start of a moved occurrence', async () => {
      const [ev] = await listOne([
        base({
          id: 'swim_20261121T153000Z',
          summary: 'Swim lesson',
          recurringEventId: 'swim',
          originalStartTime: { dateTime: '2026-11-21T09:30:00-06:00', timeZone: 'America/Chicago' },
          start: { dateTime: '2026-11-23T16:00:00-06:00', timeZone: 'America/Chicago' },
          end: { dateTime: '2026-11-23T16:45:00-06:00', timeZone: 'America/Chicago' },
        }),
      ]);
      expect(ev.start.toISOString()).toBe('2026-11-23T22:00:00.000Z');
      expect(ev.originalStart?.toISOString()).toBe('2026-11-21T15:30:00.000Z');
    });
  });

  it('refuses a success response it cannot read', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>captive portal</html>', { status: 200 }));
    await expect(googleSource.listCalendars()).rejects.toThrow('Google Calendar sent a response that could not be read.');
  });

  describe('next occurrence (countdowns past the window)', () => {
    const after = new Date('2026-11-04T00:00');
    it('returns a one-off event until it has ended', async () => {
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/trip`
          ? { body: base({ id: 'trip', summary: 'Umrah', start: { date: '2027-06-10' }, end: { date: '2027-06-20' } }) }
          : undefined,
      );
      const ev = await googleSource.nextOccurrence(CAL, 'trip', after);
      expect([ev?.title, ev?.allDay, ev?.start]).toEqual(['Umrah', true, new Date(2027, 5, 10)]);
      expect(await googleSource.nextOccurrence(CAL, 'trip', new Date('2027-06-20T00:00'))).toBeNull();
    });
    it('asks a series for its first instance from the date on', async () => {
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/bday`
          ? {
              body: base({
                id: 'bday',
                summary: 'Hashim turns 7',
                recurrence: ['RRULE:FREQ=YEARLY'],
                start: { date: '2020-08-14' },
                end: { date: '2020-08-15' },
              }),
            }
          : undefined,
      );
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/bday/instances`
          ? {
              body: {
                items: [
                  base({
                    id: 'bday_20270814',
                    recurringEventId: 'bday',
                    summary: 'Hashim turns 7',
                    start: { date: '2027-08-14' },
                    end: { date: '2027-08-15' },
                  }),
                ],
              },
            }
          : undefined,
      );
      const ev = await googleSource.nextOccurrence(CAL, 'bday', after);
      expect([ev?.id, ev?.seriesId]).toEqual(['bday_20270814', 'bday']);
      expect(calls.at(-1)!.query).toMatchObject({ timeMin: after.toISOString() });
    });
    it('skips an occurrence the household declined', async () => {
      const inst = (day: string, responseStatus: string) =>
        base({
          id: `class_${day.replace(/-/g, '')}`,
          recurringEventId: 'class',
          summary: 'Art class',
          organizer: { email: 'teacher@school.example' },
          attendees: [{ email: CAL, self: true, responseStatus }],
          start: { dateTime: `${day}T16:00:00-06:00` },
          end: { dateTime: `${day}T17:00:00-06:00` },
        });
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/class`
          ? {
              body: base({
                id: 'class',
                summary: 'Art class',
                recurrence: ['RRULE:FREQ=WEEKLY'],
                start: { dateTime: '2026-09-03T16:00:00-05:00' },
                end: { dateTime: '2026-09-03T17:00:00-05:00' },
              }),
            }
          : undefined,
      );
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/class/instances`
          ? { body: { items: [inst('2026-11-05', 'declined'), inst('2026-11-12', 'accepted')] } }
          : undefined,
      );
      expect((await googleSource.nextOccurrence(CAL, 'class', after))?.id).toBe('class_20261112');
    });
    it('treats an event deleted meanwhile as none', async () => {
      routes.push((c) =>
        c.path === `/calendars/${CAL}/events/old` ? { status: 410, body: { error: { message: 'Gone' } } } : undefined,
      );
      expect(await googleSource.nextOccurrence(CAL, 'old', after)).toBeNull();
    });
  });
});

describe('google calendar: writing events', () => {
  const timed: CalEvent = {
    key: `${CAL}::dentist1`,
    alerts: [],
    calendarId: CAL,
    id: 'dentist1',
    title: 'Dentist',
    allDay: false,
    start: new Date('2026-11-06T16:30'),
    end: new Date('2026-11-06T17:30'),
    editable: true,
  };
  const allDayDraft: EventDraft = {
    title: 'Dentist',
    allDay: true,
    start: new Date('2026-11-06T00:00'),
    end: new Date('2026-11-07T00:00'),
    firstDay: '2026-11-06',
    lastDay: '2026-11-06',
    keepRecurrence: false,
  };

  // PATCH merges nested objects, so switching between timed and all-day must clear the other field.
  it('clears dateTime when a timed event becomes all-day, and date when it becomes timed', async () => {
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'dentist1' } } : undefined));
    await googleSource.update(timed, allDayDraft, 'all');
    expect(calls[0].body.start).toEqual({ date: '2026-11-06', dateTime: null, timeZone: null });
    expect(calls[0].body.end).toEqual({ date: '2026-11-07', dateTime: null, timeZone: null });

    const back: EventDraft = {
      ...allDayDraft,
      allDay: false,
      start: new Date('2026-11-06T09:00'),
      end: new Date('2026-11-06T10:00'),
    };
    await googleSource.update({ ...timed, allDay: true }, back, 'all');
    expect(calls[1].body.start).toEqual({ date: null, dateTime: '2026-11-06T15:00:00.000Z', timeZone: 'America/Chicago' });
    expect(calls[1].body.end).toEqual({ date: null, dateTime: '2026-11-06T16:00:00.000Z', timeZone: 'America/Chicago' });
  });

  describe('this and following', () => {
    const occ: CalEvent = {
      key: `${CAL}::swim_20261121T153000Z`,
      alerts: [],
      calendarId: CAL,
      id: 'swim_20261121T153000Z',
      seriesId: 'swim',
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-21T09:30'),
      end: new Date('2026-11-21T10:15'),
      editable: true,
    };
    const draft: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-21T10:00'),
      end: new Date('2026-11-21T10:45'),
      keepRecurrence: true,
    };
    const master = (recurrence: string[]) =>
      base({
        id: 'swim',
        summary: 'Swim lesson',
        recurrence,
        start: { dateTime: '2026-10-31T09:30:00-05:00', timeZone: 'America/Chicago' },
        end: { dateTime: '2026-10-31T10:15:00-05:00', timeZone: 'America/Chicago' },
      });

    /** The series' instances as Google lists them with showDeleted: Oct 31 to Nov 28, Nov 7 deleted. */
    const swimInstances = ['2026-10-31', '2026-11-07', '2026-11-14', '2026-11-21', '2026-11-28'].map((day) => ({
      id: `swim_${day.replace(/-/g, '')}T153000Z`,
      status: day === '2026-11-07' ? 'cancelled' : 'confirmed',
      recurringEventId: 'swim',
      originalStartTime: { dateTime: `${day}T09:30:00-06:00`, timeZone: 'America/Chicago' },
    }));

    it('continues a COUNT rule with the occurrences it has left', async () => {
      routes.push((c) =>
        c.method === 'GET' && c.path === `/calendars/${CAL}/events/swim`
          ? { body: master(['RRULE:FREQ=WEEKLY;COUNT=10']) }
          : undefined,
      );
      // Oct 31, Nov 7 (cancelled), Nov 14 come before Nov 21.
      routes.push((c) => (c.path === `/calendars/${CAL}/events/swim/instances` ? { body: { items: swimInstances } } : undefined));
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
      expect(await googleSource.update(occ, draft, 'following')).toEqual({ newSeriesId: 'swim2' });
      const post = calls.find((c) => c.method === 'POST')!;
      expect(post.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=7']);
      const patch = calls.find((c) => c.method === 'PATCH')!;
      expect(patch.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20261121T152959Z']);
      // All of a COUNT series' instances, deleted ones too, counted by where the series had them.
      expect(calls.find((c) => c.path.endsWith('/instances'))!.query).toEqual({ showDeleted: 'true', maxResults: '2500' });
    });

    it('keeps an UNTIL rule as it is', async () => {
      routes.push((c) =>
        c.method === 'GET' && c.path === `/calendars/${CAL}/events/swim`
          ? { body: master(['RRULE:FREQ=WEEKLY;UNTIL=20261231']) }
          : undefined,
      );
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
      await googleSource.update(occ, draft, 'following');
      expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20261231']);
      expect(calls.some((c) => c.path.endsWith('/instances'))).toBe(false);
    });

    it('creates the new series first and removes it again when the old one cannot be ended', async () => {
      routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY']) } : undefined));
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { status: 503, body: { error: { message: 'Backend Error' } } } : undefined));
      routes.push((c) => (c.method === 'DELETE' ? { status: 204 } : undefined));
      await expect(googleSource.update(occ, draft, 'following')).rejects.toThrow('503');
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        `GET /calendars/${CAL}/events/swim`,
        `POST /calendars/${CAL}/events`,
        `PATCH /calendars/${CAL}/events/swim`,
        `DELETE /calendars/${CAL}/events/swim2`,
      ]);
    });

    // Saturday's lesson was moved to Monday afternoon on a phone. The series still has it on Saturday,
    // so a cut at the moved day (end of Sunday) would keep it in the old series and show it twice.
    const moved: CalEvent = {
      ...occ,
      originalStart: new Date('2026-11-21T09:30'),
      start: new Date('2026-11-23T16:00'),
      end: new Date('2026-11-23T16:45'),
    };

    it('splits a moved occurrence where the series had it', async () => {
      routes.push((c) => (c.path.endsWith('/instances') ? { body: { items: swimInstances } } : undefined));
      routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY;COUNT=10']) } : undefined));
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
      await googleSource.update(moved, { ...draft, start: moved.start, end: moved.end }, 'following');
      expect(calls.find((c) => c.method === 'PATCH')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20261121T152959Z']);
      expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=7']);
    });

    it('deletes a moved occurrence and the rest from where the series had it', async () => {
      routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY']) } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
      await googleSource.remove(moved, 'following');
      expect(calls.at(-1)!.body).toEqual({ recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20261121T152959Z'] });
    });

    it('carries the guests, color, reminders and time zone over to the new series', async () => {
      const reminders = {
        useDefault: false,
        overrides: [
          { method: 'email', minutes: 1440 },
          { method: 'popup', minutes: 10 },
          { method: 'popup', minutes: 60 },
        ],
      };
      const attendees = [
        { email: CAL, self: true, organizer: true, responseStatus: 'accepted' },
        { email: 'nani@example.co.uk', displayName: 'Nani', responseStatus: 'accepted' },
      ];
      routes.push((c) =>
        c.method === 'GET'
          ? {
              body: base({
                id: 'call',
                summary: 'Call with Nani',
                recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SA'],
                start: { dateTime: '2026-10-31T16:00:00+00:00', timeZone: 'Europe/London' },
                end: { dateTime: '2026-10-31T16:30:00+00:00', timeZone: 'Europe/London' },
                colorId: '5',
                attendees,
                reminders,
                guestsCanModify: true,
                hangoutLink: 'https://meet.google.com/abc-defg-hij',
                description: 'WhatsApp video, Nani calls',
              }),
            }
          : undefined,
      );
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'call2' } } : undefined));
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'call' } } : undefined));
      const callOcc: CalEvent = {
        ...occ,
        key: `${CAL}::call_20261121T160000Z`,
        id: 'call_20261121T160000Z',
        seriesId: 'call',
        title: 'Call with Nani',
        originalStart: new Date('2026-11-21T16:00:00Z'),
        start: new Date('2026-11-21T16:00:00Z'),
        end: new Date('2026-11-21T16:30:00Z'),
      };
      await googleSource.update(
        callOcc,
        { ...draft, title: 'Call with Nani and Nana', start: callOcc.start, end: callOcc.end, keepReminders: true },
        'following',
      );
      const post = calls.find((c) => c.method === 'POST')!.body;
      expect(post).toMatchObject({
        summary: 'Call with Nani and Nana',
        description: 'WhatsApp video, Nani calls',
        colorId: '5',
        attendees,
        reminders,
        guestsCanModify: true,
      });
      expect(post.start).toEqual({ date: null, dateTime: '2026-11-21T16:00:00.000Z', timeZone: 'Europe/London' });
      expect(post.end.timeZone).toBe('Europe/London');
      expect(Object.keys(post)).not.toContain('id');
      expect(Object.keys(post)).not.toContain('etag');
    });
  });

  describe('changing an event keeps what the editor does not show', () => {
    const london: CalEvent = {
      ...timed,
      id: 'call',
      key: `${CAL}::call`,
      start: new Date('2026-11-07T16:00:00Z'),
      end: new Date('2026-11-07T16:30:00Z'),
      timeZone: 'Europe/London',
      endTimeZone: 'Europe/London',
    };
    const draft: EventDraft = {
      title: 'Call with Nani',
      allDay: false,
      start: london.start,
      end: london.end,
      keepRecurrence: true,
      reminderMinutes: 10,
      keepReminders: true,
    };

    it('a timed event keeps its own time zone and its reminders', async () => {
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'call' } } : undefined));
      await googleSource.update(london, draft, 'all');
      expect(calls[0].body.start).toEqual({ date: null, dateTime: '2026-11-07T16:00:00.000Z', timeZone: 'Europe/London' });
      expect(calls[0].body.end).toEqual({ date: null, dateTime: '2026-11-07T16:30:00.000Z', timeZone: 'Europe/London' });
      expect(calls[0].body).not.toHaveProperty('reminders');
      expect(calls[0].body).not.toHaveProperty('recurrence');
    });

    it("a one-off event without a zone that starts to repeat gets the tablet's", async () => {
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'call' } } : undefined));
      const plain = { ...london, timeZone: undefined, endTimeZone: undefined };
      await googleSource.update(plain, { ...draft, keepRecurrence: false, repeat: { every: 1, unit: 'week' } }, 'all');
      expect(calls[0].body.start.timeZone).toBe('America/Chicago');
      expect(calls[0].body.recurrence).toEqual(['RRULE:FREQ=WEEKLY']);
    });

    it('a changed reminder replaces the reminders', async () => {
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'call' } } : undefined));
      await googleSource.update(london, { ...draft, reminderMinutes: 30, keepReminders: false }, 'all');
      expect(calls[0].body.reminders).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] });
    });

    it('a changed repeat keeps the dates deleted on other clients', async () => {
      // Two lessons deleted on an iPhone (CalDAV keeps them as EXDATE lines).
      const exdates = ['EXDATE;TZID=Europe/London:20261114T160000', 'EXDATE;TZID=Europe/London:20261128T160000'];
      const occ: CalEvent = { ...london, id: 'call_20261121T160000Z', key: `${CAL}::call_20261121T160000Z`, seriesId: 'call' };
      routes.push((c) =>
        c.method === 'GET'
          ? {
              body: base({
                id: 'call',
                recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SA', ...exdates],
                start: { dateTime: '2026-10-31T16:00:00+00:00', timeZone: 'Europe/London' },
                end: { dateTime: '2026-10-31T16:30:00+00:00', timeZone: 'Europe/London' },
              }),
            }
          : undefined,
      );
      routes.push((c) => (c.method === 'PATCH' || c.method === 'POST' ? { body: { id: 'call2' } } : undefined));
      const twice = {
        ...draft,
        keepRecurrence: false,
        repeat: { every: 1, unit: 'week' as const, weekdays: [0, 6] as (0 | 6)[] },
      };
      await googleSource.update(occ, twice, 'all');
      expect(calls.find((c) => c.method === 'PATCH')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=SU,SA', ...exdates]);
      calls = [];
      await googleSource.update(occ, twice, 'following');
      expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=SU,SA', ...exdates]);
    });

    it('renaming a whole series from an occurrence changed on a phone keeps the series times', async () => {
      // This Saturday's lesson runs long (9:30 to 11:00, set on a phone); the series is 9:30 to 10:15.
      routes.push((c) =>
        c.method === 'GET'
          ? {
              body: base({
                id: 'swim',
                recurrence: ['RRULE:FREQ=WEEKLY'],
                start: { dateTime: '2026-10-31T09:30:00-05:00', timeZone: 'America/Chicago' },
                end: { dateTime: '2026-10-31T10:15:00-05:00', timeZone: 'America/Chicago' },
              }),
            }
          : undefined,
      );
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
      const long: CalEvent = {
        ...timed,
        id: 'swim_20261121T153000Z',
        key: `${CAL}::swim_20261121T153000Z`,
        seriesId: 'swim',
        originalStart: new Date('2026-11-21T09:30'),
        start: new Date('2026-11-21T09:30'),
        end: new Date('2026-11-21T11:00'),
        timeZone: 'America/Chicago',
      };
      await googleSource.update(long, { ...draft, title: 'Swimming', start: long.start, end: long.end }, 'all');
      const patch = calls.find((c) => c.method === 'PATCH')!.body;
      expect(patch.summary).toBe('Swimming');
      expect(patch).not.toHaveProperty('start');
      expect(patch).not.toHaveProperty('end');
    });

    it('moving a whole series keeps the zone it repeats in', async () => {
      const occ: CalEvent = { ...london, id: 'call_20261121T160000Z', key: `${CAL}::call_20261121T160000Z`, seriesId: 'call' };
      routes.push((c) =>
        c.method === 'GET'
          ? {
              body: base({
                id: 'call',
                recurrence: ['RRULE:FREQ=WEEKLY'],
                start: { dateTime: '2026-10-31T16:00:00+00:00', timeZone: 'Europe/London' },
                end: { dateTime: '2026-10-31T16:30:00+00:00', timeZone: 'Europe/London' },
              }),
            }
          : undefined,
      );
      routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'call' } } : undefined));
      // Half an hour later, every week.
      const later = (d: Date) => new Date(d.getTime() + 30 * 60_000);
      await googleSource.update(occ, { ...draft, start: later(occ.start), end: later(occ.end) }, 'all');
      const patch = calls.find((c) => c.method === 'PATCH')!.body;
      expect(patch.start).toEqual({ date: null, dateTime: '2026-10-31T16:30:00.000Z', timeZone: 'Europe/London' });
    });
  });

  it('gives up on a request Google does not answer, so later syncs are not held up', async () => {
    vi.useFakeTimers();
    try {
      // A connection that died without closing: nothing comes back until the request is aborted.
      vi.stubGlobal(
        'fetch',
        (_url: URL, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
          ),
      );
      const pending = googleSource.listEvents(CAL, new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00'));
      const outcome = pending.then(
        () => 'resolved',
        (e: Error) => e.message,
      );
      await vi.advanceTimersByTimeAsync(29_000);
      expect(await Promise.race([outcome, Promise.resolve('waiting')])).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await outcome).toBe('Google Calendar did not answer in time.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for a new token once when Google refuses the current one', async () => {
    tokens.dropped = [];
    const start = tokens.n;
    routes.push((c) =>
      c.token === `token${start}` ? { status: 401, body: { error: { code: 401, message: 'Invalid Credentials' } } } : undefined,
    );
    routes.push((c) => (c.path === `/calendars/${CAL}/events` ? { body: eventsPage([]) } : undefined));
    await googleSource.listEvents(CAL, new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00'));
    expect(tokens.dropped).toEqual([`token${start}`]);
    expect(calls.map((c) => c.token)).toEqual([`token${start}`, `token${start + 1}`]);
    // A refusal of the new token too is an error, not a loop.
    routes.unshift(() => ({ status: 401, body: { error: { code: 401, message: 'Invalid Credentials' } } }));
    await expect(googleSource.listEvents(CAL, new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00'))).rejects.toThrow(
      'Google Calendar 401',
    );
  });

  it('adds an event under the id the app chose, and a retry updates it instead of adding it twice', async () => {
    const id = newEventId();
    expect(id).toMatch(/^[0-9a-v]{26}$/);
    expect(newEventId()).not.toBe(id);
    const draft: EventDraft = {
      ...allDayDraft,
      allDay: false,
      start: new Date('2026-11-06T09:00'),
      end: new Date('2026-11-06T10:00'),
    };
    routes.push((c) =>
      c.method === 'POST' && calls.filter((x) => x.method === 'POST').length === 1 ? { body: { id } } : undefined,
    );
    routes.push((c) =>
      c.method === 'POST'
        ? { status: 409, body: { error: { code: 409, message: 'The requested identifier already exists.' } } }
        : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id } } : undefined));
    await googleSource.insert(CAL, id, draft, []);
    expect(calls[0].body).toMatchObject({ id, summary: 'Dentist' });
    // The response was lost and the parent taps Add again, with the title fixed.
    await googleSource.insert(CAL, id, { ...draft, title: 'Dentist (Asiyah)' }, []);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /calendars/${CAL}/events`,
      `POST /calendars/${CAL}/events`,
      `PATCH /calendars/${CAL}/events/${id}`,
    ]);
    expect(calls[2].body.summary).toBe('Dentist (Asiyah)');
  });

  it('moves the event a lost save added to another calendar, rather than adding it twice', async () => {
    const SCHOOL = 'school.calendar@group.calendar.google.com';
    const draft: EventDraft = {
      ...allDayDraft,
      allDay: false,
      start: new Date('2026-11-06T09:00'),
      end: new Date('2026-11-06T10:00'),
    };
    const notFound = { status: 404, body: { error: { code: 404, message: 'Not Found' } } };
    // The first save went to the family calendar and landed; its answer was lost. The parent picks School and retries.
    routes.push((c) => (c.path === `/calendars/${CAL}/events/e1/move` ? { body: { id: 'e1' } } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'e1' } } : undefined));
    await googleSource.insert(SCHOOL, 'e1', draft, [CAL]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /calendars/${CAL}/events/e1/move`,
      `PATCH /calendars/${SCHOOL}/events/e1`,
    ]);
    expect(calls[0].query).toEqual({ destination: SCHOOL });
    expect(calls[1].body.summary).toBe('Dentist');

    // The first save never reached Google: nothing to move, so the event is added where the parent chose.
    calls = [];
    routes.unshift((c) => (c.path.endsWith('/move') ? notFound : undefined));
    routes.push((c) => (c.method === 'POST' ? { body: { id: 'e2' } } : undefined));
    await googleSource.insert(SCHOOL, 'e2', draft, [CAL, SCHOOL]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `POST /calendars/${CAL}/events/e2/move`,
      `POST /calendars/${SCHOOL}/events`,
    ]);
  });

  describe('the requests each scope sends', () => {
    const master = base({
      id: 'piano',
      summary: 'Piano',
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'],
      start: { dateTime: '2026-11-02T16:00:00-06:00', timeZone: 'America/Chicago' },
      end: { dateTime: '2026-11-02T16:30:00-06:00', timeZone: 'America/Chicago' },
    });
    const occ = (day: string): CalEvent => ({
      key: `${CAL}::piano_${day.replace(/-/g, '')}T220000Z`,
      alerts: [],
      calendarId: CAL,
      id: `piano_${day.replace(/-/g, '')}T220000Z`,
      seriesId: 'piano',
      originalStart: new Date(`${day}T16:00`),
      title: 'Piano',
      allDay: false,
      start: new Date(`${day}T16:00`),
      end: new Date(`${day}T16:30`),
      editable: true,
      timeZone: 'America/Chicago',
      endTimeZone: 'America/Chicago',
    });
    const draft = (day: string, keep = true): EventDraft => ({
      title: 'Piano',
      allDay: false,
      start: new Date(`${day}T16:15`),
      end: new Date(`${day}T16:45`),
      keepRecurrence: keep,
      keepReminders: true,
      reminderMinutes: undefined,
    });
    const sent = () => calls.map((c) => `${c.method} ${c.path.replace(`/calendars/${CAL}/events`, '')}`);
    beforeEach(() => {
      routes.push((c) => (c.method === 'GET' ? { body: master } : undefined));
      routes.push((c) => (c.method === 'DELETE' ? { status: 204 } : undefined));
      routes.push((c) => (c.method === 'PATCH' || c.method === 'POST' ? { body: { id: 'piano2' } } : undefined));
    });

    it('adds a new repeating event with every field set', async () => {
      await googleSource.insert(
        CAL,
        'new1',
        {
          ...draft('2026-11-09', false),
          keepReminders: false,
          reminderMinutes: null,
          repeat: { every: 1, unit: 'week', weekdays: [3, 1] },
        },
        [],
      );
      expect(calls[0].body).toEqual({
        id: 'new1',
        summary: 'Piano',
        location: '',
        start: { date: null, dateTime: '2026-11-09T22:15:00.000Z', timeZone: 'America/Chicago' },
        end: { date: null, dateTime: '2026-11-09T22:45:00.000Z', timeZone: 'America/Chicago' },
        reminders: { useDefault: false, overrides: [] },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'],
      });
    });

    it('This event patches the occurrence alone, without a recurrence', async () => {
      await googleSource.update(occ('2026-11-11'), draft('2026-11-11'), 'this');
      expect(sent()).toEqual(['PATCH /piano_20261111T220000Z']);
      expect(calls[0].body).toEqual({
        summary: 'Piano',
        location: '',
        start: { date: null, dateTime: '2026-11-11T22:15:00.000Z', timeZone: 'America/Chicago' },
        end: { date: null, dateTime: '2026-11-11T22:45:00.000Z', timeZone: 'America/Chicago' },
      });
    });

    it('This and following from the first occurrence changes the whole series', async () => {
      await googleSource.update(occ('2026-11-02'), draft('2026-11-02'), 'following');
      expect(sent()).toEqual(['GET /piano', 'PATCH /piano']);
      expect(calls[1].body.start.dateTime).toBe('2026-11-02T22:15:00.000Z');
    });

    it('deletes one occurrence, the rest from one, or the series', async () => {
      await googleSource.remove(occ('2026-11-11'), 'this');
      await googleSource.remove(occ('2026-11-11'), 'all');
      await googleSource.remove(occ('2026-11-02'), 'following');
      await googleSource.remove(occ('2026-11-11'), 'following');
      expect(sent()).toEqual([
        'DELETE /piano_20261111T220000Z',
        'DELETE /piano',
        'GET /piano',
        'DELETE /piano',
        'GET /piano',
        'PATCH /piano',
      ]);
      expect(calls.at(-1)!.body).toEqual({ recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261111T215959Z'] });
    });
  });

  it('treats deleting an event that is already gone as done', async () => {
    routes.push((c) =>
      c.method === 'DELETE' ? { status: 410, body: { error: { code: 410, message: 'Resource has been deleted' } } } : undefined,
    );
    await expect(googleSource.remove(timed, 'all')).resolves.toBeUndefined();
  });

  it('still reports other delete failures', async () => {
    routes.push((c) =>
      c.method === 'DELETE' ? { status: 403, body: { error: { code: 403, message: 'Forbidden' } } } : undefined,
    );
    await expect(googleSource.remove(timed, 'all')).rejects.toThrow('Google Calendar 403: Forbidden');
  });
});

describe('google calendar: rate limits', () => {
  // Bodies as the Calendar API's "Handle API errors" guide shows them.
  const googleError = (status: number, domain: string, reason: string, message: string) => ({
    status,
    body: { error: { errors: [{ domain, reason, message }], code: status, message } },
  });
  const limited = (status: 403 | 429, reason = 'rateLimitExceeded') =>
    googleError(status, 'usageLimits', reason, 'Rate Limit Exceeded');
  const range = [new Date('2026-11-01T00:00'), new Date('2026-12-01T00:00')] as const;
  const draft: EventDraft = {
    title: 'Dentist',
    allDay: false,
    start: new Date('2026-11-06T09:00'),
    end: new Date('2026-11-06T10:00'),
    keepRecurrence: false,
  };

  it('fails a background read at once with the wait Google named, without asking again', async () => {
    routes.push(() => limited(403));
    const e = await googleSource.listEvents(CAL, ...range).catch((x) => x);
    expect(e).toBeInstanceOf(RateLimited);
    expect([e.retryAfterMs, calls.length]).toEqual([null, 1]);

    routes.unshift(() => ({ ...limited(429), headers: { 'Retry-After': '120' } }));
    const again = await googleSource.listCalendars().catch((x) => x);
    expect([again instanceof RateLimited, again.retryAfterMs]).toEqual([true, 120_000]);
    expect(again.message).toBe('Google Calendar is busy. Try again in 2 minutes.');
  });

  it('reads the per-user limit as a rate limit too', async () => {
    routes.push(() => limited(403, 'userRateLimitExceeded'));
    await expect(googleSource.listCalendars()).rejects.toBeInstanceOf(RateLimited);
  });

  it('keeps a 403 that is not about the rate an error of its own', async () => {
    const notOrganizer = 'Shared properties can only be changed by the organizer of the event.';
    routes.push(() => googleError(403, 'calendar', 'forbiddenForNonOrganizer', notOrganizer));
    const e = await googleSource.listEvents(CAL, ...range).catch((x) => x);
    expect(e).not.toBeInstanceOf(RateLimited);
    expect([e.message, calls.length]).toEqual([`Google Calendar 403: ${notOrganizer}`, 1]);
    // Calendar usage limits are not lifted by waiting a minute either.
    routes.unshift(() => googleError(403, 'usageLimits', 'quotaExceeded', 'Calendar usage limits exceeded.'));
    const quota = await googleSource.listCalendars().catch((x) => x);
    expect([quota instanceof RateLimited, quota.message]).toEqual([
      false,
      'Google Calendar 403: Calendar usage limits exceeded.',
    ]);
  });

  it('waits a moment and saves again when a save is rate limited, but never for long', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      routes.push((c) => (c.method === 'POST' && n++ === 0 ? limited(403) : undefined));
      routes.push((c) => (c.method === 'POST' ? { body: { id: 'e1' } } : undefined));
      const saved = googleSource.insert(CAL, 'e1', draft, []);
      await vi.advanceTimersByTimeAsync(2_000);
      await saved;
      expect(calls.map((c) => c.method)).toEqual(['POST', 'POST']);

      // Google names a wait longer than a person should watch a spinner for: the save fails at once and says so.
      calls = [];
      routes.unshift(() => ({ ...limited(429), headers: { 'Retry-After': '30' } }));
      const e = await googleSource.insert(CAL, 'e2', draft, []).catch((x) => x);
      expect([e instanceof RateLimited, e.message, calls.length]).toEqual([
        true,
        'Google Calendar is busy. Try again in a minute.',
        1,
      ]);

      // Still limited after the short waits: the save fails rather than spinning on.
      calls = [];
      routes[0] = () => limited(403, 'userRateLimitExceeded');
      const out = googleSource.insert(CAL, 'e3', draft, []).catch((x) => x);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await out).toBeInstanceOf(RateLimited);
      expect(calls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('google calendar: series edits and the occurrences changed elsewhere', () => {
  // Weekly swim lesson on Saturdays at 9:30 (Chicago), from Oct 31.
  const master = (recurrence: string[], allDay = false) =>
    base({
      id: 'swim',
      summary: 'Swim lesson',
      recurrence,
      start: allDay ? { date: '2026-10-31' } : { dateTime: '2026-10-31T09:30:00-05:00', timeZone: 'America/Chicago' },
      end: allDay ? { date: '2026-11-01' } : { dateTime: '2026-10-31T10:15:00-05:00', timeZone: 'America/Chicago' },
    });
  const occ: CalEvent = {
    key: `${CAL}::swim_20261121T153000Z`,
    alerts: [],
    calendarId: CAL,
    id: 'swim_20261121T153000Z',
    seriesId: 'swim',
    originalStart: new Date('2026-11-21T09:30'),
    title: 'Swim lesson',
    allDay: false,
    start: new Date('2026-11-21T09:30'),
    end: new Date('2026-11-21T10:15'),
    editable: true,
    timeZone: 'America/Chicago',
    endTimeZone: 'America/Chicago',
  };
  const patched = () => calls.find((c) => c.method === 'PATCH')!.body;

  it('moves the dates deleted on other clients with a series whose time changes', async () => {
    // Two lessons deleted on an iPhone (local time, as CalDAV writes them) and one in UTC.
    routes.push((c) =>
      c.method === 'GET'
        ? {
            body: master([
              'RRULE:FREQ=WEEKLY;BYDAY=SA',
              'EXDATE;TZID=America/Chicago:20261107T093000,20261114T093000',
              'EXDATE:20261205T153000Z',
            ]),
          }
        : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    // All lessons from 9:30 to 10:00.
    const later: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-21T10:00'),
      end: new Date('2026-11-21T10:45'),
      keepRecurrence: true,
    };
    await googleSource.update(occ, later, 'all');
    expect(patched().recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SA',
      'EXDATE;TZID=America/Chicago:20261107T100000,20261114T100000',
      'EXDATE:20261205T160000Z',
    ]);
  });

  it('moves the series and its deleted dates by wall-clock time when the edit crosses a clock change', async () => {
    // Saturdays at 9:30 from Nov 7 (standard time). The Mar 13 lesson moves to Sunday Mar 14, the day
    // daylight time starts: 23 hours later by the clock on the wall's instant, one day by the wall clock.
    routes.push((c) =>
      c.method === 'GET'
        ? {
            body: base({
              id: 'swim',
              summary: 'Swim lesson',
              recurrence: [
                'RRULE:FREQ=WEEKLY;BYDAY=SA',
                'EXDATE;TZID=America/Chicago:20261121T093000',
                'EXDATE:20261205T153000Z',
              ],
              start: { dateTime: '2026-11-07T09:30:00-06:00', timeZone: 'America/Chicago' },
              end: { dateTime: '2026-11-07T10:15:00-06:00', timeZone: 'America/Chicago' },
            }),
          }
        : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const march: CalEvent = {
      ...occ,
      id: 'swim_20270313T153000Z',
      key: `${CAL}::swim_20270313T153000Z`,
      originalStart: new Date('2027-03-13T09:30'),
      start: new Date('2027-03-13T09:30'),
      end: new Date('2027-03-13T10:15'),
    };
    const sunday: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2027-03-14T09:30'),
      end: new Date('2027-03-14T10:15'),
      keepRecurrence: true,
    };
    await googleSource.update(march, sunday, 'all');
    const body = patched();
    // Sundays at 9:30 from Nov 8, not 8:30.
    expect(new Date(body.start.dateTime)).toEqual(new Date('2026-11-08T09:30'));
    expect(new Date(body.end.dateTime)).toEqual(new Date('2026-11-08T10:15'));
    expect(body.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SU',
      'EXDATE;TZID=America/Chicago:20261122T093000',
      'EXDATE:20261206T153000Z',
    ]);
  });

  it('moves them by days with an all-day series moved to another day', async () => {
    const day: CalEvent = {
      ...occ,
      id: 'swim_20261121',
      key: `${CAL}::swim_20261121`,
      allDay: true,
      originalStart: new Date(2026, 10, 21),
      start: new Date(2026, 10, 21),
      end: new Date(2026, 10, 22),
      timeZone: undefined,
      endTimeZone: undefined,
    };
    routes.push((c) =>
      c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY', 'EXDATE;VALUE=DATE:20261114'], true) } : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const sunday: EventDraft = {
      title: 'Swim lesson',
      allDay: true,
      start: new Date(2026, 10, 22),
      end: new Date(2026, 10, 23),
      firstDay: '2026-11-22',
      lastDay: '2026-11-22',
      keepRecurrence: true,
    };
    await googleSource.update(day, sunday, 'all');
    expect(patched().recurrence).toEqual(['RRULE:FREQ=WEEKLY', 'EXDATE;VALUE=DATE:20261115']);
  });

  it('moves them with the new series when the time changes from one lesson on', async () => {
    // The Dec 5 lesson was deleted on an iPhone; from Nov 21 the lessons are at 10:00.
    routes.push((c) =>
      c.method === 'GET'
        ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=SA', 'EXDATE;TZID=America/Chicago:20261205T093000']) }
        : undefined,
    );
    routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const later: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-21T10:00'),
      end: new Date('2026-11-21T10:45'),
      keepRecurrence: true,
    };
    await googleSource.update(occ, later, 'following');
    expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SA',
      'EXDATE;TZID=America/Chicago:20261205T100000',
    ]);
  });

  it('writes the deleted dates and the end of a series made all-day as dates', async () => {
    // Lessons deleted on an iPhone (local time) and elsewhere (UTC); the series ends Dec 31.
    routes.push((c) =>
      c.method === 'GET'
        ? {
            body: master([
              'RRULE:FREQ=WEEKLY;BYDAY=SA;UNTIL=20270101T055959Z',
              'EXDATE;TZID=America/Chicago:20261107T093000,20261114T093000',
              'EXDATE:20261205T153000Z',
            ]),
          }
        : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const allDay: EventDraft = {
      title: 'Swim lesson',
      allDay: true,
      start: new Date(2026, 10, 21),
      end: new Date(2026, 10, 22),
      firstDay: '2026-11-21',
      lastDay: '2026-11-21',
      keepRecurrence: true,
    };
    await googleSource.update(occ, allDay, 'all');
    const body = patched();
    expect(body.start).toEqual({ date: '2026-10-31', dateTime: null, timeZone: null });
    expect(body.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SA;UNTIL=20261231',
      'EXDATE;VALUE=DATE:20261107,20261114',
      'EXDATE;VALUE=DATE:20261205',
    ]);
  });

  it('writes the deleted dates of an all-day series made timed at the new time, across a clock change', async () => {
    const day: CalEvent = {
      ...occ,
      id: 'swim_20261121',
      key: `${CAL}::swim_20261121`,
      allDay: true,
      originalStart: new Date(2026, 10, 21),
      start: new Date(2026, 10, 21),
      end: new Date(2026, 10, 22),
      timeZone: undefined,
      endTimeZone: undefined,
    };
    // Oct 31 is in daylight time, Nov 14 in standard time.
    routes.push((c) =>
      c.method === 'GET'
        ? { body: master(['RRULE:FREQ=WEEKLY;UNTIL=20261231', 'EXDATE;VALUE=DATE:20261031,20261114'], true) }
        : undefined,
    );
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const timed: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-21T09:30'),
      end: new Date('2026-11-21T10:15'),
      keepRecurrence: true,
    };
    await googleSource.update(day, timed, 'all');
    const body = patched();
    expect(new Date(body.start.dateTime)).toEqual(new Date('2026-10-31T09:30'));
    expect(body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20270101T055959Z', 'EXDATE:20261031T143000Z,20261114T153000Z']);
  });

  it('writes the deleted dates of a new series made all-day from one lesson on as dates', async () => {
    routes.push((c) =>
      c.method === 'GET'
        ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=SA', 'EXDATE;TZID=America/Chicago:20261205T093000']) }
        : undefined,
    );
    routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const allDay: EventDraft = {
      title: 'Swim lesson',
      allDay: true,
      start: new Date(2026, 10, 21),
      end: new Date(2026, 10, 22),
      firstDay: '2026-11-21',
      lastDay: '2026-11-21',
      keepRecurrence: true,
    };
    await googleSource.update(occ, allDay, 'following');
    expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SA',
      'EXDATE;VALUE=DATE:20261205',
    ]);
    // The old series stays timed, its deleted dates as they were.
    expect(patched().recurrence).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=SA;UNTIL=20261121T152959Z',
      'EXDATE;TZID=America/Chicago:20261205T093000',
    ]);
  });

  it('moves a weekly series to the weekday its occurrence moved to (All events)', async () => {
    // Saturday lessons, and the Nov 21 one moved to Monday Nov 23 for every week.
    routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=SA']) } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const monday: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-23T09:30'),
      end: new Date('2026-11-23T10:15'),
      keepRecurrence: true,
    };
    await googleSource.update(occ, monday, 'all');
    expect(patched().recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO']);
  });

  it('moves every weekday of a weekly series with it, and leaves a repeat edited in the editor alone', async () => {
    routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=TH,SA']) } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const sunday: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-22T09:30'),
      end: new Date('2026-11-22T10:15'),
      keepRecurrence: true,
    };
    await googleSource.update(occ, sunday, 'all');
    expect(patched().recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=SU,FR']);

    calls.length = 0;
    routes = [];
    routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=TH,SA']) } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    await googleSource.update(
      occ,
      { ...sunday, keepRecurrence: false, repeat: { every: 1, unit: 'week', weekdays: [0, 3] } },
      'all',
    );
    expect(patched().recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=SU,WE']);
  });

  it('starts the new series on the weekday its first occurrence moved to (This and following)', async () => {
    routes.push((c) => (c.method === 'GET' ? { body: master(['RRULE:FREQ=WEEKLY;BYDAY=SA']) } : undefined));
    routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const friday: EventDraft = {
      title: 'Swim lesson',
      allDay: false,
      start: new Date('2026-11-20T16:00'),
      end: new Date('2026-11-20T16:45'),
      keepRecurrence: true,
    };
    await googleSource.update(occ, friday, 'following');
    expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=FR']);
  });

  it('counts what a COUNT rule has used by where the series had each occurrence', async () => {
    // COUNT=10 from Oct 31; the Nov 28 lesson was moved to Friday Nov 20, before the split at Nov 21.
    const inst = (orig: string, start = orig, status = 'confirmed') =>
      base({
        id: `swim_${orig.replace(/-/g, '')}T153000Z`,
        recurringEventId: 'swim',
        status,
        originalStartTime: { dateTime: `${orig}T09:30:00-06:00`, timeZone: 'America/Chicago' },
        start: { dateTime: `${start}T09:30:00-06:00` },
        end: { dateTime: `${start}T10:15:00-06:00` },
      });
    const all = [
      inst('2026-10-31'),
      inst('2026-11-07', '2026-11-07', 'cancelled'),
      inst('2026-11-14'),
      inst('2026-11-28', '2026-11-20'),
      inst('2026-11-21'),
      inst('2026-12-05'),
    ];
    routes.push((c) =>
      c.method === 'GET' && c.path === `/calendars/${CAL}/events/swim`
        ? { body: master(['RRULE:FREQ=WEEKLY;COUNT=10']) }
        : undefined,
    );
    // Google filters instances by where they are now.
    routes.push((c) =>
      c.path.endsWith('/instances')
        ? {
            body: {
              items: all.filter(
                (i) =>
                  !c.query.timeMax ||
                  new Date((i as unknown as { start: { dateTime: string } }).start.dateTime) < new Date(c.query.timeMax),
              ),
            },
          }
        : undefined,
    );
    routes.push((c) => (c.method === 'POST' ? { body: { id: 'swim2' } } : undefined));
    routes.push((c) => (c.method === 'PATCH' ? { body: { id: 'swim' } } : undefined));
    const draft: EventDraft = { title: 'Swim lesson', allDay: false, start: occ.start, end: occ.end, keepRecurrence: true };
    await googleSource.update(occ, { ...draft, title: 'Swimming' }, 'following');
    // Oct 31, Nov 7 (deleted, still counted) and Nov 14 are before the split: seven are left.
    expect(calls.find((c) => c.method === 'POST')!.body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=7']);
  });
});

describe('changes since a time', () => {
  const since = Date.parse('2026-11-04T17:00:00Z');
  const changes = (items: unknown[], status = 200) => {
    routes.push((c) =>
      c.path === '/users/me/calendarList'
        ? { body: calendarList([{ id: CAL, summary: CAL, accessRole: 'owner', primary: true }]) }
        : undefined,
    );
    routes.push((c) =>
      c.path === `/calendars/${CAL}/events`
        ? status === 200
          ? { body: eventsPage(items) }
          : { status, body: { error: { message: 'The requested minimum modification time lies too far in the past.' } } }
        : undefined,
    );
  };
  const timed = (id: string, over: Record<string, unknown> = {}) =>
    base({
      id,
      summary: id,
      start: { dateTime: '2026-11-10T09:00:00-06:00' },
      end: { dateTime: '2026-11-10T10:00:00-06:00' },
      ...over,
    });

  it('asks for every change since the time, unexpanded and wherever it is in time, only the fields the wall reads', async () => {
    changes([]);
    await googleSource.listCalendars();
    await googleSource.listChanges(CAL, since);
    const q = calls.at(-1)!.query;
    expect(q.updatedMin).toBe('2026-11-04T17:00:00.000Z');
    expect(q).not.toHaveProperty('singleEvents');
    expect(q).not.toHaveProperty('timeMin');
    expect(q).not.toHaveProperty('timeMax');
    expect(q.fields).toMatch(/^items\(id,status,.*updated.*\),nextPageToken$/);
  });

  it('gives events that do not repeat, and takes off the deleted, the declined and an occurrence deleted from its series', async () => {
    changes([
      timed('moved'),
      timed('deleted', { status: 'cancelled' }),
      timed('declined', { attendees: [{ email: CAL, self: true, responseStatus: 'declined' }] }),
      {
        id: 'swim_20261110T150000Z',
        status: 'cancelled',
        recurringEventId: 'swim',
        originalStartTime: { dateTime: '2026-11-10T09:00:00-06:00' },
      },
    ]);
    await googleSource.listCalendars();
    const got = await googleSource.listChanges(CAL, since);
    expect(got.whole).toBe(false);
    expect(got.events.map((e) => e.id)).toEqual(['moved']);
    expect(got.gone).toEqual(['deleted', 'declined', 'swim_20261110T150000Z']);
  });

  it('says to fetch whole for a series changed, or an occurrence of one, and when Google keeps no changes that far back', async () => {
    changes([timed('swim', { recurrence: ['RRULE:FREQ=WEEKLY'] })]);
    await googleSource.listCalendars();
    expect((await googleSource.listChanges(CAL, since)).whole).toBe(true);
    routes = [];
    changes([timed('swim_20261110T150000Z', { recurringEventId: 'swim' })]);
    expect((await googleSource.listChanges(CAL, since)).whole).toBe(true);
    routes = [];
    changes([], 410);
    expect(await googleSource.listChanges(CAL, since)).toEqual({ events: [], gone: [], whole: true });
  });

  it('keeps time by Google’s clock, read from its answers', async () => {
    routes.push(() => ({ body: calendarList([]), headers: { date: new Date(Date.now() + 90_000).toUTCString() } }));
    await googleSource.listCalendars();
    expect(Math.abs(googleSource.now() - (Date.now() + 90_000))).toBeLessThan(2000);
  });
});
