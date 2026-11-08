import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The wall's speech (core/sound.ts speak): queued, never cut off by another announcer, held through an athan. */

vi.mock('../../src/data/store', () => ({ settings: { value: { sounds: true } } }));

const log: string[] = [];
class Utterance {
  rate = 1;
  constructor(readonly text: string) {}
}
vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
vi.stubGlobal('speechSynthesis', {
  speak: (u: Utterance) => void log.push(`speak ${u.text}`),
  cancel: () => void log.push('cancel'),
});
vi.stubGlobal('window', { speechSynthesis: {} });

const { soundsHeld, speak } = await import('../../src/core/sound');

beforeEach(() => {
  log.length = 0;
  soundsHeld.value = false;
});

describe('speech', () => {
  it('queues a second announcement behind the first instead of cutting it off', () => {
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note' });
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge']);
  });

  it('stops what is being read only when asked (Play pressed again)', () => {
    speak('Dinner is in the fridge', { kind: 'note', interrupt: true });
    expect(log).toEqual(['cancel', 'speak Dinner is in the fridge']);
  });

  it('holds both announcers through an athan and reads each after it', async () => {
    vi.useFakeTimers();
    soundsHeld.value = true;
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note' });
    expect(log).toEqual([]);
    soundsHeld.value = false;
    await vi.runAllTimersAsync();
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge']);
    vi.useRealTimers();
  });
});
