import { useState, useEffect } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Home, Settings, Clock, Search, Wrench, PanelLeft, Sun, Moon,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { AgentSwitcher } from './AgentSwitcher';
import { CoworkerSidebar } from './CoworkerSidebar';
import { HiveMark } from './HiveMark';
import { useThemeStore } from '../../stores/themeStore';
import { startActivityStream } from '../../stores/activityStore';

function RailLink({ to, icon, label, activeMatch }) {
  const NavIcon = icon;
  const location = useLocation();
  const matched = activeMatch ? activeMatch(location.pathname) : null;

  return (
    <NavLink
      to={to}
      end={to === '/'}
      title={label}
      aria-label={label}
      className={({ isActive }) => {
        const active = matched !== null ? matched : isActive;
        return cn(
          'relative w-9 h-9 rounded-lg flex items-center justify-center transition-colors',
          active
            ? 'nav-active'
            : 'text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)]',
        );
      }}
    >
      {({ isActive }) => {
        const active = matched !== null ? matched : isActive;
        return (
          <>
            {active && (
              <span
                aria-hidden="true"
                className="absolute -left-2.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--accent)]"
              />
            )}
            <NavIcon size={17} />
          </>
        );
      }}
    </NavLink>
  );
}

export function Layout({ children }) {
  useEffect(startActivityStream, []);
  const location = useLocation();
  const isConversationPage = location.pathname.startsWith('/chat/') || location.pathname.startsWith('/room/');
  const isHomePage = location.pathname === '/';
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 900 : false));

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => setIsNarrow(window.innerWidth < 900);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const defaultRosterOpen = !isNarrow && (isHomePage || isConversationPage);
  const narrowLocation = isNarrow ? location.key : null;

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [rosterOverride, setRosterOverride] = useState(null);
  const { theme, setTheme } = useThemeStore();

  const rosterOpen = rosterOverride !== null ? rosterOverride : defaultRosterOpen;

  useEffect(() => {
    setRosterOverride(null);
  }, [defaultRosterOpen, narrowLocation]);

  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSwitcherOpen(o => !o);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setRosterOverride(prev => !(prev !== null ? prev : defaultRosterOpen));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [defaultRosterOpen]);

  const toggleRoster = () => setRosterOverride(!rosterOpen);

  return (
    <div className="flex h-screen bg-[var(--hive-bg)] text-gray-100 overflow-hidden">
      {/* Tier 1: Ultra-clean 4-icon Workspace Rail */}
      <nav
        aria-label="Workspace navigation"
        className="w-14 flex-shrink-0 bg-[var(--hive-rail)] border-r border-[var(--hive-border)] flex flex-col items-center py-3 select-none z-20"
      >
        <NavLink
          to="/"
          title="Hive Home"
          aria-label="Hive Home"
          className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-[var(--hive-surface-hover)] transition-colors mb-3"
        >
          <HiveMark size={28} title="" />
        </NavLink>

        {/* Core 4 workspace surfaces */}
        <div className="flex flex-col items-center gap-1.5">
          <RailLink
            to="/"
            icon={Home}
            label="Home"
            activeMatch={(p) => p === '/' || p.startsWith('/chat/') || p.startsWith('/room/')}
          />
          <RailLink
            to="/automations"
            icon={Clock}
            label="Automations"
            activeMatch={(p) => p.startsWith('/automations') || p.startsWith('/schedules') || p.startsWith('/webhooks')}
          />
          <RailLink
            to="/skills"
            icon={Wrench}
            label="Skills & MCP"
          />
          <RailLink
            to="/settings"
            icon={Settings}
            label="Settings"
            activeMatch={(p) => p.startsWith('/settings') || p.startsWith('/models')}
          />
        </div>

        {/* Bottom utilities */}
        <div className="mt-auto flex flex-col items-center gap-1 pt-2.5 border-t border-[var(--hive-border)] w-10">
          <button
            type="button"
            onClick={toggleRoster}
            title={rosterOpen ? 'Hide coworkers sidebar (⌘B)' : 'Show coworkers sidebar (⌘B)'}
            aria-label={rosterOpen ? 'Hide coworkers sidebar' : 'Show coworkers sidebar'}
            aria-pressed={rosterOpen}
            className={cn(
              'w-9 h-9 rounded-lg flex items-center justify-center transition-colors',
              rosterOpen
                ? 'text-gray-100 bg-[var(--hive-surface-hover)]'
                : 'text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)]',
            )}
          >
            <PanelLeft size={16} />
          </button>

          <button
            type="button"
            onClick={() => setSwitcherOpen(true)}
            title="Quick switch coworker (⌘K)"
            aria-label="Quick switch coworker"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] transition-colors"
          >
            <Search size={16} />
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] transition-colors"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <span className="text-[10px] font-mono text-gray-600 mt-0.5 select-none">v2.1</span>
        </div>
      </nav>

      {/* Tier 2: Collapsible Workspace Sidebar (Rooms + Coworkers) */}
      {rosterOpen && (
        <div className={isNarrow ? 'fixed inset-y-0 left-14 right-0 z-20 flex' : 'contents'}>
          <CoworkerSidebar onCollapse={() => setRosterOverride(false)} />
          {isNarrow && (
            <button
              type="button"
              aria-label="Dismiss coworkers sidebar"
              className="flex-1 bg-black/40"
              onClick={() => setRosterOverride(false)}
            />
          )}
        </div>
      )}

      {/* Main workspace canvas */}
      <main
        inert={isNarrow && rosterOpen}
        className={cn(
          'flex-1 min-w-0',
          isConversationPage
            ? 'flex flex-col overflow-hidden'
            : isHomePage
              ? 'overflow-y-auto'
              : 'overflow-y-auto p-6',
        )}
      >
        {children}
      </main>

      <AgentSwitcher open={switcherOpen} onClose={() => setSwitcherOpen(false)} />
    </div>
  );
}
