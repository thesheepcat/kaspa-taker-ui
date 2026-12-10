import { ArrowLeftRight, History, Settings, Store } from 'lucide-react';
import { Navigate, NavLink, Outlet } from 'react-router';
import logo from '@/assets/kaspa-icon-green-white.svg';
import { useAtom } from '@/services/atom';
import { vaultState } from '@/services/vault-service';
import { useSwaps } from '@/services/swap-service';
import { LIVE } from '@/core/swap/status';
import { cn } from '@/lib/utils';
import { StatusBar } from './StatusBar';

const NAV = [
  { to: '/markets', label: 'Markets', icon: Store },
  { to: '/swap/new', label: 'New swap', icon: ArrowLeftRight },
  { to: '/swaps', label: 'Swaps', icon: History },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell() {
  const vault = useAtom(vaultState);
  const live = useSwaps().records.filter((r) => LIVE.has(r.status)).length;
  if (vault.phase !== 'unlocked') return <Navigate to="/unlock" replace />;
  return (
    <div className="flex h-screen flex-col">
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Main"
          className="flex w-56 shrink-0 flex-col gap-1 border-r bg-sidebar p-3 text-sidebar-foreground"
        >
          <div className="mb-4 flex items-center gap-2 px-2 py-1">
            <img src={logo} alt="" className="size-8" />
            <span className="font-semibold">KaspaSwap Taker</span>
          </div>
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent',
                  isActive && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
                )
              }
            >
              <Icon className="size-4" />
              {label}
              {to === '/swaps' && live > 0 && (
                <span className="ml-auto rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground">
                  {live}
                  <span className="sr-only"> in progress</span>
                </span>
              )}
            </NavLink>
          ))}
          <div className="mt-auto px-2 text-xs text-muted-foreground">v{__APP_VERSION__}</div>
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto p-6">
          <Outlet />
        </main>
      </div>
      <StatusBar />
    </div>
  );
}
