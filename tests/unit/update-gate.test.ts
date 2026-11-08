import { describe, expect, it } from 'vitest';
import { UPDATE_IDLE_MS, updateMayApply, type UpdateGate } from '../../src/app/updateGate';

/** When a waiting update may reload the page (app/updateGate.ts). */

const idle: UpdateGate = {
  googleBusy: false,
  signedIn: true,
  idleMs: UPDATE_IDLE_MS + 1,
  overlays: 0,
  timerShown: false,
  unsentWrites: 0,
  prayerBusy: false,
};

describe('the update reload', () => {
  it('waits for a wall left alone with nothing open, unsent or under way', () => {
    expect(updateMayApply(idle)).toBe(true);
    expect(updateMayApply({ ...idle, idleMs: UPDATE_IDLE_MS })).toBe(false);
    expect(updateMayApply({ ...idle, overlays: 1 })).toBe(false);
    expect(updateMayApply({ ...idle, timerShown: true })).toBe(false);
    expect(updateMayApply({ ...idle, unsentWrites: 2 })).toBe(false);
    expect(updateMayApply({ ...idle, prayerBusy: true })).toBe(false);
  });

  it('never runs during a Google connection, and runs at once before sign-in', () => {
    expect(updateMayApply({ ...idle, googleBusy: true })).toBe(false);
    expect(updateMayApply({ ...idle, signedIn: false, idleMs: 0, overlays: 3 })).toBe(true);
    expect(updateMayApply({ ...idle, signedIn: false, googleBusy: true })).toBe(false);
  });
});
