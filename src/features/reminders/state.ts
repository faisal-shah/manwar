import { computed, effect, untracked } from '@preact/signals';
import { face, prayerSequence, prayerSettled, shownFace } from '../../app/face';
import { answeredAt, calendars, events } from '../../calendar/engine';
import { holdAwake, sleeping } from '../../core/display';
import { canSpeak, playChime, speak, stopSpeaking } from '../../core/sound';
import { batch, data, fieldChanges, householdId, settings, whenConfirmed } from '../../data/store';
import type { Reminder } from '../../data/types';
import { currentTime, nowMs, today } from '../../lib/clock';
import { minutesOfDay } from '../../lib/date';
import { stored } from '../../lib/stored';
import { plural } from '../../lib/text';
import { notSaved, swallowRestOfTap, toast } from '../../ui/overlays';
import {
  cameUp,
  trackDefaults,
  type DefaultsSeen,
  NOTICE_GRACE_MS,
  quietAt,
  REMINDER_KEPT_MS,
  remindersUp,
  speechFor,
  staleReminders,
  toAnnounce,
  type Up,
} from './logic';

/** The reminders' clock: the start of the current minute (reminders come up on the minute). */
export const reminderNow = computed(() => Math.floor(nowMs.value / 60_000) * 60_000);

const sameRows = (a: readonly Up[], b: readonly Up[]) =>
  a.length === b.length && a.every((r, i) => r.id === b[i].id && r.ev === b[i].ev && r.ids.length === b[i].ids.length);
let lastRows: Up[] = [];
/**
 * The rows of the wall's reminder card, newest first (logic.ts
 * remindersUp). The same list while nothing in it changed, so what follows
 * it does not run again each minute.
 */
let latestNow = 0;
export const upReminders = computed(() => {
  latestNow = Math.max(latestNow, reminderNow.value);
  const rows = remindersUp(data.reminders.value, events.value, reminderNow.value, latestNow);
  if (!sameRows(rows, lastRows)) lastRows = rows;
  return lastRows;
});

/** In the household's night or sleep window: reminders come up silent and wait to be announced. */
const quietNow = computed(() => quietAt(settings.value, minutesOfDay(new Date(reminderNow.value))));

/** Dismiss `rows` on every wall (each with all its reminders up), with Undo in a toast. */
export function dismissReminders(rows: readonly Up[]): void {
  const ids = rows.flatMap((r) => r.ids);
  const b = batch();
  ids.forEach((id) => b.patch('reminders', id, { dismissedAt: currentTime() }));
  void b.commit().catch(notSaved('Reminder not dismissed'));
  // A reading stops once every row it reads out is dismissed.
  const gone = new Set(rows.map((r) => r.id));
  const left = new Set(
    upReminders
      .peek()
      .filter((r) => !gone.has(r.id))
      .map((r) => r.id),
  );
  stopSpeaking('reminder', (about) => about.some((id) => left.has(id)));
  // The rows move up under the finger: the rest of a double tap dismisses nothing more.
  swallowRestOfTap();
  toast(rows.length === 1 ? 'Reminder dismissed' : `${plural(rows.length, 'reminder')} dismissed`, {
    label: 'Undo',
    run: () => {
      const u = batch();
      ids.forEach((id) => u.patch('reminders', id, fieldChanges({ dismissedAt: undefined }) as Partial<Reminder>));
      void u.commit().catch(notSaved('Reminder not brought back'));
    },
  });
}

/** Up to when a wall has written down its household's reminders. */
interface Looked {
  hid: string;
  at: number;
}
/**
 * Where this wall has looked to, kept on the device: back on after being
 * off, it looks again from here. A new wall, or one that served another
 * household, starts from now.
 */
const lookedTo = stored<Looked | null>(
  'manwar.remindersLooked.v1',
  null,
  (v): v is Looked | null =>
    v === null || (typeof v === 'object' && typeof (v as Looked).hid === 'string' && Number.isFinite((v as Looked).at)),
);

/**
 * Each calendar's default reminders as this wall last saw them, and since
 * when, per household (logic.ts trackDefaults): a change there moves the
 * reminders of every event on them, which their `updated` does not show.
 */
const defaultsSeen = stored<{ hid: string; calendars: DefaultsSeen } | null>(
  'manwar.reminderDefaults.v1',
  null,
  (v): v is { hid: string; calendars: DefaultsSeen } | null =>
    v === null ||
    (typeof v === 'object' &&
      typeof (v as { hid?: unknown }).hid === 'string' &&
      typeof (v as { calendars?: unknown }).calendars === 'object' &&
      (v as { calendars: unknown }).calendars !== null &&
      !Array.isArray((v as { calendars: unknown }).calendars) &&
      Object.values((v as { calendars: object }).calendars).every(
        (c) => Array.isArray(c?.alerts) && c.alerts.every(Number.isFinite) && Number.isFinite(c?.since),
      )),
);

interface Heard {
  id: string;
  at: number;
}
/** Reminders announced on this wall, kept on the device so a reload does not announce them again. */
const announced = stored<Heard[]>(
  'manwar.remindersAnnounced.v1',
  [],
  (v): v is Heard[] =>
    Array.isArray(v) && v.every((x) => typeof x?.id === 'string' && typeof x?.at === 'number' && Number.isFinite(x.at)),
);
const SPEAK_AFTER_CHIME_MS = 1700;

