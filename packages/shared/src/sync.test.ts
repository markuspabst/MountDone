import { describe, expect, it } from 'vitest';
import { incomingWins } from './sync.ts';
import type { Milestone } from './schemas.ts';

function milestone(updatedAt: string, title: string): Milestone {
  return {
    id: 'm1',
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null,
    goalId: 'g1',
    title,
    done: false,
    order: 0,
  };
}

describe('incomingWins', () => {
  it('accepts unknown records', () => {
    expect(incomingWins(undefined, milestone('2026-12-10T00:00:00.000Z', 'a'))).toBe(true);
  });

  it('prefers the newer update', () => {
    const older = milestone('2026-12-10T00:00:00.000Z', 'old');
    const newer = milestone('2026-12-10T00:00:01.000Z', 'new');
    expect(incomingWins(older, newer)).toBe(true);
    expect(incomingWins(newer, older)).toBe(false);
  });

  it('breaks ties deterministically and treats identical records as no-ops', () => {
    const a = milestone('2026-12-10T00:00:00.000Z', 'a');
    const b = milestone('2026-12-10T00:00:00.000Z', 'b');
    expect(incomingWins(a, b)).toBe(!incomingWins(b, a));
    expect(incomingWins(a, a)).toBe(false);
  });
});
