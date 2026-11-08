import { computed, effect, untracked } from '@preact/signals';
import { face, shownFace } from '../../app/face';
import { events } from '../../calendar/engine';
import { endForcedSleep, sleeping } from '../../core/display';
import { playChime } from '../../core/sound';
import { batch, data, householdId, saveSettings, settings, whenConfirmed } from '../../data/store';
import { currentTime, nowMs, today } from '../../lib/clock';
import { minutesOfDay } from '../../lib/date';
import { stored } from '../../lib/stored';
import { plural } from '../../lib/text';
import { notSaved, toast } from '../../ui/overlays';
import { canSpeak, speak } from '../messages/state';
import { dismissalsOf, dueKey, dueReminders, quietAt, speechFor, staleDismissals, type Due } from './logic';

/** The reminders' clock: the start of the current minute (reminders come up on the minute). */
export const reminderNow = computed(() => Math.floor(nowMs.value / 60_000) * 60_000);

/** The calendar reminders up on the wall, newest first (logic.ts dueReminders). */
export const upReminders = computed(() =>
  dueReminders(events.value, reminderNow.value, settings.value.remindersSince, data.dismissedReminders.value),
);

/** In the household's night or sleep window: reminders come up silent and wait to be announced. */
const quietNow = computed(() => quietAt(settings.value, minutesOfDay(new Date(reminderNow.value))));

/**
 * Dismiss `due` on every wall, with Undo in a toast (which puts back what
 * the dismissal documents were before).
 */
export function dismissReminders(due: readonly Due[]): void {
  const before = new Map(data.dismissedReminders.peek().map((d) => [d.id, d]));
  const docs = dismissalsOf(due, currentTime());
  const b = batch();
  docs.forEach((d) => b.put('dismissedReminders', d));
  void b.commit().catch(notSaved('Reminder not dismissed'));
  toast(docs.length === 1 ? 'Reminder dismissed' : `${plural(docs.length, 'reminder')} dismissed`, {
    label: 'Undo',
    run: () => {
      const u = batch();
      for (const d of docs) {
        const was = before.get(d.id);
        if (was) u.put('dismissedReminders', was);
        else u.remove('dismissedReminders', d.id);
      }
      void u.commit().catch(notSaved('Reminder not brought back'));
    },
  });
}

const SPEAK_AFTER_CHIME_MS = 1700;
/**
 * Reminders already announced on this wall (dueKey), kept on the device so
 * a reload or a browser restart does not announce them again. The latest
 * are enough.
 */
const announced = stored<string[]>(
  'manwar.remindersAnnounced.v1',
  [],
  (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'),
);
const ANNOUNCED_KEPT = 100;

/** The wall's side, started once the household is open. */
export function startReminders(): void {
  const hid = householdId.peek();
  void stampSince(hid);
  effect(() => {
    void today.value;
    untracked(() => void pruneDismissals(hid));
  });

  const unannounced = () => upReminders.value.filter((d) => !announced.value.includes(dueKey(d)));
  // Outside quiet hours a reminder not yet announced wakes the wall (ends Sleep now) on the family face.
  effect(() => {
    if (quietNow.value || !unannounced().length) return;
    untracked(() => {
      endForcedSleep();
      face.value = 'family';
    });
  });
  // Announced (a chime, then read aloud) once seen: awake, on the family face (after an athan sequence on screen).
  effect(() => {
    const fresh = unannounced();
    if (!fresh.length || quietNow.value || sleeping.value || shownFace.value !== 'family') return;
    untracked(() => {
      announced.value = [...announced.value, ...fresh.map(dueKey)].slice(-ANNOUNCED_KEPT);
      playChime();
      if (!settings.value.sounds || !canSpeak()) return;
      const text = speechFor(fresh, new Date(currentTime()), settings.value.timeFormat);
      setTimeout(() => speak(text), SPEAK_AFTER_CHIME_MS);
    });
  });
}

/**
 * Once in a household's life, mark when the wall began showing reminders,
 * so the past ones in the calendar's window do not all come up. It waits
 * for the server's settings: a cold cache has no stamp to see.
 */
async function stampSince(hid: string | null): Promise<void> {
  await whenConfirmed(['settings']);
  if (householdId.peek() !== hid || settings.peek().remindersSince !== undefined) return;
  await saveSettings({ remindersSince: currentTime() }).catch((e: unknown) =>
    console.warn('reminders: could not mark the start', e),
  );
}

/** Remove dismissals too old to matter, once the server has answered for them (each day). */
async function pruneDismissals(hid: string | null): Promise<void> {
  await whenConfirmed(['dismissedReminders']);
  if (householdId.peek() !== hid) return;
  const stale = staleDismissals(data.dismissedReminders.peek(), currentTime());
  if (!stale.length) return;
  const b = batch();
  stale.forEach((id) => b.remove('dismissedReminders', id));
  await b.commit().catch((e: unknown) => console.warn('reminders: could not prune dismissals', e));
}
