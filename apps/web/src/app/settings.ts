import { WeekStart } from '@mountdone/shared';
import type { Store } from '../infra/store.ts';

export const Theme = { System: 'system', Light: 'light', Dark: 'dark' } as const;
export type Theme = (typeof Theme)[keyof typeof Theme];

export interface Settings {
  theme: Theme;
  weekStart: WeekStart;
}

export const DEFAULT_SETTINGS: Settings = { theme: Theme.System, weekStart: WeekStart.Monday };

const SETTINGS_KEY = 'settings';

/** Device-local preferences; not synced. */
export async function loadSettings(store: Store): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await store.getMeta<Partial<Settings>>(SETTINGS_KEY)) };
}

export async function saveSettings(store: Store, patch: Partial<Settings>): Promise<void> {
  await store.setMeta(SETTINGS_KEY, { ...(await loadSettings(store)), ...patch });
}
