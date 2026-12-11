import { describe, expect, it } from 'vitest';
import { META_KEPT_MS, META_PRUNE_BATCH, metaTarget, metaToCheck } from '../../src/calendar/prune';
import type { EventMeta, Message } from '../../src/data/types';
import { DISMISSED_KEPT_MS, staleMessages } from '../../src/features/messages/logic';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const OLD = NOW - META_KEPT_MS - 1;
const key = (cal: string, id: string) => encodeURIComponent(`${cal}::${id}`);
const meta = (cal: string, id: string, extra: Partial<EventMeta> = {}): EventMeta => ({
  id: key(cal, id),
  profiles: ['p1'],
  updatedAt: OLD,
  ...extra,
});

describe('metaToCheck', () => {
  const answered = new Set(['family@group']);
  const listed = new Set(['family@group', 'hidden@group']);

  it('picks year-old documents of events outside the window on a calendar that answered', () => {
    const got = metaToCheck([meta('family@group', 'gone1')], new Set(), answered, listed, NOW);
    expect(got).toEqual([{ metaId: key('family@group', 'gone1'), calendarId: 'family@group', id: 'gone1' }]);
  });

  it('keeps what was set within the year, countdowns, and what the window shows', () => {
    const metas = [
      meta('family@group', 'recent', { updatedAt: NOW - 86_400_000 }),
      meta('family@group', 'trip', { countdown: true }),
      meta('family@group', 'weekly'),
    ];
    expect(metaToCheck(metas, new Set([key('family@group', 'weekly')]), answered, listed, NOW)).toEqual([]);
  });

  it('leaves a hidden or failing calendar alone, and takes one the account no longer lists', () => {
    const metas = [meta('hidden@group', 'a'), meta('removed@group', 'b')];
    expect(metaToCheck(metas, new Set(), answered, listed, NOW).map((c) => c.id)).toEqual(['b']);
  });

  it('asks about a batch a day', () => {
    const metas = Array.from({ length: META_PRUNE_BATCH + 5 }, (_, i) => meta('family@group', `e${i}`));
    expect(metaToCheck(metas, new Set(), answered, listed, NOW)).toHaveLength(META_PRUNE_BATCH);
  });

  it('reads a calendar id with colons and an event id back from the key', () => {
    expect(metaTarget(key('a::b@group', 'ev_20261211'))).toEqual({ calendarId: 'a::b@group', id: 'ev_20261211' });
  });
});

describe('staleMessages', () => {
  const msg = (id: string, dismissedAt?: number): Message => ({ id, text: id, createdAt: NOW - 30 * 86_400_000, dismissedAt });

  it('removes notes dismissed over a week ago, never one still up', () => {
    const got = staleMessages(
      [msg('old', NOW - DISMISSED_KEPT_MS - 1), msg('lately', NOW - 86_400_000), msg('up'), msg('edge', NOW - DISMISSED_KEPT_MS)],
      NOW,
    );
    expect(got).toEqual(['old']);
  });
});
