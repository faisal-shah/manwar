import { expect, test, type Page } from '@playwright/test';

/* The installed wall covers Android's bars; an installed phone keeps them (app/manifest.ts). */

const RUN = Date.now().toString(36);

/** The manifest Chromium itself would install the page from: its address and parsed display. */
async function installedManifest(page: Page): Promise<{ url: string; display: string; startUrl: string }> {
  const cdp = await page.context().newCDPSession(page);
  const { url, data } = (await cdp.send('Page.getAppManifest')) as { url: string; data?: string };
  const manifest = JSON.parse(data ?? '{}') as { display?: string; start_url?: string };
  return { url: new URL(url).pathname, display: manifest.display ?? '', startUrl: manifest.start_url ?? '' };
}

for (const [layout, file, display] of [
  ['wall', '/manifest-wall.webmanifest', 'fullscreen'],
  ['phone', '/manifest.webmanifest', 'standalone'],
] as const) {
  test(`the ${layout} installs ${display}`, async ({ page }) => {
    await page.goto(`/?demo=e2e-manifest-${RUN}&layout=${layout}`);
    await expect(page.locator('html')).toHaveAttribute('data-layout', layout);
    await expect.poll(() => installedManifest(page)).toEqual({ url: file, display, startUrl: '/' });
  });
}

test('the two manifests differ only in display', async ({ request }) => {
  const read = async (file: string) => (await (await request.get(file)).json()) as Record<string, unknown>;
  const { display: phone, ...own } = await read('/manifest.webmanifest');
  const { display: wall, ...walls } = await read('/manifest-wall.webmanifest');
  expect([phone, wall]).toEqual(['standalone', 'fullscreen']);
  expect(walls).toEqual(own);
});
