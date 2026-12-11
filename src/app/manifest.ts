/**
 * The wall's web app manifest: the app's own (vite.config.ts) with
 * `display: fullscreen`, emitted beside it by the build. An installed wall
 * covers Android's status and navigation bars; an installed phone keeps
 * them (`standalone`). The manifest's start URL, and so the installed
 * app's identity, is the same in both.
 */
export const WALL_MANIFEST = 'manifest-wall.webmanifest';

/**
 * Point the page's manifest link at the wall's when this page is the wall,
 * before anything offers to install it. The dev server has no manifest link.
 */
export function linkManifest(wall: boolean): void {
  if (!wall) return;
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (link) link.href = `/${WALL_MANIFEST}`;
}
