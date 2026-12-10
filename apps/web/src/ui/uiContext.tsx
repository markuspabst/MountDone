import { createContext, useContext } from 'react';
import type { TaskInput } from '@mountdone/shared';

export interface UiActions {
  /** Opens the task editor for an existing task id, or for a new task with the given defaults. */
  editTask: (target: { taskId: string } | { defaults: Partial<TaskInput> }) => void;
  openPalette: () => void;
}

export const UiContext = createContext<UiActions | null>(null);

export function useUi(): UiActions {
  const ui = useContext(UiContext);
  if (ui === null) {
    throw new Error('useUi must be used inside UiContext');
  }
  return ui;
}
