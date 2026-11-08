import { expect, test, type Page } from '@playwright/test';
import { demoAllDay, demoTimed, editDemoCalendar, listenToWall, seedDemoCalendar, untilOnServer } from './demo-helpers';
import { face, openWall, writeFields } from './prayer-helpers';

/** A demo event at `hhmm` with its reminder `minutes` before. */
const timed = (id: string, title: string, day: string, hhmm: string, minutes: number | null, extra: object = {}) => {
  const [h, m] = hhmm.split(':').map(Number);
  return demoTimed(id, title, day, h * 60 + m, 60, { reminderMinutes: minutes, ...extra });
};
const allDay = (id: string, title: string, day: string, minutes: number) =>
  demoAllDay(id, title, day, 1, { reminderMinutes: minutes });
const calendar = seedDemoCalendar;
const listen = listenToWall;
const dismissedOnServer = (household: string, count: number) =>
  untilOnServer(household, 'reminders', (docs) => docs.filter((d) => 'dismissedAt' in d).length === count);

/*
 * Calendar reminders on the wall (features/reminders): the demo calendar's
 * events carry their reminder. A wall writes a reminder down as its time
 * passes, and on its first start looks back NOTICE_GRACE_MS (15 minutes),
 * so a spec opening a few minutes after a reminder's time sees it up. Times
 * keep clear of the prayer times of the specs' place (Chicago).
 */

const card = (page: Page, name: string | RegExp = /reminder/i) => page.getByRole('dialog', { name });

