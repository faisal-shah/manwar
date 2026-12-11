import { computed, effect, signal, untracked } from '@preact/signals';
import { asParent } from '../../core/lock';
import { batch, data, fieldChanges, householdId, newId, patch, put, whenConfirmed } from '../../data/store';
import type { Message } from '../../data/types';
import { currentTime, today } from '../../lib/clock';
import { openMessages, staleMessages } from './logic';

export const composerOpen = signal(false);

/** Undismissed messages, newest first; the wall shows the first. */
export const pending = computed(() => openMessages(data.messages.value));

/** Writing a message is a parent action. */
export function openComposer(): void {
  void asParent(() => {
    composerOpen.value = true;
  }, 'Enter the PIN to post a message.');
}

export function postMessage(text: string, from: string | undefined, readAloud: boolean): void {
  void put('messages', { id: newId(), text, from, createdAt: currentTime(), readAloud: readAloud || undefined });
}

/** Anyone at the wall can dismiss a message. */
export function dismissMessage(id: string): void {
  void patch('messages', id, { dismissedAt: currentTime() });
}

/** Put a dismissed message back (Undo): it shows again in its place by age. A message deleted meanwhile stays gone. */
export function restoreMessage(id: string): void {
  void patch('messages', id, fieldChanges({ dismissedAt: undefined }) as Partial<Message>);
}

/** The wall removes notes dismissed a week ago, once a day, after the server has answered for them. */
export function startMessagePrune(): void {
  effect(() => {
    void today.value;
    untracked(() => void pruneMessages());
  });
}

async function pruneMessages(): Promise<void> {
  const hid = householdId.peek();
  await whenConfirmed(['messages']);
  if (!hid || householdId.peek() !== hid) return;
  const stale = staleMessages(data.messages.value, currentTime());
  if (!stale.length) return;
  const b = batch();
  stale.forEach((id) => b.remove('messages', id));
  await b.commit().catch((e: unknown) => console.warn('messages: could not prune', e));
}
