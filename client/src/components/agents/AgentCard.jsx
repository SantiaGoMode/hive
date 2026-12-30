import { MessageSquare, Edit2, Trash2, Clock, Download, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { AgentAvatar } from './AgentAvatar';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { cn, formatDate, download } from '../../lib/utils';
import { useActivityStore } from '../../stores/activityStore';
import { formatJobPhase } from '../../lib/chiefOfStaff';
import { modelBadge } from '../../lib/modelLabels';

const EXPORT_FIELDS = [
  'name', 'persona_role', 'personality', 'model',
  'avatar_color', 'temperature', 'max_tokens', 'context_length', 'system_prompt', 'tools', 'skills',
];

export function AgentCard({ agent, onEdit, onDelete }) {
  const navigate = useNavigate();
  const isStreaming = useActivityStore(s => s.statuses[agent.id] === 'streaming');
  const activeJob = useActivityStore(s => Object.values(s.jobs || {}).find(j => j.agentId === agent.id) || null);
  const model = agent.model ? modelBadge(agent.model) : null;

  const handleExport = (e) => {
    e.stopPropagation();
    const data = Object.fromEntries(EXPORT_FIELDS.map(k => [k, agent[k] ?? null]));
    download(JSON.stringify(data, null, 2), `${agent.name.replace(/\s+/g, '-').toLowerCase()}.agent.json`, 'application/json');
  };

  return (
    <div
      className="group bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] rounded-2xl p-4 flex flex-col gap-3 transition-all"
    >
      {/* Header */}
      <div className="relative flex items-start gap-3">
        <div className="relative flex-shrink-0">
          <AgentAvatar name={agent.name} color={agent.avatar_color} size={38} />
          <span
            title={isStreaming ? 'Working' : agent.last_active ? 'Available' : 'New'}
            className={cn(
              'absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--hive-surface)]',
              isStreaming
                ? 'bg-amber-400 animate-pulse'
                : agent.last_active
                  ? 'bg-emerald-500'
                  : 'bg-gray-600',
            )}
          />
        </div>

        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-sm text-gray-100 truncate">{agent.name}</h3>
          {agent.persona_role ? (
            <p className="text-xs font-medium mt-0.5 truncate" style={{ color: agent.avatar_color }}>
              {agent.persona_role}
            </p>
          ) : model ? (
            <Badge color={model.color} className="mt-1 max-w-full truncate" title={model.title}>{model.text}</Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-0.5 flex-shrink-0 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity">
          <Button size="icon" variant="ghost" onClick={() => onEdit(agent)} title="Edit coworker" aria-label={`Edit ${agent.name}`} className="w-7 h-7">
            <Edit2 size={13} />
          </Button>
          <Button size="icon" variant="ghost" onClick={handleExport} title="Export coworker config" aria-label={`Export ${agent.name}`} className="w-7 h-7">
            <Download size={13} />
          </Button>
          <Button size="icon" variant="ghost" onClick={() => onDelete(agent)} title="Delete coworker" aria-label={`Delete ${agent.name}`} className="w-7 h-7">
            <Trash2 size={13} className="text-red-400" />
          </Button>
        </div>
      </div>

      {agent.persona_role && model && (
        <div className="-mt-1">
          <Badge color={model.color} className="max-w-full truncate text-[11px]" title={model.title}>{model.text}</Badge>
        </div>
      )}

      {activeJob && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5 text-amber-300 font-medium min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
            <span className="truncate">{formatJobPhase(activeJob.phase, activeJob.currentTool)}</span>
          </div>
          {activeJob.task && (
            <p className="text-gray-400 truncate mt-0.5" title={activeJob.task}>
              {activeJob.task}
            </p>
          )}
        </div>
      )}

      {(agent.personality || agent.description) && (
        <p className="text-xs text-gray-400 line-clamp-2 leading-relaxed" title={agent.personality || agent.description}>
          {agent.personality || agent.description}
        </p>
      )}

      {Array.isArray(agent.skills) && agent.skills.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {agent.skills.slice(0, 3).map(skill => (
            <span
              key={skill}
              className="px-2 py-0.5 text-[11px] rounded-full bg-teal-600/15 border border-teal-500/25 text-teal-300 truncate max-w-[140px]"
              title={skill}
            >
              {skill}
            </span>
          ))}
          {agent.skills.length > 3 && (
            <span className="px-2 py-0.5 text-[11px] rounded-full bg-[var(--hive-elevated)] border border-[var(--hive-border-strong)] text-gray-400">
              +{agent.skills.length - 3}
            </span>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 mt-auto pt-2 border-t border-[var(--hive-border)]">
        <div className="flex items-center gap-1.5 text-[11px] text-gray-500 min-w-0">
          {agent.last_active ? (
            <>
              <Clock size={11} className="flex-shrink-0" />
              <span className="truncate">{formatDate(agent.last_active)}</span>
            </>
          ) : (
            <span className="text-gray-600">Ready</span>
          )}
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => navigate(`/chat/${agent.id}`, { state: { view: 'profile' } })}
            title="View coworker profile & metrics"
            aria-label={`View ${agent.name} profile`}
            className="w-8 h-8 rounded-lg text-gray-400 hover:text-gray-100"
          >
            <UserRound size={14} />
          </Button>
          <Button size="sm" onClick={() => navigate(`/chat/${agent.id}`)} className="rounded-lg">
            <MessageSquare size={13} /> Chat
          </Button>
        </div>
      </div>
    </div>
  );
}
