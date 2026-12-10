import { useEffect, useState } from 'react';
import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import { ThemeProvider, useTheme } from 'next-themes';
import { Loader2 } from 'lucide-react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/components/layout/AppShell';
import { MarketsPage } from '@/pages/Markets';
import { NewSwapPage } from '@/pages/NewSwap';
import { SwapDetailPage } from '@/pages/SwapDetail';
import { SwapsPage } from '@/pages/Swaps';
import { SettingsPage } from '@/pages/Settings';
import { UnlockPage } from '@/pages/Unlock';
import { initApp } from '@/services/app-init';
import { useAtom } from '@/services/atom';
import { settingsState } from '@/services/settings-service';

const devRoutes = import.meta.env.DEV
  ? [
      {
        path: '/dev/gallery',
        lazy: () => import('@/pages/dev/SwapGallery').then((m) => ({ Component: m.SwapGalleryPage })),
      },
    ]
  : [];

const router = createHashRouter([
  ...devRoutes,
  { path: '/unlock', element: <UnlockPage /> },
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/markets" replace /> },
      { path: 'markets', element: <MarketsPage /> },
      { path: 'swap/new', element: <NewSwapPage /> },
      { path: 'swap/:id', element: <SwapDetailPage /> },
      { path: 'swaps', element: <SwapsPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/markets" replace /> },
    ],
  },
]);

/** The stored theme wins over next-themes' own localStorage copy. */
function ThemeSync() {
  const { theme } = useAtom(settingsState);
  const { setTheme } = useTheme();
  useEffect(() => setTheme(theme), [theme, setTheme]);
  return null;
}

export default function App() {
  const [boot, setBoot] = useState<'starting' | 'ready' | Error>('starting');
  useEffect(() => {
    initApp().then(
      () => setBoot('ready'),
      (e: unknown) => setBoot(e instanceof Error ? e : new Error(String(e))),
    );
  }, []);

  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={300}>
        <ThemeSync />
        {boot === 'ready' ? (
          <RouterProvider router={router} />
        ) : boot === 'starting' ? (
          <div className="flex h-screen items-center justify-center">
            <Loader2 className="animate-spin text-muted-foreground" aria-label="Starting" />
          </div>
        ) : (
          <p role="alert" className="p-6 text-destructive">
            The app could not start: {boot.message}
          </p>
        )}
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  );
}
