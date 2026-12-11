import { timingSafeEqual } from 'node:crypto';

/*
 * Calendar push. Google calls a webhook when a watched calendar changes
 * (events.watch); the webhook stamps the household's sync document, which
 * the wall and its phones listen to and answer with a fetch of the
 * changes. A channel lasts a week (Google renews none), so the wall asks
 * for its calendars to be watched as it starts, when the calendars shown
 * change, and every few hours; a channel with under two days left is
 * replaced.
 */

/** How long Google is asked to keep a channel (seconds; a week is its default and its most for calendars). */
export const CHANNEL_TTL_S = 7 * 24 * 3600;
/** A channel with less than this left is replaced (a new one opened, then the old one stopped). */
export const RENEW_AHEAD_MS = 2 * 24 * 3600_000;
/** Calendars one household may have watched. */
export const MAX_WATCHED = 25;

/** A watch channel as `calendarChannels/{id}` keeps it (the rules keep the collection from every client). */
export interface Channel {
  id: string;
  hid: string;
  calendarId: string;
  resourceId: string;
  token: string;
  /** When Google stops it, in ms. */
  expiration: number;
}

/** What to do with a household's channels: keep those still good, open one per calendar without, stop the rest. */
export function planChannels(
  wanted: string[],
  have: Channel[],
  now: number,
): { keep: Channel[]; open: string[]; stop: Channel[] } {
  const keep = new Map<string, Channel>();
  const stop: Channel[] = [];
  // The longest-lived first: of two channels on one calendar, that one stays.
  for (const c of [...have].sort((a, b) => b.expiration - a.expiration)) {
    if (wanted.includes(c.calendarId) && c.expiration - now >= RENEW_AHEAD_MS && !keep.has(c.calendarId))
      keep.set(c.calendarId, c);
    else stop.push(c);
  }
  return { keep: [...keep.values()], open: wanted.filter((id) => !keep.has(id)), stop };
}

/** The calendars a wall asks to have watched: distinct ids, a few at most. */
export function isWatchList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_WATCHED &&
    new Set(v).size === v.length &&
    v.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 512)
  );
}

const CHANNEL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A notice Google sent the webhook (headers only, no body), or null when it is not one. */
export interface PushNotice {
  channelId: string;
  token: string;
  resourceId: string;
  /** `sync` when a channel opens, `exists` on a change. */
  state: string;
}

export function readNotice(headers: Record<string, string | string[] | undefined>): PushNotice | null {
  const one = (name: string) => {
    const v = headers[name];
    return typeof v === 'string' ? v : null;
  };
  const channelId = one('x-goog-channel-id');
  const token = one('x-goog-channel-token');
  const resourceId = one('x-goog-resource-id');
  const state = one('x-goog-resource-state');
  if (!channelId || !CHANNEL_ID.test(channelId) || !token || !resourceId || !state) return null;
  return { channelId, token, resourceId, state };
}

/** The notice comes from the channel: its secret token and its resource. */
export function noticeMatches(n: PushNotice, c: Channel): boolean {
  const a = Buffer.from(n.token);
  const b = Buffer.from(c.token);
  return a.length === b.length && timingSafeEqual(a, b) && n.resourceId === c.resourceId && n.channelId === c.id;
}
