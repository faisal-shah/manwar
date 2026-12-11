import { describe, expect, it } from 'vitest';
import { MAX_WATCHED, RENEW_AHEAD_MS, isWatchList, noticeMatches, planChannels, readNotice, type Channel } from './push.js';

const NOW = 1_800_000_000_000;
const DAY = 24 * 3600_000;
const ch = (id: string, calendarId: string, daysLeft: number): Channel => ({
  id,
  hid: 'g1',
  calendarId,
  resourceId: `r-${id}`,
  token: `t-${id}`,
  expiration: NOW + daysLeft * DAY,
});

describe('channel plan', () => {
  it('keeps a good channel, opens one for a calendar without, and stops one for a calendar no longer wanted', () => {
    const plan = planChannels(['fam', 'school'], [ch('a', 'fam', 5), ch('b', 'old', 6)], NOW);
    expect(plan.keep.map((c) => c.id)).toEqual(['a']);
    expect(plan.open).toEqual(['school']);
    expect(plan.stop.map((c) => c.id)).toEqual(['b']);
  });

  it('replaces a channel with under two days left', () => {
    const plan = planChannels(['fam'], [{ ...ch('a', 'fam', 0), expiration: NOW + RENEW_AHEAD_MS - 1 }], NOW);
    expect(plan).toEqual({ keep: [], open: ['fam'], stop: [expect.objectContaining({ id: 'a' })] });
    expect(planChannels(['fam'], [{ ...ch('a', 'fam', 0), expiration: NOW + RENEW_AHEAD_MS }], NOW).open).toEqual([]);
  });

  it('keeps the longest-lived of two channels on one calendar', () => {
    const plan = planChannels(['fam'], [ch('a', 'fam', 3), ch('b', 'fam', 6)], NOW);
    expect(plan.keep.map((c) => c.id)).toEqual(['b']);
    expect(plan.stop.map((c) => c.id)).toEqual(['a']);
  });

  it('stops every channel when no calendar is wanted', () => {
    expect(planChannels([], [ch('a', 'fam', 5)], NOW)).toEqual({
      keep: [],
      open: [],
      stop: [expect.objectContaining({ id: 'a' })],
    });
  });
});

describe('watch list', () => {
  it('takes distinct calendar ids, a few at most', () => {
    expect(isWatchList(['fam@gmail.com', 'x@group.calendar.google.com'])).toBe(true);
    expect(isWatchList([])).toBe(true);
    for (const bad of [
      null,
      'fam',
      [1],
      [''],
      ['a', 'a'],
      ['x'.repeat(513)],
      Array.from({ length: MAX_WATCHED + 1 }, (_, i) => `c${i}`),
    ])
      expect(isWatchList(bad)).toBe(false);
  });
});

describe('push notices', () => {
  const id = '0b6f7a2e-9c1d-4f3b-8a5e-2d4c6b8a0f1e';
  const headers = {
    'x-goog-channel-id': id,
    'x-goog-channel-token': 'secret',
    'x-goog-resource-id': 'res',
    'x-goog-resource-state': 'exists',
    'x-goog-message-number': '2',
  };
  const channel: Channel = { id, hid: 'g1', calendarId: 'fam', resourceId: 'res', token: 'secret', expiration: NOW };

  it('reads Google’s headers, and refuses a request without them or with a channel id that is not one of ours', () => {
    expect(readNotice(headers)).toEqual({ channelId: id, token: 'secret', resourceId: 'res', state: 'exists' });
    expect(readNotice({ ...headers, 'x-goog-channel-token': undefined })).toBeNull();
    expect(readNotice({ ...headers, 'x-goog-channel-id': '../households/g1' })).toBeNull();
    expect(readNotice({ ...headers, 'x-goog-resource-state': ['a', 'b'] })).toBeNull();
  });

  it('matches only the channel’s own token and resource', () => {
    const n = readNotice(headers)!;
    expect(noticeMatches(n, channel)).toBe(true);
    expect(noticeMatches({ ...n, token: 'secreT' }, channel)).toBe(false);
    expect(noticeMatches({ ...n, token: 'secret2' }, channel)).toBe(false);
    expect(noticeMatches({ ...n, resourceId: 'other' }, channel)).toBe(false);
  });
});
