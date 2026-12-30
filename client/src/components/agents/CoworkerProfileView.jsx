import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  MessageSquare, Wrench, Zap, Hash, Brain, Sparkles, Save,
  SlidersHorizontal, Clock, ArrowRight, RefreshCw, Activity, Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useAgentStore } from '../../stores/agentStore';
import { useActivityStore } from '../../stores/activityStore';
import { AgentAvatar } from './AgentAvatar';
import { DeleteConfirm } from './DeleteConfirm';
import { Button } from '../ui/Button';
import { ModelSelect } from '../ui/ModelSelect';
import { cn, formatDate } from '../../lib/utils';
import { toast } from '../../stores/toastStore';

const AVATAR_SWATCHES = [
  '#d97706', '#f59e0b', '#10b981', '#0f766e', '#0ea5e9',
  '#8b5cf6', '#ec4899', '#ef4444', '#64748b',
];

function MetricCard({ icon, label, value, sub }) {
  const Icon = icon;
  return (
    <div className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-4 flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs text-gray-500">
        <span>{label}</span>
        <Icon size={13} className="text-gray-500" />
      </div>
      <p className="text-xl font-semibold text-gray-100 tracking-tight mt-0.5">{value}</p>
      {sub && <p className="text-[11px] text-gray-500 truncate">{sub}</p>}
    </div>
  );
}

