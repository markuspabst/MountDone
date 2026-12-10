import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { useSyncStatus } from './app/queries.ts';
import { syncEngine } from './app/services.ts';
import { SyncState } from './app/syncEngine.ts';
import { Layout } from './ui/Layout.tsx';
import { FocusPage } from './ui/pages/FocusPage.tsx';
import { GoalDetailPage } from './ui/pages/GoalDetailPage.tsx';
import { GoalsPage } from './ui/pages/GoalsPage.tsx';
import { LoginPage } from './ui/pages/LoginPage.tsx';
import { ReviewPage } from './ui/pages/ReviewPage.tsx';
import { SettingsPage } from './ui/pages/SettingsPage.tsx';
import { TodayPage } from './ui/pages/TodayPage.tsx';
import { WeekPage } from './ui/pages/WeekPage.tsx';
import './ui/styles.css';

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <TodayPage /> },
      { path: '/week', element: <WeekPage /> },
      { path: '/focus', element: <FocusPage /> },
      { path: '/focus/:taskId', element: <FocusPage /> },
      { path: '/goals', element: <GoalsPage /> },
      { path: '/goals/:goalId', element: <GoalDetailPage /> },
      { path: '/review', element: <ReviewPage /> },
      { path: '/settings', element: <SettingsPage /> },
    ],
  },
]);

/** Shows the login page until a session exists; nothing while the saved session loads. */
function AuthGate() {
  const { state } = useSyncStatus();
  if (state === SyncState.Starting) {
    return null;
  }
  if (state === SyncState.SignedOut) {
    return <LoginPage />;
  }
  return <RouterProvider router={router} />;
}

void syncEngine.start();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate />
  </StrictMode>,
);
