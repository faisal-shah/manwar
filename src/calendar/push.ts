import { effect, untracked } from '@preact/signals';
import { doc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { isPhone } from '../app/layout';
import { db, functions } from '../data/firebase';
import { householdId, settings } from '../data/store';
import { calendars, pushed, refresh } from './engine';
import { isHolidayCalendar } from './types';

/**
 * Calendar push. Google tells the Functions when a watched calendar
 * changes, and they stamp `households/{hid}/sync/calendar` (`changedAt`);
 * the wall and its phones listen and fetch the changes. The document also
 * says which calendars are watched and until when (`pushed`), which slows
 * the engine's poll to a safety net. The wall asks for the calendars it
 * shows to be watched (watchCalendars): as it starts, when they change, and
 * every few hours, as a channel lasts a week.
 */

/** Google sends a notice or two for one change: one fetch answers them. */
const NOTICE_DELAY_MS = 1500;
const WATCH_EVERY_MS = 6 * 3600_000;
const RETRY_MS = 60_000;
const WATCH_RETRY_MS = 5 * 60_000;

export function startCalendarPush(): void {
  let stop: (() => void) | null = null;
  effect(() => {
    const hid = householdId.value;
    stop?.();
    stop = hid ? follow(hid) : null;
    pushed.value = null;
  });
  if (!isPhone) keepWatched();
}

/** What the sync document says is watched (outside input: written by the Functions, read with care). */
function readPushed(d: Record<string, unknown>): { watched: string[]; until: number } | null {
  const { watched, until } = d;
  if (!Array.isArray(watched) || !watched.every((id) => typeof id === 'string') || typeof until !== 'number') return null;
  return { watched, until };
}

const UNSEEN = Symbol('unseen');

/** Listen to the household's sync document; a change stamped after the first answer fetches. */
function follow(hid: string): () => void {
  let seen: unknown = UNSEEN;
  let over = false;
  let unsubscribe: (() => void) | null = null;
  let notice: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    unsubscribe = onSnapshot(
      doc(db, 'households', hid, 'sync', 'calendar'),
      (snap) => {
        const d = snap.data() ?? {};
        pushed.value = readPushed(d);
        // The first answer is what was already there (the start fetches anyway); one after a listener came back is news.
        if (seen !== UNSEEN && d.changedAt !== seen) {
          clearTimeout(notice);
          notice = setTimeout(() => void refresh(), NOTICE_DELAY_MS);
        }
        seen = d.changedAt;
      },
      (e) => {
        // Firestore ends a listener on an error: polling every three minutes until it is back.
        console.warn('calendar push: listener failed', e);
        pushed.value = null;
        retry = setTimeout(() => !over && open(), RETRY_MS);
      },
    );
  };
  open();
  return () => {
    over = true;
    unsubscribe?.();
    clearTimeout(notice);
    clearTimeout(retry);
  };
}

const watchCalendars = httpsCallable<{ calendars: string[] }, { watched: string[]; until: number }>(functions, 'watchCalendars');

/** The wall keeps the calendars it shows watched, holiday calendars aside (Google watches none). */
function keepWatched(): void {
  let asked = '';
  let retry: ReturnType<typeof setTimeout> | undefined;
  const watch = (again: boolean) => {
    const hid = householdId.peek();
    const cals = calendars.peek();
    if (!hid || !cals.length) return;
    const hidden = settings.peek().hiddenCalendars;
    const ids = cals
      .filter((c) => !hidden.includes(c.id) && !isHolidayCalendar(c.id))
      .map((c) => c.id)
      .sort();
    const key = `${hid}|${ids.join('|')}`;
    if (!again && key === asked) return;
    asked = key;
    clearTimeout(retry);
    watchCalendars({ calendars: ids }).catch((e: unknown) => {
      console.warn('calendar push: could not watch the calendars', e);
      if (asked === key) asked = '';
      retry = setTimeout(() => watch(false), WATCH_RETRY_MS);
    });
  };
  effect(() => {
    void calendars.value;
    void settings.value.hiddenCalendars;
    void householdId.value;
    untracked(() => watch(false));
  });
  setInterval(() => watch(true), WATCH_EVERY_MS);
}
