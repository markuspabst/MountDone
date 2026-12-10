import type { AnyEntity } from './schemas.ts';

/**
 * Last-write-wins conflict rule shared by client and server.
 * Newer `updatedAt` wins. On an exact tie the lexicographically larger serialization wins,
 * so every replica picks the same winner regardless of arrival order.
 */
export function incomingWins(existing: AnyEntity | undefined, incoming: AnyEntity): boolean {
  if (existing === undefined) {
    return true;
  }
  if (incoming.updatedAt !== existing.updatedAt) {
    return incoming.updatedAt > existing.updatedAt;
  }
  return JSON.stringify(incoming) > JSON.stringify(existing);
}
