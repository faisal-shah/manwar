import { prayerLayer, prayerSettled } from '../app/face';
import { startAudioController } from './audio';
import { startStage } from './stage';
import { loadMedia } from './store';
import { PrayerLayer } from './ui/Face';

/** The wall waits at most this long for the media indexes before it announces notes and reminders again. */
const SETTLE_MS = 10_000;

/** The prayer clock on the wall: media, the athan, the rules between the faces, and its layer (the weather is the wall's: core/weather.ts). */
export function startPrayer(): void {
  // The clock knows an athan under way (its length) once the media indexes are in: until then, or for at most
  // SETTLE_MS if they hang, the wall announces nothing (app/face.ts prayerSettled).
  void Promise.race([loadMedia(), new Promise((done) => setTimeout(done, SETTLE_MS))]).finally(
    () => (prayerSettled.value = true),
  );
  startAudioController();
  startStage();
  prayerLayer.value = PrayerLayer;
}
