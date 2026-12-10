import { z } from 'zod';
import { SyncChangeSchema } from '@mountdone/shared';
import type { Store } from '../infra/store.ts';

const BACKUP_FORMAT_VERSION = 1;

const BackupSchema = z.object({
  format: z.literal('mountdone-backup'),
  version: z.literal(BACKUP_FORMAT_VERSION),
  exportedAt: z.string(),
  records: z.array(SyncChangeSchema),
});

export async function exportBackup(store: Store, now = new Date()): Promise<string> {
  const backup: z.infer<typeof BackupSchema> = {
    format: 'mountdone-backup',
    version: BACKUP_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    records: await store.exportAll(),
  };
  return JSON.stringify(backup, null, 2);
}

/** Merges a backup into local data (newer records win) and queues the result for sync. */
export async function importBackup(store: Store, json: string): Promise<number> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (error) {
    throw new Error('File is not valid JSON', { cause: error });
  }
  const parsed = BackupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Not a MountDone backup: ${parsed.error.issues[0]?.message ?? 'invalid format'}`,
    );
  }
  return store.merge(parsed.data.records, { queueForSync: true });
}
