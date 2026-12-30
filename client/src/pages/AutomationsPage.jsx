import { useState, useEffect } from 'react';
import { Clock, Webhook } from 'lucide-react';
import SchedulesPage from './SchedulesPage';
import WebhooksPage from './WebhooksPage';
import { cn } from '../lib/utils';

export function AutomationsPage({ defaultTab = 'schedules' }) {
  const [tab, setTab] = useState(defaultTab);

  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  return (
    <div className="flex flex-col gap-6 max-w-6xl mx-auto min-h-[calc(100vh-3.5rem)]">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">Automations</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Scheduled runs and incoming webhooks that trigger coworkers unattended
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] self-start">
          {[
            { id: 'schedules', label: 'Schedules', icon: Clock },
            { id: 'webhooks', label: 'Webhooks', icon: Webhook },
          ].map(({ id, label, icon }) => {
            const TabIcon = icon;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                  tab === id
                    ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                    : 'text-gray-400 hover:text-gray-200',
                )}
              >
                <TabIcon size={13} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'schedules' ? (
        <div className="flex-1">
          <SchedulesPage embedded />
        </div>
      ) : (
        <div className="flex-1 flex flex-col rounded-2xl border border-[var(--hive-border)] overflow-hidden min-h-[600px]">
          <WebhooksPage />
        </div>
      )}
    </div>
  );
}

export default AutomationsPage;
