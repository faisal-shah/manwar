import { useEffect, useState } from 'preact/hooks';
import { Play, StickyNote } from 'lucide-preact';
import { prayerSettled, shownFace } from '../../app/face';
import { sleeping } from '../../core/display';
import { canSpeak, playChime, speak, stopSpeaking } from '../../core/sound';
import { asParent } from '../../core/lock';
import { profileById, settings } from '../../data/store';
import type { Message } from '../../data/types';
import { nowMs } from '../../lib/clock';
import { stored } from '../../lib/stored';
import { Button, Field, useAutoFocus } from '../../ui/controls';
import { Sheet, swallowRestOfTap, useLayerGuard } from '../../ui/overlays';
import { Avatar, ProfilePicker } from '../../ui/profile';
import { MAX_MESSAGE_LENGTH, messageSize, timeAgo } from './logic';
import { composerOpen, dismissMessage, openComposer, pending, postMessage } from './state';
import './messages.css';
import { plural } from '../../lib/text';

export { openComposer } from './state';

/** Top-bar button that opens the message composer (Home tab). */
export function MessageButton() {
  return (
    <button type="button" class="ctl message-btn" onClick={openComposer}>
      <StickyNote size="2.2rem" strokeWidth={2} />
      Message
    </button>
  );
}

function Composer() {
  const [text, setText] = useState('');
  const [from, setFrom] = useState<string | undefined>();
  const [readAloud, setReadAloud] = useState(false);
  const field = useAutoFocus<HTMLTextAreaElement>();
  const close = () => (composerOpen.value = false);
  const body = text.trim();
  const post = () =>
    asParent(() => {
      postMessage(body, from, readAloud);
      close();
    }, 'Enter the PIN to post a message.');
  return (
    <Sheet
      title="New message"
      onClose={close}
      footer={
        <>
          <Button class="message-foot-btn" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" class="message-foot-btn" disabled={!body} onClick={post}>
            Post to the wall
          </Button>
        </>
      }
    >
      <Field label="Message">
        <textarea
          ref={field}
          class="input message-input"
          aria-label="Message"
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Write a note for the family"
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <span class="message-count">
          {text.length}/{MAX_MESSAGE_LENGTH}
        </span>
      </Field>
      <Field label="From">
        <ProfilePicker value={from ? [from] : []} onChange={(ids) => setFrom(ids.find((id) => id !== from))} />
      </Field>
      {canSpeak() && (
        <button
          type="button"
          role="switch"
          aria-checked={readAloud}
          class="message-switch"
          onClick={() => setReadAloud(!readAloud)}
        >
          <span>
            Read aloud when it appears
            <small>The wall speaks the message once, unless sounds are off.</small>
          </span>
          <span class={`toggle${readAloud ? ' on' : ''}`} aria-hidden="true" />
        </button>
      )}
    </Sheet>
  );
}

/** The sticky note's paper color (Skylight yellow), tinted for dark mode in messages.css. */
const NOTE_COLOR = '#FBD97F';
const SPEAK_AFTER_CHIME_MS = 1700;
/**
 * Messages already announced on this wall (chime, read aloud), kept for the
 * session: a reload (an update applied with a note on the wall) does not
 * announce it again. The latest few are enough.
 */
const announced = stored<string[]>(
  'manwar.announced.v1',
  [],
  (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  'session',
);
const ANNOUNCED_KEPT = 50;

function Note({ m, more }: { m: Message; more: number }) {
  const author = m.from ? profileById.value.get(m.from) : undefined;
  // A message is announced once it is seen: one that arrives while the wall sleeps, or under the prayer face
  // (the athan sequence, which also wakes a sleeping wall for a while), waits silent until the family face shows it,
  // and none before the prayer face has started (an athan under way at a reload is not known before then).
  const seen = !sleeping.value && shownFace.value === 'family' && prayerSettled.value;
  useEffect(() => {
    if (!seen || announced.peek().includes(m.id)) return;
    announced.value = [...announced.peek(), m.id].slice(-ANNOUNCED_KEPT);
    playChime();
    if (!m.readAloud || !settings.value.sounds) return;
    const id = setTimeout(() => speak(m.text, { kind: 'note' }), SPEAK_AFTER_CHIME_MS);
    return () => clearTimeout(id);
  }, [m.id, seen]);
  // It comes up by itself, maybe under a tap (or in place of the note just dismissed).
  const guard = useLayerGuard();
  const ok = () => {
    dismissMessage(m.id);
    stopSpeaking('note');
    // What was under the note, or the next note, is now under the finger.
    swallowRestOfTap();
  };
  return (
    <div {...guard} class="message-layer" role="dialog" aria-label="Message">
      <article class="message-note" style={{ '--c': NOTE_COLOR }}>
        <div class="message-content">
          <p class={`message-text size-${messageSize(m.text)}`} dir="auto">
            {m.text}
          </p>
          <p class="message-meta">
            {author && (
              <>
                From: {author.name}
                <Avatar profile={author} size={4.4} />
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>{timeAgo(m.createdAt, nowMs.value)}</span>
          </p>
          <div class="message-actions">
            <button type="button" class="message-ok" onClick={ok}>
              OK!
            </button>
            {canSpeak() && (
              <button
                type="button"
                class="message-play"
                aria-label="Read aloud"
                onClick={() => speak(m.text, { kind: 'note', interrupt: true })}
              >
                <Play size="3.2rem" strokeWidth={2} />
              </button>
            )}
          </div>
          {more > 0 && <p class="message-more">{plural(more, 'more message', 'more messages')} after this</p>}
        </div>
      </article>
    </div>
  );
}

/** Full-screen message shown until someone taps OK, plus the composer host. */
export function MessageOverlay() {
  const [m, ...rest] = pending.value;
  return (
    <>
      {composerOpen.value && <Composer />}
      {m && <Note key={m.id} m={m} more={rest.length} />}
    </>
  );
}
