import type { EventMeta } from '../data/types';

/** An event's people and countdown are kept a year after they were last set, for paging back through the calendar. */
export const META_KEPT_MS = 365 * 86_400_000;
/** Google is asked about this many old documents a day, so a household with years of them is cleared over days. */
export const META_PRUNE_BATCH = 40;

export interface MetaCandidate {
  metaId: string;
  calendarId: string;
  /** The event (or series) id the document is keyed by. */
  id: string;
}

/** A meta document's calendar and event, from its key (engine.ts metaKey). */
export function metaTarget(metaId: string): { calendarId: string; id: string } {
  const key = decodeURIComponent(metaId);
  const at = key.lastIndexOf('::');
  return { calendarId: key.slice(0, at), id: key.slice(at + 2) };
}

/**
 * Event documents that may be gone for good: not set for a year, not a
 * countdown, keyed by no event in the fetched window, and on a calendar
 * that answered this fetch (a hidden or failing calendar's events are not
 * there to see) or one the account no longer has at all. Google is asked
 * about each before it is removed (engine.ts pruneMeta).
 */
export function metaToCheck(
  metas: readonly EventMeta[],
  inWindow: ReadonlySet<string>,
  answered: ReadonlySet<string>,
  listed: ReadonlySet<string>,
  now: number,
): MetaCandidate[] {
  const out: MetaCandidate[] = [];
  for (const m of metas) {
    if (m.countdown || m.updatedAt > now - META_KEPT_MS || inWindow.has(m.id)) continue;
    const t = metaTarget(m.id);
    if (answered.has(t.calendarId) || !listed.has(t.calendarId)) out.push({ metaId: m.id, ...t });
    if (out.length === META_PRUNE_BATCH) break;
  }
  return out;
}
