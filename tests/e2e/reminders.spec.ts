import { expect, test, type Page } from '@playwright/test';
import { face, mainDoc, openWall, writeFields } from './prayer-helpers';

/*
 * Calendar reminders on the wall (features/reminders): the demo calendar's
 * events carry their reminder, and the household's `remindersSince` is set
 * before the wall opens, so a reminder that came up earlier is up at once.
 * Times keep clear of the prayer times of the specs' place (Chicago).
 */

const SINCE = Date.parse('2026-11-01T00:00:00-05:00');

const timed = (id: string, title: string, day: string, hhmm: string, reminderMinutes: number) => {
  const [h, m] = hhmm.split(':').map(Number);
  return {
    id,
    calendarId: 'family@demo',
    title,
    allDay: false,
    day,
    startMin: h * 60 + m,
    durMin: 60,
    days: 1,
    exdates: [],
    overrides: {},
    reminderMinutes,
  };
};
const allDay = (id: string, title: string, day: string, reminderMinutes: number) => ({
  ...timed(id, title, day, '00:00', reminderMinutes),
  allDay: true,
  durMin: 0,
});

async function calendar(page: Page, masters: unknown[]) {
  await page.addInitScript((ms) => localStorage.setItem('manwar.demoCalendar.v1', JSON.stringify(ms)), masters);
}

/** What the wall reads aloud, and the tones it starts (a chime is four), from before the page loads. */
async function listen(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __spoken: string[]; __tones: number };
    w.__spoken = [];
    w.__tones = 0;
    speechSynthesis.speak = (u: SpeechSynthesisUtterance) => void w.__spoken.push(u.text);
    speechSynthesis.cancel = () => {};
    const orig = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      w.__tones++;
      return orig.call(this);
    };
  });
  return {
    spoken: () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken),
    tones: () => page.evaluate(() => (window as unknown as { __tones: number }).__tones),
  };
}

const card = (page: Page, name: string | RegExp = /reminder/i) => page.getByRole('dialog', { name });

test('a reminder stays over the family face until dismissed, and is announced once', async ({ page }) => {
  const sound = await listen(page);
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { errors } = await openWall(
    page,
    '2026-11-04T10:05',
    {},
    { face: 'family', place: null, wall: { remindersSince: SINCE } },
  );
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
  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await expect(reminder).toHaveCount(0);
  // Dismissed for the household: it stays away after a reload.
  await page.reload();
  await expect(page.locator('.shell')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reminders stack newest first, past events included, with Dismiss all', async ({ page }) => {
  const sound = await listen(page);
  await calendar(page, [
    timed('dentist', 'Dentist', '2026-11-04', '10:30', 30),
    timed('swim', 'Swim', '2026-11-04', '10:15', 10),
    allDay('homework', 'Homework due', '2026-11-03', 540),
  ]);
  const { errors } = await openWall(
    page,
    '2026-11-04T10:06',
    {},
    { face: 'family', place: null, wall: { remindersSince: SINCE } },
  );
  const stack = card(page, '3 reminders');
  await expect(stack.locator('.reminder-title')).toHaveText(['Swim', 'Dentist', 'Homework due']);
  await expect(stack.locator('.reminder-when').nth(2)).toHaveText('Yesterday');
  await expect
    .poll(sound.spoken)
    .toEqual(['Reminders: Swim, today at 10:15 AM. Dentist, today at 10:30 AM. Homework due, yesterday.']);

  await stack.locator('.reminder-row', { hasText: 'Swim' }).getByRole('button', { name: 'Dismiss' }).click();
  const two = card(page, '2 reminders');
  await expect(two.locator('.reminder-title')).toHaveText(['Dentist', 'Homework due']);
  await two.getByRole('button', { name: 'Dismiss all' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator('.toast', { hasText: '2 reminders dismissed' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a reminder brings the family face over the prayer face, which the wall rests on again once it is dismissed', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-11-04T09:58:30-06:00') });
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { errors } = await openWall(page, '', {}, { face: 'prayer', wall: { restingFace: 'prayer', remindersSince: SINCE } });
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

test('by day a reminder wakes a wall put to sleep; at night it waits silent until the night window ends', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-04T06:18:00-06:00') });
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
    {
      face: 'family',
      place: null,
      wall: { remindersSince: SINCE, night: { enabled: true, from: '21:30', to: '06:30' } },
    },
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
  await page.clock.fastForward('12:30');
  await expect(sleepScreen).toHaveCount(0);
  await expect(reminder).toContainText('Flight');
  await expect.poll(sound.spoken).toEqual(['Reminder: Flight, today at 8 AM.']);

  // By day (Sleep now lasts until 7:00 tomorrow): put to sleep, the wall wakes for the next reminder (10:00).
  await reminder.getByRole('button', { name: 'Dismiss' }).click();
  await page.clock.fastForward('03:28:00');
  await page.locator('.rail button', { hasText: 'Sleep' }).click();
  await page.getByRole('button', { name: 'Enter sleep mode now' }).click();
  await expect(sleepScreen).toBeVisible();
  await page.clock.fastForward('02:00');
  await expect(sleepScreen).toHaveCount(0);
  await expect(reminder).toContainText('Dentist');
  await expect.poll(sound.spoken).toEqual(['Reminder: Flight, today at 8 AM.', 'Reminder: Dentist, today at 10:30 AM.']);
  expect(errors).toEqual([]);
});

test("a household's first wall marks when reminders begin, so earlier ones never come up", async ({ page }) => {
  await calendar(page, [timed('dentist', 'Dentist', '2026-11-04', '10:30', 30)]);
  const { household, errors } = await openWall(page, '2026-11-04T10:05', {}, { face: 'family', place: null });
  await expect.poll(async () => typeof (await mainDoc(household)).remindersSince).toBe('number');
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
