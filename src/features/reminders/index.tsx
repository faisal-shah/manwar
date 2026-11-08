import { Bell } from 'lucide-preact';
import { eventColors, profilesOf } from '../../calendar/engine';
import { seriesOf } from '../../calendar/types';
import { profileById, settings } from '../../data/store';
import { EVERYONE } from '../../data/types';
import { useLayerGuard } from '../../ui/overlays';
import { Avatar, everyoneProfile } from '../../ui/profile';
import { soonText, whenText, type Up } from './logic';
import { dismissReminders, reminderNow, upReminders } from './state';
import './reminders.css';

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Who the event is for, as avatars: its people, the family, or nobody yet (triage). */
function People({ due }: { due: Up }) {
  const ids = profilesOf(due.ev);
  if (!ids) return null;
  const shown = ids.includes(EVERYONE) ? [everyoneProfile()] : ids.map((id) => profileById.value.get(id)!);
  return (
    <span class="reminder-people">
      {shown.map((p) => (
        <Avatar key={p.name} profile={p} size={4.4} />
      ))}
    </span>
  );
}

function Row({ due }: { due: Up }) {
  const colors = eventColors(due.ev);
  const now = reminderNow.value;
  const soon = soonText(due.ev, now);
  const n = colors.length;
  // One band per person, top to bottom.
  const bar =
    n === 1 ? colors[0] : `linear-gradient(${colors.map((c, i) => `${c} ${(i * 100) / n}% ${((i + 1) * 100) / n}%`).join(', ')})`;
  return (
    <li class="reminder-row">
      <span class="reminder-bar" style={{ background: bar }} aria-hidden="true" />
      <div class="reminder-text">
        <p class="reminder-title" dir="auto">
          {due.ev.title}
        </p>
        <p class="reminder-when">
          {capitalized(whenText(due.ev, new Date(now), settings.value.timeFormat))}
          {soon && <span class="reminder-soon"> · {soon}</span>}
        </p>
      </div>
      <People due={due} />
      <button type="button" class="reminder-dismiss" onClick={() => dismissReminders([due])}>
        Dismiss
      </button>
    </li>
  );
}

/**
 * The calendar reminders up on the wall, stacked newest first, over the
 * family face until each is dismissed (features/reminders/state.ts).
 */
export function ReminderOverlay() {
  const due = upReminders.value;
  if (!due.length) return null;
  return <Card due={due} />;
}

function Card({ due }: { due: Up[] }) {
  // It comes up by itself, maybe under a tap on the wall.
  const guard = useLayerGuard();
  const title = due.length === 1 ? 'Reminder' : `${due.length} reminders`;
  return (
    <div {...guard} class="reminder-layer" role="dialog" aria-label={title}>
      <section class="reminder-card">
        <header class="reminder-head">
          <Bell size="3rem" strokeWidth={2.2} aria-hidden="true" />
          <h2>{title}</h2>
          {due.length > 1 && (
            <button type="button" class="reminder-all" onClick={() => dismissReminders(due)}>
              Dismiss all
            </button>
          )}
        </header>
        <ul class="reminder-list">
          {due.map((d) => (
            <Row key={seriesOf(d.ev)} due={d} />
          ))}
        </ul>
      </section>
    </div>
  );
}
