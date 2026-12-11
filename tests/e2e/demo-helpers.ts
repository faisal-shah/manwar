import { expect, type Page } from '@playwright/test';
import { FS, OWNER } from './phone-helpers';

/*
 * The demo household's moving parts, for any spec: its calendar's events
 * (calendar/fake.ts masters in localStorage), what the wall says and
 * plays, and what reached the server.
 */

const CALENDAR_KEY = 'manwar.demoCalendar.v1';

/** A timed demo event (a calendar/fake.ts master): `startMin` after midnight, `durMin` long. */
/** The wall's tab on screen: tabs shown before stay in the page, hidden (app/App.tsx), so scope a tab's own markup to this. */
export const shownTab = '.tab-pane:not([hidden])';

export const demoTimed = (id: string, title: string, day: string, startMin: number, durMin: number, extra: object = {}) => ({
  id,
  calendarId: 'family@demo',
  title,
  allDay: false,
  day,
  startMin,
  durMin,
  days: 1,
  exdates: [],
  overrides: {},
  ...extra,
});

/** An all-day demo event of `days` days. */
export const demoAllDay = (id: string, title: string, day: string, days = 1, extra: object = {}) => ({
  ...demoTimed(id, title, day, 0, 0, extra),
  allDay: true,
  days,
});

/**
 * The demo calendar as `masters`, as a script to run before the app
 * starts: written once per tab, so a reload keeps what a spec changed since
 * (with `setDemoCalendar`).
 */
export function demoCalendarScript(masters: object[]): string {
  const json = JSON.stringify(JSON.stringify(masters));
  return `if (!sessionStorage.getItem('demoCal')) { sessionStorage.setItem('demoCal', '1'); localStorage.setItem('${CALENDAR_KEY}', ${json}); }`;
}

/** Give the page's demo calendar `masters` before it loads. */
export async function seedDemoCalendar(page: Page, masters: object[]): Promise<void> {
  await page.addInitScript(demoCalendarScript(masters));
}

/**
 * Change the page's demo calendar in place (the next fetch, or a reload,
 * reads it). `now` is the app's clock (`?now=` pinned, else the page's),
 * for an edit's `updated`, as the demo source stamps its own writes.
 */
export async function editDemoCalendar(
  page: Page,
  edit: (masters: Record<string, unknown>[], now: number) => void,
): Promise<void> {
  const masters = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!) as Record<string, unknown>[], CALENDAR_KEY);
  edit(masters, await page.evaluate(() => (window as { manwarNow?: () => number }).manwarNow?.() ?? Date.now()));
  await page.evaluate(([key, json]) => localStorage.setItem(key, json), [CALENDAR_KEY, JSON.stringify(masters)] as const);
}

/**
 * What the wall reads aloud (speechSynthesis) and the tones it starts (a
 * chime is four), counted from before the page loads (each load starts
 * over).
 */
export async function listenToWall(page: Page): Promise<{ spoken: () => Promise<string[]>; tones: () => Promise<number> }> {
  await page.addInitScript(() => {
    const w = window as unknown as { __spoken: string[]; __tones: number };
    w.__spoken = [];
    w.__tones = 0;
    // Each reading ends at once (the wall reads its queue one at a time, on each one's end).
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => {
      w.__spoken.push(u.text);
      setTimeout(() => u.onend?.(new Event('end') as SpeechSynthesisEvent), 0);
    };
    speechSynthesis.cancel = () => {};
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      w.__tones++;
      return create.call(this);
    };
  });
  return {
    spoken: () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken),
    tones: () => page.evaluate(() => (window as unknown as { __tones: number }).__tones),
  };
}

/** A collection of a demo household as the server has it (each document's fields, decoded loosely). */
export async function serverDocs(household: string, collection: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${FS}/households/demo-${household}/${collection}?pageSize=300`, { headers: OWNER });
  const body = (await res.json()) as { documents?: { fields: Record<string, unknown> }[] };
  return (body.documents ?? []).map((d) => d.fields);
}

/**
 * Wait until the server has what this page wrote: the demo keeps
 * Firestore in memory (the wall's cache is on disk), so a reload before
 * then loses it.
 */
export async function untilOnServer(household: string, collection: string, has: (docs: Record<string, unknown>[]) => boolean) {
  await expect.poll(async () => has(await serverDocs(household, collection))).toBe(true);
}
