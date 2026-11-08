import { effect, signal } from '@preact/signals';
import { settings } from '../data/store';

/**
 * True while an athan sounds on the wall (prayer/stage.ts): the wall's own
 * sounds wait until it ends. Each kind waits once (the last of a timer's
 * repeated chimes, a note's chime and its reading), then they play in the
 * order each last came, a moment apart.
 */
export const soundsHeld = signal(false);
const waiting = new Map<string, () => void>();
const AFTER_HOLD_GAP_MS = 1500;

/** Play `sound` now, or once the athan ends (`kind`: the last of each kind waiting plays). */
export function whenFree(kind: string, sound: () => void): void {
  if (!soundsHeld.peek()) return sound();
  waiting.delete(kind);
  waiting.set(kind, sound);
}

/** Forget what `kind` has waiting for the athan to end (what it was about went away). */
function dropWaiting(kind: string): void {
  waiting.delete(kind);
}

effect(() => {
  if (soundsHeld.value || !waiting.size) return;
  const due = [...waiting.values()];
  waiting.clear();
  due.forEach((play, i) => setTimeout(play, i * AFTER_HOLD_GAP_MS));
});

/** Small synthesized sounds (no audio files): a pop for a check-off, a chime for timers and messages. */
let ctx: AudioContext | null = null;

function tone(freqs: number[], dur: number, gap = 0.09, type: OscillatorType = 'sine', gain = 0.18) {
  if (!settings.value.sounds) return;
  try {
    ctx ??= new AudioContext();
    // The browser suspends a context made before a tap (autoplay), and may suspend one the page left idle.
    if (ctx.state !== 'running') void ctx.resume().catch(() => {});
    const t0 = ctx.currentTime;
    freqs.forEach((f, i) => {
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      o.type = type;
      o.frequency.value = f;
      const s = t0 + i * gap;
      g.gain.setValueAtTime(0, s);
      g.gain.linearRampToValueAtTime(gain, s + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
      o.connect(g).connect(ctx!.destination);
      o.start(s);
      o.stop(s + dur + 0.05);
    });
  } catch {
    /* audio unavailable (autoplay policy): stay silent */
  }
}

export const playCheck = () => tone([660, 990], 0.18, 0.07, 'triangle');
export const playCelebrate = () => tone([523, 659, 784, 1047], 0.35, 0.1, 'triangle');
/** Chimes this close together (a note and a reminder announced at once) sound as one. */
const CHIME_MERGE_MS = 1000;
let lastChime = -Infinity;
export const playChime = () =>
  whenFree('chime', () => {
    if (performance.now() - lastChime < CHIME_MERGE_MS) return;
    lastChime = performance.now();
    tone([880, 660, 880, 660], 0.6, 0.35, 'sine', 0.25);
  });

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

/** Who is speaking. A note's newer reading takes the place of its older one; reminder readings each say different rows, so they queue. */
export type SpeechKind = 'note' | 'reminder';
const REPLACES: Record<SpeechKind, boolean> = { note: true, reminder: false };
interface Reading {
  kind: SpeechKind;
  text: string;
  /** What it reads out (reminder rows), for stopSpeaking. */
  about: readonly string[];
}
/** What is waiting to be read, in order, and what is being read (kept, so Chrome does not drop the utterance early). */
const readings: Reading[] = [];
let reading: { r: Reading; u: SpeechSynthesisUtterance; stuck: ReturnType<typeof setTimeout> } | null = null;
/** A reading that never ends (Chrome's speech can hang) is given up after its text's time and this much more. */
const STUCK_AFTER_MS = 8000;
const MS_PER_CHAR = 120;
/** After clearing speech the engine held, a reading starts this much later (Chrome on Android may drop one started at once). */
const AFTER_CLEAR_MS = 250;

function readNext(): void {
  if (reading || !readings.length) return;
  const r = readings.shift()!;
  const u = new SpeechSynthesisUtterance(r.text);
  u.rate = 0.95;
  const done = () => {
    if (reading?.u !== u) return;
    clearTimeout(reading.stuck);
    reading = null;
    readNext();
  };
  u.onend = done;
  u.onerror = done;
  reading = { r, u, stuck: setTimeout(done, AFTER_CLEAR_MS + STUCK_AFTER_MS + r.text.length * MS_PER_CHAR) };
  const say = () => void (reading?.u === u && speechSynthesis.speak(u));
  // Nothing of this page's is being read: what the engine still holds is stuck, and goes first.
  if (speechSynthesis.speaking || speechSynthesis.pending) {
    speechSynthesis.cancel();
    setTimeout(say, AFTER_CLEAR_MS);
  } else say();
}

/** Stop the reading under way (it ends; what waits is read next). */
function stopReading(): void {
  if (!reading) return;
  clearTimeout(reading.stuck);
  reading = null;
  speechSynthesis.cancel();
}

/**
 * Read `text` aloud, after what is being read: a note and a reminder
 * announced together are both heard. A note's newer reading takes the
 * place of its older one, read or waiting (a note that replaced another on
 * the wall); reminder readings queue. `interrupt` reads it at once (a
 * note's Play button), and what it stopped is read again after it.
 * `about` names what it reads (stopSpeaking). While an athan sounds it
 * waits (whenFree), the last of each kind.
 */
export function speak(
  text: string,
  { kind, interrupt = false, about = [] }: { kind: SpeechKind; interrupt?: boolean; about?: readonly string[] },
): void {
  if (!canSpeak()) return;
  whenFree(`speak:${kind}`, () => {
    if (REPLACES[kind]) for (let i = readings.length - 1; i >= 0; i--) if (readings[i].kind === kind) readings.splice(i, 1);
    const r = { kind, text, about };
    const stopped = reading?.r;
    if (stopped && (interrupt || (REPLACES[kind] && stopped.kind === kind))) {
      stopReading();
      readings.unshift(r);
      if (stopped.kind !== kind) readings.splice(1, 0, stopped);
    } else if (interrupt) readings.unshift(r);
    else readings.push(r);
    readNext();
  });
}

/**
 * Stop and drop what `kind` has to read (its note dismissed), or only the
 * readings `keep` refuses by what they are about (reminders: those whose
 * rows were all dismissed). One waiting for an athan to end goes too.
 */
export function stopSpeaking(kind: SpeechKind, keep: (about: readonly string[]) => boolean = () => false): void {
  if (!keep([])) dropWaiting(`speak:${kind}`);
  for (let i = readings.length - 1; i >= 0; i--) if (readings[i].kind === kind && !keep(readings[i].about)) readings.splice(i, 1);
  if (reading?.r.kind === kind && !keep(reading.r.about)) {
    stopReading();
    readNext();
  }
}
