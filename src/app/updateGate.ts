/** How long the wall must be left alone before an update reloads it. */
export const UPDATE_IDLE_MS = 2 * 60_000;

/** What decides whether an update may reload the page now (app/start.ts). */
export interface UpdateGate {
  /** A Google connection is under way (session.ts googleBusy). */
  googleBusy: boolean;
  signedIn: boolean;
  idleMs: number;
  /**
   * Overlays on screen (ui/overlays.tsx): sheets, dialogs, popovers and
   * menus, which a reload would close mid-task. The wall's own layers (a
   * note, calendar reminders) are not overlays: they come back after a
   * reload, not announced again, so they hold nothing.
   */
  overlays: number;
  /** The timer's layer is on screen (a reload would lose its chime). */
  timerShown: boolean;
  /** Writes still on their way to the server (a phone keeps them in memory only). */
  unsentWrites: number;
  /** The prayer face has something a reload would cut short (prayer/rules.ts prayerBusyNow). */
  prayerBusy: boolean;
}

/**
 * An update is applied as soon as nothing would be interrupted: never
 * during a Google connection, at once before sign-in, otherwise once the
 * wall has been left alone for UPDATE_IDLE_MS with nothing open, no timer
 * on screen, nothing unsent and the prayer face not busy.
 */
export function updateMayApply(g: UpdateGate): boolean {
  if (g.googleBusy) return false;
  if (!g.signedIn) return true;
  return g.idleMs > UPDATE_IDLE_MS && g.overlays === 0 && !g.timerShown && g.unsentWrites === 0 && !g.prayerBusy;
}
