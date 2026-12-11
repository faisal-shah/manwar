import { expect, test, type Page } from '@playwright/test';
import { demoTimed, editDemoCalendar } from './demo-helpers';
import { FS, OWNER, phone } from './phone-helpers';
import { readDoc, writeFields } from './prayer-helpers';

/*
 * Calendar push, the household's half: when Google tells the Functions a
 * watched calendar changed, they stamp households/{hid}/sync/calendar, and
 * every device listening fetches the changes at once instead of at its next
 * poll (three minutes at the soonest). The stamp is written here as the
 * Functions write it; the demo calendar is edited in the page, as Google's
 * would be.
 */

const RUN = Date.now().toString(36);

/** Add an event to the page's demo calendar, then stamp the sync document until the page shows it. */
async function pushEvent(page: Page, household: string, shown: () => Promise<void>) {
  await editDemoCalendar(page, (ms, now) =>
    ms.push({ ...demoTimed('pushed', 'Pushed in', '2026-11-04', 15 * 60, 30), updated: now }),
  );
  // Nothing tells the page yet: the poll is minutes away.
  await page.waitForTimeout(3000);
  await expect(page.getByText('Pushed in')).toHaveCount(0);
  // The first stamp may land before the page listens (its first answer is what was there): stamp again until it shows.
  let n = 0;
  await expect(async () => {
    await writeFields(household, 'sync/calendar', { changedAt: Date.now() + ++n });
    await shown();
  }).toPass({ timeout: 30_000, intervals: [2000] });
}

test('a change pushed for the household reaches the wall at once', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const household = `e2e-push-wall-${RUN}`;
  await page.goto(`/?demo=${household}&now=2026-11-04T11:44`);
  await expect(page.locator('[data-event="family@demo::reading_20261104"]')).toBeVisible({ timeout: 20_000 });
  await pushEvent(page, household, () =>
    expect(page.locator('[data-event="family@demo::pushed"]').first()).toBeVisible({ timeout: 1500 }),
  );
  expect(errors).toEqual([]);
});

test('a change pushed for the household reaches a phone at once', async ({ browser }) => {
  const household = `e2e-push-phone-${RUN}`;
  const { page, errors } = await phone(browser, household);
  await page.locator('.ph-nav').getByRole('button', { name: 'Calendar' }).click();
  await expect(page.getByText('Reading').first()).toBeVisible({ timeout: 20_000 });
  await pushEvent(page, household, () => expect(page.getByText('Pushed in').first()).toBeVisible({ timeout: 1500 }));
  expect(errors).toEqual([]);
  await page.context().close();
});

test('the webhook stamps the household for a notice from its channel, and for nothing else', async () => {
  const household = `e2e-push-hook-${RUN}`;
  const hid = `demo-${household}`;
  const id = crypto.randomUUID();
  const channel = {
    id,
    hid,
    calendarId: 'family@demo',
    resourceId: 'res-1',
    token: 'secret-token',
    expiration: Date.now() + 6 * 86_400_000,
  };
  const put = await fetch(`${FS}/calendarChannels/${id}`, {
    method: 'PATCH',
    headers: { ...OWNER, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: Object.fromEntries(
        Object.entries(channel).map(([k, v]) => [k, typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v }]),
      ),
    }),
  });
  expect(put.ok).toBe(true);
  const notify = (over: Record<string, string> = {}) =>
    fetch('http://127.0.0.1:5001/demo-manwar/us-central1/calendarPush', {
      method: 'POST',
      headers: {
        'x-goog-channel-id': id,
        'x-goog-channel-token': 'secret-token',
        'x-goog-resource-id': 'res-1',
        'x-goog-resource-state': 'exists',
        'x-goog-message-number': '2',
        ...over,
      },
    }).then((r) => r.status);
  const stamp = async () => (await readDoc(household, 'sync/calendar')).changedAt;

  // Another channel's token, another resource, the opening sync message, a GET: answered, nothing stamped.
  expect(await notify({ 'x-goog-channel-token': 'guessed' })).toBe(204);
  expect(await notify({ 'x-goog-resource-id': 'res-2' })).toBe(204);
  expect(await notify({ 'x-goog-resource-state': 'sync' })).toBe(204);
  expect(await notify({ 'x-goog-channel-id': crypto.randomUUID() })).toBe(204);
  expect(await fetch('http://127.0.0.1:5001/demo-manwar/us-central1/calendarPush').then((r) => r.status)).toBe(405);
  expect(await stamp()).toBeUndefined();

  const before = Date.now();
  expect(await notify()).toBe(204);
  expect(await stamp()).toBeGreaterThanOrEqual(before);
});
