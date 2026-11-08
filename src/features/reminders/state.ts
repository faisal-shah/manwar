import { computed, effect, untracked } from '@preact/signals';
import { face, shownFace } from '../../app/face';
import { events, loadedRange } from '../../calendar/engine';
import { holdAwake, sleeping } from '../../core/display';
import { canSpeak, playChime, speak } from '../../core/sound';
import { batch, data, fieldChanges, householdId, settings, whenConfirmed } from '../../data/store';
import type { Reminder } from '../../data/types';
import { currentTime, nowMs, today } from '../../lib/clock';
import { minutesOfDay } from '../../lib/date';
import { stored } from '../../lib/stored';
import { plural } from '../../lib/text';
import { notSaved, swallowRestOfTap, toast } from '../../ui/overlays';
import {
  cameUp,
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
export const upReminders = computed(() => {
  const rows = remindersUp(data.reminders.value, events.value, reminderNow.value);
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

/**
 * Up to when this wall has written down the reminders that came up
 * (`cameUp`), kept on the device: a wall that was off catches up from here
 * when it starts. A new wall starts from now.
 */
const checkedUpTo = stored<number>('manwar.remindersChecked.v1', 0, (v): v is number => typeof v === 'number' && v > 0);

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

/** The wall's side, started once the household is open (after the calendar sync). */
export function startReminders(): void {
  const hid = householdId.peek();
  noticeReminders();
  effect(() => {
    void today.value;
    untracked(() => void pruneReminders(hid));
  });
  announceReminders();
}

/**
 * Write down each reminder whose time passed since this wall last looked
 * (less NOTICE_GRACE_MS, for an event the calendar's polling brings late),
 * from the events the wall has. The mark moves on only once the calendar
 * has been fetched since the page opened, so a start from the offline
 * snapshot does not skip what the fetch brings. Every wall writes the same
 * documents (an id from the event and the time), and a merge keeps a
 * dismissal another wall made.
 */
function noticeReminders(): void {
  if (!checkedUpTo.peek()) checkedUpTo.value = currentTime();
  const opened = loadedRange.peek();
  effect(() => {
    const now = reminderNow.value;
    const evs = events.value;
    const fetched = loadedRange.value !== opened && loadedRange.value !== null;
    untracked(() => {
      const from = Math.max(Math.min(checkedUpTo.value, now) - NOTICE_GRACE_MS, now - REMINDER_KEPT_MS);
      const have = new Set(data.reminders.value.map((r) => r.id));
      const fresh = cameUp(evs, from, now).filter((r) => !have.has(r.id));
      if (fresh.length) {
        const b = batch();
        fresh.forEach((r) => b.upsert('reminders', r.id, r));
        void b.commit().catch((e: unknown) => console.warn('reminders: could not write down', e));
      }
      if (fetched) checkedUpTo.value = now;
    });
  });
}

/**
 * Announce each row once on this wall (logic.ts toAnnounce). Outside quiet
 * hours, a row to announce wakes the wall as a tap does (Sleep now resumes
 * once the wall is left alone) and brings the family face, once; it is
 * announced once seen (awake, the family face shown, after an athan
 * sequence on screen): one chime, then the rows read aloud together.
 */
function announceReminders(): void {
  const woken = new Set<string>();
  effect(() => {
    const rows = upReminders.value;
    const quiet = quietNow.value;
    void sleeping.value;
    void shownFace.value;
    untracked(() => {
      const now = reminderNow.value;
      const due = toAnnounce(rows, new Set(announced.value.map((h) => h.id)), now);
      if (!due.length || quiet) return;
      if (due.some((r) => !woken.has(r.id))) {
        due.forEach((r) => woken.add(r.id));
        holdAwake();
        face.value = 'family';
      }
      if (sleeping.value || shownFace.value !== 'family') return;
      announced.value = [
        ...announced.value.filter((h) => h.at >= now - REMINDER_KEPT_MS),
        ...due.map((r) => ({ id: r.id, at: r.at })),
      ];
      playChime();
      if (!settings.value.sounds || !canSpeak()) return;
      const text = speechFor(due, new Date(now), settings.value.timeFormat);
      setTimeout(() => speak(text, { kind: 'reminder' }), SPEAK_AFTER_CHIME_MS);
    });
  });
}

/** Remove reminders too old to show, once the server has answered for them (each day). */
async function pruneReminders(hid: string | null): Promise<void> {
  await whenConfirmed(['reminders']);
  if (householdId.peek() !== hid) return;
  const stale = staleReminders(data.reminders.value, currentTime());
  if (!stale.length) return;
  const b = batch();
  stale.forEach((id) => b.remove('reminders', id));
  await b.commit().catch((e: unknown) => console.warn('reminders: could not prune', e));
}
