import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { Layout } from './components/ui/Layout';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { Toaster } from './components/ui/Toast';
import { AuthGate } from './components/ui/AuthGate';
import { useThemeStore } from './stores/themeStore';
import { api } from './lib/api';
import { needsSetup } from './lib/setupWizard';

const lazyNamed = (loader, exportName) => lazy(() => (
  loader().then(module => ({ default: module[exportName] }))
));

const Dashboard = lazyNamed(() => import('./pages/Dashboard'), 'Dashboard');
const ChatPage = lazyNamed(() => import('./pages/ChatPage'), 'ChatPage');
const RoomPage = lazyNamed(() => import('./pages/RoomPage'), 'RoomPage');
const AutomationsPage = lazyNamed(() => import('./pages/AutomationsPage'), 'AutomationsPage');
const SettingsPage = lazyNamed(() => import('./pages/SettingsPage'), 'SettingsPage');
const ColonyPage = lazy(() => import('./pages/ColonyPage'));
const StaffPage = lazy(() => import('./pages/StaffPage'));
const SkillsPage = lazy(() => import('./pages/SkillsPage'));
const SetupPage = lazyNamed(() => import('./pages/SetupPage'), 'SetupPage');

// Fresh installs (wizard never completed, zero agents) get routed to /setup
// once per app load. Errors are ignored — an unauthenticated fetch just means
// the AuthGate is about to take over.
function FirstRunRedirect() {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (location.pathname === '/setup') return;
    let cancelled = false;
    Promise.all([api.getAgents(), api.getSetupSummary()])
      .then(([agents, setupStatus]) => {
        if (!cancelled && needsSetup({ setupStatus, agents })) {
          navigate('/setup', { replace: true });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function RouteFallback() {
  return (
    <div className="flex items-center justify-center h-64 text-gray-500 text-sm">
      Loading...
    </div>
  );
}

export default function App() {
  const loadTheme = useThemeStore(s => s.load);
  useEffect(() => { loadTheme(); }, [loadTheme]);

  return (
    <BrowserRouter>
      <Layout>
        <ErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/chat/:agentId" element={<ChatPage />} />
              <Route path="/room/:roomId" element={<RoomPage />} />

              {/* Consolidated Automations (Schedules + Webhooks) */}
              <Route path="/automations" element={<AutomationsPage defaultTab="schedules" />} />
              <Route path="/schedules" element={<AutomationsPage defaultTab="schedules" />} />
              <Route path="/webhooks" element={<AutomationsPage defaultTab="webhooks" />} />
              <Route path="/pipelines" element={<Navigate to="/automations" replace />} />

              {/* Skills & MCP */}
              <Route path="/skills" element={<SkillsPage />} />

              {/* Consolidated Settings (General + Models & Providers + Integrations) */}
              <Route path="/settings" element={<SettingsPage defaultTab="general" />} />
              <Route path="/models" element={<SettingsPage defaultTab="models" />} />

              {/* Quiet deep-link routes for background missions & detailed staff history */}
              <Route path="/colony/*" element={<ColonyPage />} />
              <Route path="/staff" element={<StaffPage />} />
              <Route path="/setup" element={<SetupPage />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </Layout>
      <FirstRunRedirect />
      <Toaster />
      <AuthGate />
    </BrowserRouter>
  );
}
