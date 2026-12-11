import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalEvent, CalendarChanges, CalendarInfo, CalendarSource } from '../../src/calendar/types';
import type { EventMeta, Profile } from '../../src/data/types';

/**
 * The engine between whole fetches: each calendar is fetched whole for its
 * window, then polls ask only what changed since, until an hour has passed
 * or the window moved. Against an in-memory store and a scripted source.
 */

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const storage = new Map<string, string>();
  g.localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };
  g.document = { addEventListener() {}, visibilityState: 'visible' };
  g.window = { addEventListener() {} };
});

vi.mock('../../src/data/store', async () => {
  const { computed, signal } = await import('@preact/signals');
  const { DEFAULT_SETTINGS } = await import('../../src/data/settings');
  const data = { eventMeta: signal<EventMeta[]>([]), profiles: signal<Profile[]>([]) };
  return {
    data,
    settings: signal(DEFAULT_SETTINGS),
    profileById: computed(() => new Map()),
    householdId: signal<string | null>(null),
    put: async () => {},
    remove: async () => {},
    whenConfirmed: async () => {},
    batch: () => ({ remove() {}, commit: async () => {} }),
  };
});

const source = vi.hoisted(() => ({}) as CalendarSource);
vi.mock('../../src/calendar/google', () => ({ googleSource: source }));
// The wall's engine.
vi.mock('../../src/app/layout', () => ({ isPhone: false }));
vi.mock('../../src/data/session', () => ({ googleAccessToken: async () => 'token' }));

const store = await import('../../src/data/store');
const engine = await import('../../src/calendar/engine');
const { DEFAULT_SETTINGS } = await import('../../src/data/settings');

const cal = (id: string): CalendarInfo => ({ id, name: id, color: '#2D7F86', accessRole: 'owner', primary: true });
const at = (days: number, hour = 9) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const ev = (calendarId: string, id: string, days: number, over: Partial<CalEvent> = {}): CalEvent => ({
  key: `${calendarId}::${id}`,
  alerts: [],
  calendarId,
  id,
  title: id,
  allDay: false,
  start: at(days),
  end: at(days, 10),
  editable: true,
  ...over,
});
const nothing = (): CalendarChanges => ({ events: [], gone: [], whole: false });
const shown = () => engine.events.value.map((e) => `${e.calendarId}:${e.id}:${e.title}`).sort();

let whole: string[];
let asked: { cal: string; since: number }[];
let feed: Record<string, CalendarChanges>;
let clock: number;

const lists = (byCal: Record<string, CalEvent[]>) =>
  (source.listEvents = async (id) => {
    whole.push(id);
    return byCal[id] ?? [];
  });

let households = 0;
/** A household opening on the wall (each test its own): its calendars are fetched whole, then the record starts over. */
async function open(byCal: Record<string, CalEvent[]>) {
  lists(byCal);
  store.householdId.value = `h${++households}`;
  await engine.refresh();
  expect(whole.sort()).toEqual(['fam', 'mum']);
  whole = [];
  asked = [];
}

beforeEach(() => {
  whole = [];
  asked = [];
  feed = {};
  clock = 1_000_000;
  store.settings.value = { ...DEFAULT_SETTINGS, hiddenCalendars: [] };
  source.listCalendars = async () => [cal('fam'), cal('mum')];
  source.now = () => clock;
  source.listChanges = async (id, since) => {
    asked.push({ cal: id, since });
    return feed[id] ?? nothing();
  };
  source.nextOccurrence = async () => null;
});

engine.startCalendarSync();