/**
 * The wall's side, started once the household is open (after the calendar
 * sync), for each household the wall serves in turn (a reconnect may
 * change it in place). It writes and announces only once the server has
 * answered for the reminders: a wall's cache from before it was off would
 * show, and announce, reminders another wall dismissed since.
 */
export function startReminders(): void {
  effect(() => {
    void today.value;
    untracked(() => void pruneReminders());
  });
  effect(() => {
    const hid = householdId.value;
    if (!hid) return;
    const stops: (() => void)[] = [];
    let on = true;
    void whenConfirmed(['reminders']).then(() => {
      if (on) stops.push(noticeReminders(hid), announceReminders());
    });
    return () => {
      on = false;
      stops.forEach((stop) => stop());
    };
  });
}

/**
 * Write down the reminders that came up (logic.ts cameUp) since this wall
 * last looked, less NOTICE_GRACE_MS, once a fetch has brought the events
 * on this page (the offline snapshot may be out of date). The mark moves
 * on only to the last fetch that answered, so a wall offline, frozen or
 * held back by Google looks again over that time with the events the next
 * fetch brings; it follows the clock back when the clock is set back.
 * Every wall writes the same documents (an id from the event and the
 * time), and a merge keeps a dismissal another wall made.
 */
function noticeReminders(hid: string): () => void {
  const last = lookedTo.peek();
  let mark = last && last.hid === hid ? last.at : currentTime();
  const seen = defaultsSeen.peek();
  let defaults: DefaultsSeen = seen && seen.hid === hid ? seen.calendars : {};
  return effect(() => {
    const now = reminderNow.value;
    const evs = events.value;
    const cals = calendars.value;
    const fetched = answeredAt.value;
    untracked(() => {
      if (fetched === null) return;
      const tracked = trackDefaults(defaults, cals, currentTime());
      // Stored only when it changed: this runs every minute.
      if (JSON.stringify(tracked) !== JSON.stringify(defaults)) defaultsSeen.value = { hid, calendars: tracked };
      defaults = tracked;
      mark = Math.min(mark, now);
      const from = Math.max(mark - NOTICE_GRACE_MS, now - REMINDER_KEPT_MS);
      const have = new Set(data.reminders.value.map((r) => r.id));
      const fresh = cameUp(evs, from, now, defaults).filter((r) => !have.has(r.id));
      if (fresh.length) {
        const b = batch();
        fresh.forEach((r) => b.upsert('reminders', r.id, r));
        void b.commit().catch((e: unknown) => console.warn('reminders: could not write down', e));
      }
      mark = Math.max(mark, Math.min(now, fetched));
      const was = lookedTo.peek();
      if (was?.hid !== hid || was.at !== mark) lookedTo.value = { hid, at: mark };
    });
  });
}

/**
 * Announce each row once on this wall (logic.ts toAnnounce). Outside quiet
 * hours and the athan sequence, a row to announce wakes the wall as a tap
 * does (Sleep now resumes once the wall is left alone) and brings the
 * family face, once; it is announced once seen (awake, the family face
 * shown): one chime, then, a moment later, the rows still up read aloud
 * together. A row counts as announced when its reading is queued, so a
 * reload between the chime and then announces it again.
 */
function announceReminders(): () => void {
  const woken = new Set<string>();
  const chimed = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const stop = effect(() => {
    const rows = upReminders.value;
    const quiet = quietNow.value;
    const sequence = prayerSequence.value;
    const settled = prayerSettled.value;
    void sleeping.value;
    void shownFace.value;
    untracked(() => {
      if (quiet || sequence || !settled) return;
      const now = reminderNow.value;
      const heard = new Set([...announced.value.map((h) => h.id), ...chimed]);
      const due = toAnnounce(rows, heard, now);
      if (!due.length) return;
      if (due.some((r) => !woken.has(r.id))) {
        due.forEach((r) => woken.add(r.id));
        holdAwake();
        face.value = 'family';
      }
      if (sleeping.value || shownFace.value !== 'family') return;
      due.forEach((r) => chimed.add(r.id));
      playChime();
      const t = setTimeout(() => {
        timers.delete(t);
        announced.value = [
          ...announced.value.filter((h) => h.at >= currentTime() - REMINDER_KEPT_MS),
          ...due.map((r) => ({ id: r.id, at: r.at })),
        ];
        // Dismissed since the chime: not read.
        const up = new Set(upReminders.value.map((r) => r.id));
        const still = due.filter((r) => up.has(r.id));
        if (!still.length || !settings.value.sounds || !canSpeak()) return;
        const text = speechFor(still, new Date(reminderNow.value), settings.value.timeFormat);
        speak(text, { kind: 'reminder', about: still.map((r) => r.id) });
      }, SPEAK_AFTER_CHIME_MS);
      timers.add(t);
    });
  });
  return () => {
    stop();
    timers.forEach(clearTimeout);
  };
}

/** Remove the household's reminders too old to show, once the server has answered for them (each day). */
async function pruneReminders(): Promise<void> {
  const hid = householdId.peek();
  await whenConfirmed(['reminders']);
  if (!hid || householdId.peek() !== hid) return;
  const stale = staleReminders(data.reminders.value, currentTime());
  if (!stale.length) return;
  const b = batch();
  stale.forEach((id) => b.remove('reminders', id));
  await b.commit().catch((e: unknown) => console.warn('reminders: could not prune', e));
}
