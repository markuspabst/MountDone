import { useCallback, useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import type { TaskInput } from '@mountdone/shared';
import { useSettings } from '../app/queries.ts';
import { Theme } from '../app/settings.ts';
import { CommandPalette } from './components/CommandPalette.tsx';
import { ShortcutHelp } from './components/ShortcutHelp.tsx';
import { SyncIndicator } from './components/SyncIndicator.tsx';
import { TaskEditor } from './components/TaskEditor.tsx';
import { TimerChip } from './components/TimerChip.tsx';
import { UiContext } from './uiContext.tsx';
import type { UiActions } from './uiContext.tsx';

type Overlay =
  | { kind: 'none' }
  | { kind: 'palette' }
  | { kind: 'help' }
  | { kind: 'task'; taskId: string | null; defaults: Partial<TaskInput> };

const NAV = [
  { to: '/', label: 'Today', end: true },
  { to: '/week', label: 'Week' },
  { to: '/focus', label: 'Focus', key: 'F' },
  { to: '/goals', label: 'Goals' },
  { to: '/review', label: 'Review' },
  { to: '/settings', label: 'Settings' },
];

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

function useTheme(theme: Theme) {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === Theme.Dark || (theme === Theme.System && media.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}

export function Layout() {
  const navigate = useNavigate();
  const settings = useSettings();
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' });
  const close = useCallback(() => setOverlay({ kind: 'none' }), []);
  useTheme(settings.theme);

  const ui = useMemo<UiActions>(
    () => ({
      editTask: (target) =>
        setOverlay(
          'taskId' in target
            ? { kind: 'task', taskId: target.taskId, defaults: {} }
            : { kind: 'task', taskId: null, defaults: target.defaults },
        ),
      openPalette: () => setOverlay({ kind: 'palette' }),
    }),
    [],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOverlay((o) => (o.kind === 'palette' ? { kind: 'none' } : { kind: 'palette' }));
        return;
      }
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTyping(event.target) ||
        overlay.kind !== 'none'
      ) {
        return;
      }
      if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        ui.editTask({ defaults: {} });
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        void navigate('/focus');
      } else if (event.key === '?') {
        setOverlay({ kind: 'help' });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, overlay.kind, ui]);

  return (
    <UiContext.Provider value={ui}>
      <div className="app">
        <nav className="sidebar">
          <div className="brand">
            <img src="/icon.svg" alt="" />
            MountDone
          </div>
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className="nav-link">
              {item.label}
              {item.key && <kbd>{item.key}</kbd>}
            </NavLink>
          ))}
          <div className="sidebar-footer">
            <TimerChip />
            <button className="btn" onClick={() => ui.editTask({ defaults: {} })}>
              + New task <kbd>N</kbd>
            </button>
            <button className="btn ghost small" onClick={() => setOverlay({ kind: 'palette' })}>
              Command menu <kbd>⌘K</kbd>
            </button>
            <SyncIndicator />
          </div>
        </nav>
        <main>
          <Outlet />
        </main>
      </div>
      {overlay.kind === 'palette' && <CommandPalette onClose={close} />}
      {overlay.kind === 'help' && <ShortcutHelp onClose={close} />}
      {overlay.kind === 'task' && (
        <TaskEditor taskId={overlay.taskId} defaults={overlay.defaults} onClose={close} />
      )}
    </UiContext.Provider>
  );
}
