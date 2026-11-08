import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What covers what on the page is one list of tokens (`--z-*` in
 * styles/base.css). A layer given a number of its own is placed against
 * whichever layer its author thought of, not all of them: calendar
 * reminders once covered the timer's Time's up that way.
 */

const SRC = join(import.meta.dirname, '../../src');
const cssFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [],
  );

const tokens = new Map(
  [...readFileSync(join(SRC, 'styles/base.css'), 'utf8').matchAll(/--(z-[a-z-]+):\s*(\d+);/g)].map((m) => [m[1], Number(m[2])]),
);
const z = (name: string) => {
  const v = tokens.get(name);
  if (v === undefined) throw new Error(`no --${name}`);
  return v;
};

describe('the page layers', () => {
  it('keep their order', () => {
    const bottomToTop = [
      'z-fab',
      'z-sheet',
      'z-popover',
      'z-modal',
      'z-timer',
      'z-reminders',
      'z-timer-done',
      'z-note',
      'z-toasts',
      'z-sleep',
      'z-prayer',
    ];
    bottomToTop
      .slice(1)
      .forEach((name, i) => expect(z(name), `${name} over ${bottomToTop[i]}`).toBeGreaterThan(z(bottomToTop[i])));
    expect(z('z-scrim')).toBeLessThan(z('z-sheet'));
    expect(z('z-popover-scrim')).toBeLessThan(z('z-popover'));
    expect(z('z-modal-scrim')).toBeLessThan(z('z-modal'));
  });

  it('are placed only through the tokens, each one defined', () => {
    const loose: string[] = [];
    const unknown: string[] = [];
    for (const file of cssFiles(SRC)) {
      const where = relative(SRC, file);
      // The prayer face isolates its own stacking: its parts number among themselves.
      const own = where.startsWith('prayer/');
      for (const m of readFileSync(file, 'utf8').matchAll(/z-index:\s*([^;]+);/g)) {
        const value = m[1].trim();
        for (const t of value.matchAll(/var\(--(z-[a-z-]+)\)/g)) if (!tokens.has(t[1])) unknown.push(`${where}: ${value}`);
        if (/^\d+$/.test(value) && Number(value) >= 10 && !own) loose.push(`${where}: ${value}`);
      }
    }
    expect(loose, 'page-level z-index without a token').toEqual([]);
    expect(unknown).toEqual([]);
  });
});