export function CoworkerProfileView({ agent, onAgentUpdated, onDeleted, onOpenEditor, onSelectSession }) {
  const { updateAgent, deleteAgent } = useAgentStore();
  const isStreaming = useActivityStore(s => s.statuses[agent.id] === 'streaming');

  const [stats, setStats] = useState(null);
  const [models, setModels] = useState({});
  const [loadingStats, setLoadingStats] = useState(true);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [name, setName] = useState(agent.name || '');
  const [role, setRole] = useState(agent.persona_role || '');
  const [personality, setPersonality] = useState(agent.personality || agent.description || '');
  const [model, setModel] = useState(agent.model || '');
  const [avatarColor, setAvatarColor] = useState(agent.avatar_color || '#d97706');
  const [savingProfile, setSavingProfile] = useState(false);

  const [memory, setMemory] = useState('');
  const [savedMemory, setSavedMemory] = useState('');
  const [savingMemory, setSavingMemory] = useState(false);

  useEffect(() => {
    setName(agent.name || '');
    setRole(agent.persona_role || '');
    setPersonality(agent.personality || agent.description || '');
    setModel(agent.model || '');
    setAvatarColor(agent.avatar_color || '#d97706');
  }, [agent]);

  const loadData = useCallback(async () => {
    setLoadingStats(true);
    try {
      const [st, mem, allModels] = await Promise.all([
        api.getAgentStats(agent.id).catch(() => null),
        api.getAgentMemory(agent.id).catch(() => ({ content: '' })),
        api.getAllModels().catch(() => ({})),
      ]);
      setStats(st);
      const memText = typeof mem === 'string' ? mem : (mem?.content || '');
      setMemory(memText);
      setSavedMemory(memText);
      setModels(allModels || {});
    } finally {
      setLoadingStats(false);
    }
  }, [agent.id]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    const onSaved = (e) => {
      if (!e?.detail?.agentId || e.detail.agentId === agent.id) loadData();
    };
    window.addEventListener('hive:session-saved', onSaved);
    return () => window.removeEventListener('hive:session-saved', onSaved);
  }, [agent.id, loadData]);

  const lastActive = stats?.last_active || agent.last_active || stats?.recent_sessions?.[0]?.modified_at || null;

  const handleDelete = async () => {
    try {
      await deleteAgent(agent.id);
      toast.success(`Removed ${agent.name}`);
      onDeleted?.();
    } catch (e) {
      toast.error(e.message || 'Could not remove coworker');
    }
  };

  const profileDirty =
    name.trim() !== (agent.name || '') ||
    role.trim() !== (agent.persona_role || '') ||
    personality.trim() !== (agent.personality || agent.description || '') ||
    model !== (agent.model || '') ||
    avatarColor !== (agent.avatar_color || '#d97706');

  const memoryDirty = memory !== savedMemory;

  const handleSaveProfile = async () => {
    if (!name.trim()) {
      toast.error('Coworker name is required');
      return;
    }
    setSavingProfile(true);
    try {
      await updateAgent(agent.id, {
        name: name.trim(),
        persona_role: role.trim(),
        personality: personality.trim(),
        description: personality.trim(),
        model,
        avatar_color: avatarColor,
      });
      toast.success('Profile updated');
      onAgentUpdated?.();
    } catch (e) {
      toast.error(e.message || 'Could not save profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveMemory = async () => {
    setSavingMemory(true);
    try {
      await api.updateAgentMemory(agent.id, memory);
      setSavedMemory(memory);
      toast.success('Memory saved');
    } catch (e) {
      toast.error(e.message || 'Could not save memory');
    } finally {
      setSavingMemory(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-7">
      <div className="max-w-3xl mx-auto w-full flex flex-col gap-6">
        {/* Workday Employee Header Card */}
        <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-5 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-start gap-4">
            <div className="relative flex-shrink-0">
              <AgentAvatar name={name || agent.name} color={avatarColor} size={56} />
              <span
                title={isStreaming ? 'Working' : agent.last_active ? 'Available' : 'Ready'}
                className={cn(
                  'absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full ring-2 ring-[var(--hive-surface)]',
                  isStreaming ? 'bg-amber-400 animate-pulse' : agent.last_active ? 'bg-emerald-500' : 'bg-gray-600',
                )}
              />
            </div>

            <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-gray-500 mb-1">Name</label>
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  className="w-full bg-[var(--hive-bg)] border border-[var(--hive-border-strong)] rounded-lg px-3 py-1.5 text-sm font-semibold text-gray-100 focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-gray-500 mb-1">Role / Title</label>
                <input
                  value={role}
                  onChange={e => setRole(e.target.value)}
                  placeholder="e.g. Software Engineer, Research Analyst"
                  className="w-full bg-[var(--hive-bg)] border border-[var(--hive-border-strong)] rounded-lg px-3 py-1.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <ModelSelect
              value={model}
              onChange={setModel}
              groupedModels={models}
              label="Assigned Model"
              placeholder="Choose a model…"
            />
            <div>
              <span className="block text-[11px] font-medium text-gray-500 mb-2">Badge Color</span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {AVATAR_SWATCHES.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAvatarColor(c)}
                    aria-label={`Color ${c}`}
                    style={{ backgroundColor: c }}
                    className={cn(
                      'w-5 h-5 rounded-full transition-transform hover:scale-110',
                      avatarColor === c && 'ring-2 ring-offset-2 ring-offset-[var(--hive-surface)] ring-white scale-110',
                    )}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-1">Working Style &amp; Personality</label>
            <textarea
              value={personality}
              onChange={e => setPersonality(e.target.value)}
              rows={2}
              placeholder="How this coworker communicates, verifies work, and collaborates…"
              className="w-full bg-[var(--hive-bg)] border border-[var(--hive-border-strong)] rounded-xl px-3 py-2 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-[var(--accent)] resize-none leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--hive-border)]">
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={onOpenEditor}>
                <SlidersHorizontal size={13} /> Prompt, Tools &amp; Advanced
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-red-400 hover:text-red-300"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 size={13} /> Delete coworker
              </Button>
            </div>
            <Button size="sm" onClick={handleSaveProfile} disabled={!profileDirty || savingProfile}>
              <Save size={13} /> {savingProfile ? 'Saving…' : 'Save Profile'}
            </Button>
          </div>
        </section>

        {/* Live Performance & Activity Scorecard */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
              <Activity size={13} /> Performance &amp; Activity
            </h2>
            <button
              type="button"
              onClick={loadData}
              className="p-1 text-gray-500 hover:text-gray-200 rounded transition-colors"
              title="Refresh metrics"
            >
              <RefreshCw size={12} className={loadingStats ? 'animate-spin' : ''} />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <MetricCard
              icon={MessageSquare}
              label="Conversations"
              value={stats ? stats.total_sessions : '—'}
              sub={lastActive ? formatDate(lastActive) : 'Not started yet'}
            />
            <MetricCard
              icon={Sparkles}
              label="Replies"
              value={stats ? stats.total_replies : '—'}
              sub={stats ? `${stats.dm_replies} DM · ${stats.room_replies} room` : undefined}
            />
            <MetricCard
              icon={Wrench}
              label="Tool Calls"
              value={stats ? stats.total_tool_calls : '—'}
              sub={`${agent.tools?.length || 0} tool group${agent.tools?.length === 1 ? '' : 's'} active`}
            />
            <MetricCard
              icon={Zap}
              label={stats?.avg_tps ? 'Avg Speed' : 'Tokens Out'}
              value={stats?.avg_tps ? `${stats.avg_tps} tok/s` : stats ? (stats.total_output_tokens || 0).toLocaleString() : '—'}
              sub={stats?.total_output_tokens ? `${stats.total_output_tokens.toLocaleString()} tokens generated` : 'No runs yet'}
            />
          </div>
        </section>

        {/* Capabilities + Rooms Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Capabilities</h3>
              <button type="button" onClick={onOpenEditor} className="text-xs text-blue-400 hover:text-blue-300">
                Edit
              </button>
            </div>
            <div>
              <p className="text-[11px] text-gray-500 mb-1.5">Skills</p>
              {Array.isArray(agent.skills) && agent.skills.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {agent.skills.map(s => (
                    <span key={s} className="px-2 py-0.5 text-xs rounded-full bg-teal-600/15 border border-teal-500/25 text-teal-300">
                      {s}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-500">No skills attached</p>
              )}
            </div>
            <div>
              <p className="text-[11px] text-gray-500 mb-1.5">Enabled Tools</p>
              {Array.isArray(agent.tools) && agent.tools.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {agent.tools.map(t => (
                    <span key={t} className="px-2 py-0.5 text-xs font-mono rounded-md bg-[var(--hive-bg)] border border-[var(--hive-border-strong)] text-gray-300">
                      {t}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-500">Chat only</p>
              )}
            </div>
          </section>

          <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-4 flex flex-col gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Rooms &amp; Schedules</h3>
            <div>
              <p className="text-[11px] text-gray-500 mb-1.5">Group Chat Rooms</p>
              {stats?.rooms?.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {stats.rooms.map(rm => (
                    <Link
                      key={rm.id}
                      to={`/room/${rm.id}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs bg-[var(--hive-bg)] border border-[var(--hive-border-strong)] text-gray-200 hover:border-[var(--accent)] transition-colors"
                    >
                      <Hash size={11} className="text-[var(--accent)]" />
                      <span>{rm.name}</span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-500">Not in any rooms yet</p>
              )}
            </div>
            <div className="flex items-center justify-between text-xs pt-1 border-t border-[var(--hive-border)]">
              <span className="text-gray-400 flex items-center gap-1.5">
                <Clock size={12} /> Active schedules
              </span>
              <Link to="/automations" className="text-blue-400 hover:text-blue-300 font-medium">
                {stats?.schedules_count ?? 0} configured →
              </Link>
            </div>
          </section>
        </div>

        {/* Persistent Memory */}
        <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
              <Brain size={13} /> Persistent Memory (MEMORY.md)
            </h3>
            <Button size="sm" onClick={handleSaveMemory} disabled={!memoryDirty || savingMemory}>
              <Save size={12} /> {savingMemory ? 'Saving…' : 'Save Memory'}
            </Button>
          </div>
          <textarea
            value={memory}
            onChange={e => setMemory(e.target.value)}
            rows={5}
            placeholder="Durable facts, preferences, and project context this coworker carries across conversations…"
            className="w-full bg-[var(--hive-bg)] border border-[var(--hive-border)] rounded-xl p-3 text-xs font-mono text-gray-200 placeholder-gray-500 focus:outline-none focus:border-[var(--hive-border-strong)] resize-y leading-relaxed"
          />
        </section>

        {/* Recent Threads */}
        {stats?.recent_sessions?.length > 0 && (
          <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-4 flex flex-col gap-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Recent Conversations</h3>
            <div className="flex flex-col gap-1.5">
              {stats.recent_sessions.map(sess => (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => onSelectSession?.(sess.id)}
                  className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[var(--hive-bg)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] text-left transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-gray-200 truncate">{sess.title}</p>
                    <p className="text-[11px] text-gray-500 mt-0.5">
                      {formatDate(sess.modified_at)} · {sess.user_message_count} message{sess.user_message_count === 1 ? '' : 's'}
                    </p>
                  </div>
                  <ArrowRight size={13} className="text-gray-500 flex-shrink-0" />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      <DeleteConfirm
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        itemName={agent.name}
        itemType="coworker"
      />
    </div>
  );
}
