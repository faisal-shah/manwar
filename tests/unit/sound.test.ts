import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The wall's speech (core/sound.ts speak): its own queue, read one at a
 * time, never cut off by another announcer, held through an athan, and
 * moving on from a reading that never ends.
 */

vi.mock('../../src/data/store', () => ({ settings: { value: { sounds: true } } }));

const log: string[] = [];
let current: Utterance | null = null;
class Utterance {
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
}
vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
vi.stubGlobal('speechSynthesis', {
  speak: (u: Utterance) => {
    current = u;
    log.push(`speak ${u.text}`);
  },
  cancel: () => {
    // Chrome ends the utterance under way with an error ("interrupted").
    const u = current;
    current = null;
    u?.onerror?.();
  },
});
vi.stubGlobal('window', { speechSynthesis: {} });

const { soundsHeld, speak, stopSpeaking } = await import('../../src/core/sound');

/** The reading under way ends. */
const end = () => {
  const u = current;
  current = null;
  u?.onend?.();
};

beforeEach(() => {
  end();
  end();
  end();
  log.length = 0;
  soundsHeld.value = false;
});

describe('speech', () => {
  it('reads a second announcer after the first, instead of cutting it off', () => {
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note' });
    expect(log).toEqual(['speak Reminder: Dentist.']);
    end();
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge']);
  });

  it('puts a newer reading of one announcer in place of its older one', () => {
    speak('Old note', { kind: 'note' });
    speak('New note', { kind: 'note' });
    expect(log).toEqual(['speak Old note', 'speak New note']);
    end();
    expect(log).toEqual(['speak Old note', 'speak New note']);
  });

  it('reads at once when asked (Play), and what it stopped after', () => {
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note', interrupt: true });
    end();
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge', 'speak Reminder: Dentist.']);
  });

  it('queues reminder readings, each about its own rows', () => {
    speak('Reminder: Dentist.', { kind: 'reminder', about: ['dentist'] });
    speak('Reminder: Swim.', { kind: 'reminder', about: ['swim'] });
    end();
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Reminder: Swim.']);
  });

  it('keeps a reminder reading while any row it reads out is still up', () => {
    speak('Reminders: Dentist. Swim.', { kind: 'reminder', about: ['dentist', 'swim'] });
    speak('Reminder: Snack.', { kind: 'reminder', about: ['snack'] });
    // Swim and Snack dismissed: the first reading goes on (Dentist), the second goes.
    stopSpeaking('reminder', (about) => about.includes('dentist'));
    end();
    expect(log).toEqual(['speak Reminders: Dentist. Swim.']);
  });

  it('stops and drops what a dismissed announcer had to read', () => {
    speak('Dinner is in the fridge', { kind: 'note' });
    speak('Reminder: Dentist.', { kind: 'reminder' });
    stopSpeaking('note');
    expect(log).toEqual(['speak Dinner is in the fridge', 'speak Reminder: Dentist.']);
    stopSpeaking('reminder');
    end();
    expect(log).toEqual(['speak Dinner is in the fridge', 'speak Reminder: Dentist.']);
  });

  it('moves on from a reading that never ends (a stuck engine)', () => {
    vi.useFakeTimers();
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note' });
    vi.advanceTimersByTime(60_000);
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge']);
    vi.useRealTimers();
  });

  it('holds both announcers through an athan and reads each after it', async () => {
    vi.useFakeTimers();
    soundsHeld.value = true;
    speak('Reminder: Dentist.', { kind: 'reminder' });
    speak('Dinner is in the fridge', { kind: 'note' });
    expect(log).toEqual([]);
    soundsHeld.value = false;
    await vi.runAllTimersAsync();
    end();
    expect(log).toEqual(['speak Reminder: Dentist.', 'speak Dinner is in the fridge']);
    vi.useRealTimers();
  });
});