describe('changes between whole fetches', () => {
  it('fetches each calendar whole once, then asks only for changes since the last answer', async () => {
    await open({ fam: [ev('fam', 'dentist', 1)], mum: [ev('mum', 'tea', 2)] });
    clock = 2_000_000;
    await engine.refresh();
    expect(whole).toEqual([]);
    // From the source's clock when the whole fetch was asked, less the overlap for a change listed late.
    expect(asked).toEqual([
      { cal: 'fam', since: 1_000_000 - 120_000 },
      { cal: 'mum', since: 1_000_000 - 120_000 },
    ]);
    await engine.refresh();
    expect(asked.slice(2).map((a) => a.since)).toEqual([2_000_000 - 120_000, 2_000_000 - 120_000]);
    expect(shown()).toEqual(['fam:dentist:dentist', 'mum:tea:tea']);
  });

  it('puts a changed event in place, adds a new one, and takes a gone one and a deleted series off', async () => {
    await open({
      fam: [
        ev('fam', 'dentist', 1),
        ev('fam', 'party', 3),
        ev('fam', 'swim_1', 1, { seriesId: 'swim' }),
        ev('fam', 'swim_8', 8, { seriesId: 'swim' }),
      ],
    });
    feed.fam = {
      events: [ev('fam', 'dentist', 2, { title: 'Dentist (moved)' }), ev('fam', 'picnic', 4)],
      gone: ['party', 'swim'],
      whole: false,
    };
    await engine.refresh();
    expect(shown()).toEqual(['fam:dentist:Dentist (moved)', 'fam:picnic:picnic']);
    // In start order, as a whole fetch gives them.
    expect(engine.events.value.map((e) => e.id)).toEqual(['dentist', 'picnic']);
  });

  it('takes an event moved out of the window off the wall, and its series when a series became one event', async () => {
    await open({
      fam: [ev('fam', 'trip', 5), ev('fam', 'club_1', 1, { seriesId: 'club' }), ev('fam', 'club_8', 8, { seriesId: 'club' })],
    });
    feed.fam = { events: [ev('fam', 'trip', 400), ev('fam', 'club', 1, { title: 'Club once' })], gone: [], whole: false };
    await engine.refresh();
    expect(shown()).toEqual(['fam:club:Club once']);
  });

  it('fetches a calendar whole when its feed cannot say it all (a series changed), the others from their feeds', async () => {
    await open({ fam: [ev('fam', 'a', 1)], mum: [ev('mum', 'b', 1)] });
    feed.fam = { events: [], gone: [], whole: true };
    await engine.refresh();
    expect(whole).toEqual(['fam']);
    // And from then on its changes again.
    feed.fam = nothing();
    await engine.refresh();
    expect(whole).toEqual(['fam']);
  });

  it('fetches whole again after an hour, and when the window moves', async () => {
    await open({ fam: [], mum: [] });
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now + 61 * 60_000);
    await engine.refresh();
    spy.mockRestore();
    expect(whole.sort()).toEqual(['fam', 'mum']);
    whole = [];
    // A view asking for days past the window widens it.
    const far = new Date();
    far.setFullYear(far.getFullYear() + 2);
    const iso = far.toISOString().slice(0, 10) as `${number}-${number}-${number}`;
    const release = engine.ensureRange(iso, iso);
    await engine.refresh();
    expect(whole.sort()).toEqual(['fam', 'mum']);
    release();
  });

  it('asks a calendar that failed for its changes from its last answer, and keeps its events meanwhile', async () => {
    await open({ fam: [ev('fam', 'a', 1)], mum: [] });
    source.listChanges = async (id, since) => {
      asked.push({ cal: id, since });
      if (id === 'fam') throw new TypeError('Failed to fetch');
      return nothing();
    };
    clock = 5_000_000;
    await engine.refresh();
    expect(shown()).toEqual(['fam:a:a']);
    source.listChanges = async (id, since) => {
      asked.push({ cal: id, since });
      return nothing();
    };
    asked = [];
    await engine.refresh();
    expect(asked.find((a) => a.cal === 'fam')?.since).toBe(1_000_000 - 120_000);
    expect(asked.find((a) => a.cal === 'mum')?.since).toBe(5_000_000 - 120_000);
  });

  it('fetches a calendar shown again whole', async () => {
    await open({ fam: [ev('fam', 'a', 1)], mum: [ev('mum', 'b', 1)] });
    store.settings.value = { ...store.settings.value, hiddenCalendars: ['mum'] };
    expect(shown()).toEqual(['fam:a:a']);
    whole = [];
    store.settings.value = { ...store.settings.value, hiddenCalendars: [] };
    await engine.refresh();
    expect(whole).toEqual(['mum']);
    expect(shown()).toEqual(['fam:a:a', 'mum:b:b']);
  });
});