test('a reminder stays over the family face until dismissed, and is announced once', async ({ page }) => {
  const sound = await listen(page);
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { household, errors } = await openWall(page, '2026-11-04T10:05', {}, { face: 'family', place: null });
  const reminder = card(page, 'Reminder');
  await expect(reminder).toContainText('Dentist');
  await expect(reminder).toContainText('Today at 10:30 AM · in 25 min');
  await expect.poll(sound.spoken).toEqual(['Reminder: Dentist, today at 10:30 AM.']);
  expect(await sound.tones()).toBe(4);

  // A reload (an update) shows it without announcing it again.
  await page.reload();
  await expect(reminder).toContainText('Dentist');
  await page.waitForTimeout(2500);
  expect(await sound.spoken()).toEqual([]);
  expect(await sound.tones()).toBe(0);

  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await expect(reminder).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(reminder).toContainText('Dentist');
  await page.waitForTimeout(500);
  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await expect(reminder).toHaveCount(0);
  // Dismissed for the household: it stays away after a reload.
  await dismissedOnServer(household, 1);
  await page.reload();
  await expect(page.locator('.shell')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a wall back on catches up: reminders stack newest first, past events included, and only recent ones are read', async ({
  page,
}) => {
  const sound = await listen(page);
  await calendar(page, [
    timed('dentist', 'Dentist', '2026-11-04', '10:30', 30),
    timed('swim', 'Swim', '2026-11-04', '10:15', 10),
    allDay('homework', 'Homework due', '2026-11-03', 540),
  ]);
  const { household, errors } = await openWall(page, '2026-11-04T10:06', {}, { face: 'family', place: null });
  await expect(card(page, '2 reminders')).toBeVisible();
  await expect.poll(sound.spoken).toEqual(['Reminders: Swim, today at 10:15 AM. Dentist, today at 10:30 AM.']);
  // Say this wall had been off since Nov 2 in the morning: back on, it looks again from there.
  await untilOnServer(household, 'reminders', (docs) => docs.length === 2);
  await page.evaluate(
    (hid) =>
      localStorage.setItem('manwar.remindersLooked.v1', JSON.stringify({ hid, at: Date.parse('2026-11-02T08:00:00-06:00') })),
    `demo-${household}`,
  );
  await page.reload();
  const stack = card(page, '3 reminders');
  await expect(stack.locator('.reminder-title')).toHaveText(['Swim', 'Dentist', 'Homework due']);
  await expect(stack.locator('.reminder-when').nth(2)).toHaveText('Yesterday');
  // Homework's came up two days ago: shown, not read out; the others were read already.
  await page.waitForTimeout(2500);
  expect(await sound.spoken()).toEqual([]);

  await stack.locator('.reminder-row', { hasText: 'Swim' }).getByRole('button', { name: 'Dismiss' }).click();
  const two = card(page, '2 reminders');
  await expect(two.locator('.reminder-title')).toHaveText(['Dentist', 'Homework due']);
  await page.waitForTimeout(500);
  await two.getByRole('button', { name: 'Dismiss all' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator('.toast', { hasText: '2 reminders dismissed' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a double tap on Dismiss dismisses one reminder', async ({ page }) => {
  await calendar(
    page,
    Array.from({ length: 8 }, (_, i) =>
      timed(`e${i}`, `Event ${i}`, '2026-11-04', `10:${String(30 + i).padStart(2, '0')}`, 30 + i),
    ),
  );
  const { errors } = await openWall(page, '2026-11-04T10:05', {}, { face: 'family', place: null });
  await expect(card(page, '8 reminders')).toBeVisible();
  await card(page).locator('.reminder-dismiss').first().dblclick();
  await expect(card(page, '7 reminders')).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(card(page, '7 reminders')).toBeVisible();
  expect(errors).toEqual([]);
});

test('an edit that moves a series’ reminders into the past brings none of them up', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-04T10:05:00-06:00') });
  // A daily medicine since Oct 20, with its reminder half an hour before.
  await calendar(page, [timed('med', 'Medicine', '2026-10-20', '10:30', 30, { repeat: { every: 1, unit: 'day' } })]);
  const { household, errors } = await openWall(page, '', {}, { face: 'family', place: null });
  const reminder = card(page, 'Reminder');
  await expect(reminder).toContainText('Medicine');
  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await expect(card(page)).toHaveCount(0);
  await dismissedOnServer(household, 1);

  // The series' reminder becomes 15 minutes: every past day's moves later, into the past. Meanwhile a phone
  // added Snack at 10:00, whose reminder came up at 10:05 before the wall heard of it.
  await editDemoCalendar(page, (ms, now) => {
    Object.assign(ms[0], { reminderMinutes: 15, updated: now });
    ms.push({ ...timed('snack', 'Snack', '2026-11-04', '10:35', 30), updated: Date.parse('2026-11-04T10:00:00-06:00') });
  });
  await page.reload();
  // The wall looked again (Snack came up), and none of the medicine's past reminders did.
  await expect(card(page, 'Reminder')).toContainText('Snack', { timeout: 30_000 });
  await expect(card(page, 'Reminder')).not.toContainText('Medicine');
  await card(page, 'Reminder').getByRole('button', { name: 'Dismiss' }).click();
  await expect(card(page)).toHaveCount(0);
  // Today's new reminder comes up at its time, once.
  await page.clock.fastForward('10:00');
  await expect(card(page, 'Reminder')).toContainText('Medicine');
  expect(errors).toEqual([]);
});

test('a reminder brings the family face over the prayer face, which the wall rests on again once it is dismissed', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-11-04T09:58:30-06:00') });
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { errors } = await openWall(page, '', {}, { face: 'prayer', wall: { restingFace: 'prayer' } });
  await expect(card(page)).toHaveCount(0);
  await page.clock.fastForward('01:40');
  const reminder = card(page, 'Reminder');
  await expect(reminder).toContainText('Dentist');
  await expect(page.locator('.prayer-face')).toHaveCount(0);
  // Left alone, the wall stays on the family face while the reminder waits.
  await page.clock.fastForward('03:00');
  for (let i = 0; i < 4; i++) await page.clock.fastForward('00:15');
  await expect(page.locator('.prayer-face')).toHaveCount(0);
  await expect(reminder).toBeVisible();

  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await page.clock.fastForward('03:00');
  await expect(async () => {
    await page.clock.fastForward('00:15');
    await expect(face(page).locator('.cl')).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('at night a reminder waits silent until the night window ends; by day it wakes a wall put to sleep for a while', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-11-04T06:12:00-06:00') });
  const sound = await listen(page);
  await calendar(page, [
    // Came up at 6:00, in the night window.
    timed('flight', 'Flight', '2026-11-04', '08:00', 120),
    timed('dentist', 'Dentist', '2026-11-04', '10:30', 30),
  ]);
  const { household, errors } = await openWall(
    page,
    '',
    {},
    { face: 'family', place: null, wall: { night: { enabled: true, from: '21:30', to: '06:30' } } },
  );
  const reminder = card(page, 'Reminder');
  await expect(reminder).toContainText('Flight');
  await page.waitForTimeout(2500);
  expect(await sound.spoken()).toEqual([]);
  expect(await sound.tones()).toBe(0);

  // The card covers the wall until dismissed: a phone puts the wall to sleep.
  const sleepScreen = page.locator('.sleep-screen');
  const at = await page.evaluate(() => Date.now());
  await writeFields(household, 'commands/display', { id: 'display', kind: 'sleep', nonce: 'night', at });
  await expect(sleepScreen).toBeVisible();
  // The night window ends at 6:30: the screen wakes and the reminder is announced.
  await page.clock.fastForward('18:30');
  await expect(sleepScreen).toHaveCount(0);
  await expect(reminder).toContainText('Flight');
  await expect.poll(sound.spoken).toEqual(['Reminder: Flight, today at 8 AM.']);

  // By day (Sleep now lasts until 7:00 tomorrow): put to sleep, the wall wakes for the next reminder (10:00)...
  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await page.clock.fastForward('03:28:00');
  await page.locator('.rail button', { hasText: 'Sleep' }).click();
  await page.getByRole('button', { name: 'Enter sleep mode now' }).click();
  await expect(sleepScreen).toBeVisible();
  await page.clock.fastForward('02:00');
  await expect(sleepScreen).toHaveCount(0);
  await expect(reminder).toContainText('Dentist');
  await expect.poll(sound.spoken).toEqual(['Reminder: Flight, today at 8 AM.', 'Reminder: Dentist, today at 10:30 AM.']);
  // ...and, left alone, goes back to the sleep asked for.
  await page.clock.fastForward('03:30');
  await expect(sleepScreen).toBeVisible();
  expect(errors).toEqual([]);
});

test('an edit within minutes of a dismissed reminder does not bring it back', async ({ page }) => {
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { household, errors } = await openWall(page, '2026-11-04T10:05', {}, { face: 'family', place: null });
  await card(page, 'Reminder').getByRole('button', { name: 'Dismiss' }).click();
  await dismissedOnServer(household, 1);
  // Moved five minutes earlier: its reminder is now 9:55, ten minutes ago, but the event changed since.
  // Meanwhile a phone added Snack at 10:00, whose reminder came up at 10:05 before the wall heard of it.
  await editDemoCalendar(page, (ms, now) => {
    Object.assign(ms[0], { startMin: 10 * 60 + 25, updated: now });
    ms.push({ ...timed('snack', 'Snack', '2026-11-04', '10:35', 30), updated: Date.parse('2026-11-04T10:00:00-06:00') });
  });
  await page.reload();
  await expect(page.locator('[data-event="family@demo::dentist"]').first()).toContainText('10:25', { timeout: 30_000 });
  // The wall looked again (Snack came up), and the moved Dentist did not come back.
  await expect(card(page, 'Reminder')).toContainText('Snack');
  await expect(card(page, 'Reminder')).not.toContainText('Dentist');
  expect(errors).toEqual([]);
});

test('a double tap that wakes the night clock shows a waiting reminder, and dismisses nothing', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-04T21:58:00-06:00') });
  await calendar(page, [timed('flight', 'Flight', '2026-11-05', '06:00', 480)]);
  const { household, errors } = await openWall(
    page,
    '',
    {},
    {
      face: 'prayer',
      wall: { restingFace: 'prayer', night: { enabled: true, from: '21:30', to: '06:30' } },
    },
  );
  const at = await page.evaluate(() => Date.now());
  await writeFields(household, 'commands/display', { id: 'display', kind: 'sleep', nonce: 'night', at });
  await expect(page.locator('.prayer-face')).toBeVisible();
  // At 22:00 the flight's reminder comes up, in the night window: silent, and the night clock stays.
  await page.clock.fastForward('02:30');
  const dismiss = page.locator('.reminder-dismiss');
  await expect(dismiss).toBeAttached();
  await expect(page.locator('.prayer-face')).toBeVisible();
  // A double tap where Dismiss sits under the night clock.
  const box = (await dismiss.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.prayer-face')).toHaveCount(0);
  await expect(card(page, 'Reminder')).toContainText('Flight');
  await page.waitForTimeout(1000);
  await expect(card(page, 'Reminder')).toContainText('Flight');
  expect(errors).toEqual([]);
});
