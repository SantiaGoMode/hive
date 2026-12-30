import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Plus, Search, MessageSquare, Clock, Upload, Download, ChevronRight, ChevronDown,
  Zap, RefreshCw, Wifi, WifiOff, Server, CalendarDays, Bot, AlertTriangle,
  CheckCircle, XCircle, Square, Loader2, Settings, Gauge, Send, Hash, UserPlus, Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAgentStore } from '../stores/agentStore';
import { useRoomStore } from '../stores/roomStore';
import { useActivityStore } from '../stores/activityStore';
import { AgentCard } from '../components/agents/AgentCard';
import { AgentAvatar } from '../components/agents/AgentAvatar';
import { AgentEditor } from '../components/agents/AgentEditor';
import { HireCoworkerModal } from '../components/agents/HireCoworkerModal';
import { RoomEditorModal } from '../components/rooms/RoomEditorModal';
import { DeleteConfirm } from '../components/agents/DeleteConfirm';
import { Button } from '../components/ui/Button';
import { AgentCardSkeleton } from '../components/ui/Skeleton';
import { toast } from '../stores/toastStore';
import { api, getHiveAuthToken } from '../lib/api';
import { cn, formatDate } from '../lib/utils';
import { readSSEStream } from '../lib/streamParser';
import { hasAnyModelOption } from '../lib/modelLabels';
import { pickStarterModel } from '../lib/starterAgent';
import { useCreateStarterAgent } from '../components/agents/useCreateStarterAgent';
import { CHIEF_ID, CHIEF_PLACEHOLDER, chiefModels, formatJobPhase } from '../lib/chiefOfStaff';
import { useChiefChat } from '../hooks/useChiefChat';
import { HiveMark } from '../components/ui/HiveMark';

const STARTER_MODELS = [
  { name: 'llama3.2:3b', label: 'Llama 3.2 3B', desc: 'Fast · 2 GB · Great for everyday tasks' },
  { name: 'mistral:7b', label: 'Mistral 7B', desc: 'Balanced · 4.1 GB · Strong reasoning' },
  { name: 'qwen3.5:latest', label: 'Qwen 3.5', desc: 'Advanced · 6.6 GB · Tool calling + thinking' },
];

function shortModelName(modelId = '') {
  const s = String(modelId || '').trim();
  const slash = s.indexOf('/');
  return slash > 0 ? s.slice(slash + 1) : s;
}

function statusTone(ok, warn = false) {
  if (ok) return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
  if (warn) return 'border-yellow-500/30 bg-yellow-500/10 text-yellow-300';
  return 'border-red-500/30 bg-red-500/10 text-red-300';
}

function StatusBadge({ ok, warn, children }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${statusTone(ok, warn)}`}>
      {ok ? <CheckCircle size={11} /> : warn ? <AlertTriangle size={11} /> : <XCircle size={11} />}
      {children}
    </span>
  );
}

function DashboardLink({ icon, children, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
    >
      {icon}
      {children}
    </button>
  );
}

function WorkspaceStatusBar({ models, coworkersCount = 0, roomsCount = 0 }) {
  const navigate = useNavigate();
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [stopping, setStopping] = useState(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setMetrics(await api.getSystemMetrics());
    } catch {
      setMetrics(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  const handleStop = async (modelName) => {
    setStopping(modelName);
    try {
      await api.stopModel(modelName);
      toast.success(`Unloaded ${modelName}`);
      await refresh();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setStopping(null);
    }
  };

  const ollama = metrics?.ollama;
  const installedOllama = Array.isArray(models?.ollama) ? models.ollama : [];
  const loaded = Array.isArray(ollama?.loaded_model_details) ? ollama.loaded_model_details : [];
  const logs = (metrics?.recent_logs || []).filter(l => l.level === 'warn' || l.level === 'error').slice(-5).reverse();
  const lifecycleEntries = Object.values(metrics?.scheduler_lifecycle || {});
  const schedulerErrors = lifecycleEntries.filter(s => s?.last_error || s?.status_error);
  const schedulerRunning = lifecycleEntries.some(s => s.running);

  return (
    <section className="rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] overflow-hidden">
      {/* Slim summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-gray-400 hover:text-gray-200 transition-colors"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-gray-300">
            <Gauge size={13} className="text-blue-400" />
            Workspace Health
          </span>

          <span className="inline-flex items-center gap-1.5">
            <span className={cn('w-1.5 h-1.5 rounded-full', ollama?.reachable ? 'bg-emerald-400' : ollama ? 'bg-red-400' : 'bg-gray-600')} />
            <span>
              Ollama: {ollama ? (ollama.reachable ? `${loaded.length} loaded · ${installedOllama.length} installed` : 'Unreachable') : 'Checking…'}
            </span>
          </span>

          <span className="hidden sm:inline text-gray-600">·</span>

          <span className="hidden sm:inline">
            Rooms: <span className="text-gray-300 font-medium">{roomsCount}</span>
          </span>

          <span className="hidden md:inline text-gray-600">·</span>

          <span className="hidden md:inline">
            Schedules: <span className="text-gray-300 font-medium">{metrics?.scheduled_tasks ?? 0}</span>
          </span>

          {logs.length > 0 && (
            <span className="text-yellow-400 font-medium">
              {logs.length} warning{logs.length === 1 ? '' : 's'}
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={refresh}
            className="p-1 text-gray-500 hover:text-gray-200 rounded transition-colors"
            title="Refresh workspace health"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] transition-colors"
          >
            <span>{expanded ? 'Hide details' : 'Details'}</span>
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        </div>
      </div>

      {/* Expandable operational details */}
      {expanded && (
        <div className="px-4 pb-4 pt-3 border-t border-[var(--hive-border)] flex flex-col gap-4">
          {!metrics && !loading ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
              Could not load system metrics.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-gray-400"><Server size={12} /> Ollama</p>
                    {ollama ? (
                      <StatusBadge ok={ollama.reachable}>{ollama.reachable ? 'Ready' : 'Unreachable'}</StatusBadge>
                    ) : <span className="text-xs text-gray-600">Loading</span>}
                  </div>
                  <p className="mt-2 text-lg font-semibold text-gray-100">{loaded.length} loaded</p>
                  <p className="text-xs text-gray-500">{installedOllama.length} installed{ollama?.url ? ` at ${ollama.url}` : ''}</p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <DashboardLink icon={<Download size={12} />} onClick={() => navigate('/models')}>Models</DashboardLink>
                    <DashboardLink icon={<Settings size={12} />} onClick={() => navigate('/settings')}>Settings</DashboardLink>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-gray-400"><Bot size={12} /> Workspace</p>
                    <StatusBadge ok>{coworkersCount > 0 ? 'Ready' : 'Empty'}</StatusBadge>
                  </div>
                  <p className="mt-2 text-lg font-semibold text-gray-100">
                    {coworkersCount} coworker{coworkersCount === 1 ? '' : 's'}
                  </p>
                  <p className="text-xs text-gray-500">{roomsCount} group room{roomsCount === 1 ? '' : 's'}</p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <DashboardLink icon={<Settings size={12} />} onClick={() => navigate('/skills')}>Skills &amp; MCP</DashboardLink>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-gray-400"><CalendarDays size={12} /> Automations</p>
                    <StatusBadge ok={schedulerRunning && schedulerErrors.length === 0} warn={!schedulerRunning && schedulerErrors.length === 0}>
                      {schedulerErrors.length ? 'Errors' : schedulerRunning ? 'Running' : 'Stopped'}
                    </StatusBadge>
                  </div>
                  <p className="mt-2 text-lg font-semibold text-gray-100">{metrics?.scheduled_tasks ?? '…'}</p>
                  <p className="text-xs text-gray-500">Scheduled runs</p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <DashboardLink icon={<CalendarDays size={12} />} onClick={() => navigate('/automations')}>Automations</DashboardLink>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-3">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-medium text-gray-400 flex items-center gap-1.5">
                      {ollama?.reachable ? <Wifi size={12} /> : <WifiOff size={12} />}
                      Loaded local models
                    </p>
                    {ollama && !ollama.reachable && <StatusBadge ok={false}>Ollama unreachable</StatusBadge>}
                  </div>
                  {loaded.length ? (
                    <div className="flex flex-col gap-2">
                      {loaded.map(m => (
                        <div key={m.name || m.model} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--hive-border)] bg-[var(--hive-surface)] px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm text-gray-200">{m.name || m.model}</p>
                            <p className="text-xs text-gray-500">{[m.parameter_size, m.quantization_level].filter(Boolean).join(' · ') || 'Loaded in memory'}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleStop(m.name || m.model)}
                            disabled={stopping === (m.name || m.model)}
                            title="Unload model from memory"
                            className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-red-700/40 bg-red-500/10 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                          >
                            {stopping === (m.name || m.model) ? <Loader2 size={10} className="animate-spin" /> : <Square size={10} />}
                            {stopping === (m.name || m.model) ? 'Stopping' : 'Unload'}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-gray-600">No Ollama models are currently loaded in memory.</p>
                  )}
                </div>

                <div className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-3">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-medium text-gray-400 flex items-center gap-1.5"><AlertTriangle size={12} /> Recent warnings/errors</p>
                    {logs.length ? <StatusBadge ok={false} warn>{logs.length} recent</StatusBadge> : <StatusBadge ok>No recent issues</StatusBadge>}
                  </div>
                  {logs.length ? (
                    <div className="flex flex-col gap-2">
                      {logs.map((log, idx) => (
                        <div key={`${log.ts}-${idx}`} className="rounded-lg border border-[var(--hive-border)] bg-[var(--hive-surface)] px-3 py-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className={log.level === 'error' ? 'text-red-300' : 'text-yellow-300'}>{log.level}</span>
                            <span className="text-gray-600">{log.ts ? new Date(log.ts).toLocaleTimeString() : ''}</span>
                          </div>
                          <p className="mt-1 text-sm text-gray-300 truncate">{log.component}: {log.event}</p>
                          {log.meta?.message && <p className="text-xs text-gray-500 truncate">{log.meta.message}</p>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-gray-600">No warnings or errors recorded.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function OllamaConnectionCheck() {
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(false);

  const runCheck = useCallback(() => (
    api.getSystemStatus()
      .then(s => setStatus({ ok: s.ollama_reachable !== false, url: s.ollama_url }))
      .catch(() => setStatus({ ok: false, url: null }))
      .finally(() => setChecking(false))
  ), []);

  useEffect(() => { runCheck(); }, [runCheck]);

  const retry = () => { setChecking(true); runCheck(); };

  if (status === null) return <p className="text-xs text-gray-600">Checking Ollama connection…</p>;
  return (
    <div className="flex items-center justify-center gap-2 text-xs">
      <span className={`inline-block w-1.5 h-1.5 rounded-full ${status.ok ? 'bg-emerald-400' : 'bg-yellow-400'}`} />
      {status.ok ? (
        <span className="text-gray-500">Ollama connected{status.url ? <> at <code className="bg-[var(--hive-surface)] px-1 rounded font-mono">{status.url}</code></> : ''}</span>
      ) : (
        <span className="text-yellow-500">
          Ollama unreachable — start it with <code className="bg-[var(--hive-surface)] px-1 rounded font-mono">ollama serve</code>
        </span>
      )}
      <button type="button" onClick={retry} disabled={checking} className="flex items-center gap-1 text-gray-500 hover:text-gray-300 disabled:opacity-50" title="Re-test Ollama connection">
        <RefreshCw size={11} className={checking ? 'animate-spin' : ''} /> Retry
      </button>
    </div>
  );
}

function OnboardingScreen({ onPull, onDismiss, onCloudSetup }) {
  const [pulling, setPulling] = useState(null);
  const [progress, setProgress] = useState({});

  const handlePull = async (modelName) => {
    setPulling(modelName);
    try {
      const token = getHiveAuthToken();
      const res = await fetch(`/api/ollama/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'x-hive-auth-token': token } : {}),
        },
        body: JSON.stringify({ name: modelName }),
      });
      for await (const d of readSSEStream(res)) {
        if (d.completed && d.total) {
          setProgress(p => ({ ...p, [modelName]: Math.round((d.completed / d.total) * 100) }));
        }
      }
      toast.success(`${modelName} pulled successfully`);
      onPull();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setPulling(null);
    }
  };

  return (
    <div className="hive-dot-field min-h-full flex flex-col items-center justify-center px-6 py-12">
      <div className="flex flex-col items-center gap-8 max-w-xl w-full text-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center shadow-sm shadow-amber-950/50">
            <HiveMark size={56} title="" />
          </div>
          <h1 className="text-2xl font-bold text-gray-100">Welcome to Hive</h1>
          <p className="text-gray-400 text-sm leading-relaxed">
            Hive runs AI coworkers locally with Ollama, and supports frontier cloud models when you add an API key.
          </p>
          <OllamaConnectionCheck />
        </div>

        <div className="w-full flex flex-col gap-3">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Choose a starter model</p>
          {STARTER_MODELS.map(m => (
            <div key={m.name} className="flex items-center justify-between bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-2xl px-4 py-3.5">
              <div className="text-left">
                <p className="text-sm font-medium text-gray-200">{m.label}</p>
                <p className="text-xs text-gray-500 mt-0.5">{m.desc}</p>
                {pulling === m.name && progress[m.name] != null && (
                  <div className="mt-2 w-40 h-1 bg-gray-700 rounded-full overflow-hidden">
                    <div className="h-full bg-blue-500 transition-all" style={{ width: `${progress[m.name]}%` }} />
                  </div>
                )}
              </div>
              <Button size="sm" onClick={() => handlePull(m.name)} disabled={!!pulling}>
                {pulling === m.name ? (
                  progress[m.name] != null ? `${progress[m.name]}%` : 'Pulling…'
                ) : (
                  <><Download size={13} /> Pull</>
                )}
              </Button>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-4">
          <button type="button" onClick={onDismiss} className="text-xs text-gray-500 hover:text-gray-300 flex items-center gap-1">
            I already have models <ChevronRight size={12} />
          </button>
          <button type="button" onClick={onCloudSetup} className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1">
            Configure cloud providers <ChevronRight size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}

function SessionSearchResults({ results, agents, onSelect }) {
  if (!results.length) return (
    <div className="text-center py-8 text-gray-500 text-sm">No matching sessions found</div>
  );

  const grouped = results.reduce((acc, r) => {
    if (!acc[r.agent_id]) acc[r.agent_id] = [];
    acc[r.agent_id].push(r);
    return acc;
  }, {});

  return (
    <div className="flex flex-col gap-4">
      {Object.entries(grouped).map(([agentId, sessions]) => {
        const agent = agents.find(a => a.id === agentId);
        return (
          <div key={agentId}>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">
              {agent?.name || agentId}
            </p>
            <div className="flex flex-col gap-2">
              {sessions.map(sess => (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => onSelect(agentId, sess.id)}
                  className="flex flex-col gap-1 p-3 rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-blue-500/50 hover:bg-blue-500/5 text-left transition-colors"
                >
                  <p className="text-sm text-gray-200 truncate">{sess.preview || sess.id.slice(0, 8)}</p>
                  <div className="flex items-center gap-3 text-xs text-gray-500">
                    <span className="flex items-center gap-1"><Clock size={10} />{formatDate(sess.modified_at)}</span>
                    <span className="flex items-center gap-1"><MessageSquare size={10} />{sess.user_message_count} messages</span>
                    {sess.matches?.length > 0 && (
                      <span className="text-blue-400">{sess.matches.length} match{sess.matches.length !== 1 ? 'es' : ''}</span>
                    )}
                  </div>
                  {sess.matches?.[0] && (
                    <p className="text-xs text-gray-500 truncate mt-0.5 italic">
                      …{sess.matches[0].content.slice(0, 80)}…
                    </p>
                  )}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Dashboard() {
  const navigate = useNavigate();
  const { agents: roster, loading, error, fetchAgents, deleteAgent } = useAgentStore();
  const agents = useMemo(() => roster.filter(a => a.id !== CHIEF_ID), [roster]);
  const { chief, opening, openChief } = useChiefChat();
  const [chosenModel, setChosenModel] = useState('');
  const { rooms, fetchRooms } = useRoomStore();
  const jobs = useActivityStore(s => s.jobs);
  const chiefJobs = useMemo(
    () => Object.values(jobs || {}).filter(j => j.parentId === CHIEF_ID),
    [jobs],
  );
  const [editingAgent, setEditingAgent] = useState(null);
  const [customModel, setCustomModel] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [hireOpen, setHireOpen] = useState(false);
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [search, setSearch] = useState('');
  const [searchMode, setSearchMode] = useState('agents');
  const [sessionResults, setSessionResults] = useState([]);
  const [sessionSearching, setSessionSearching] = useState(false);
  const [models, setModels] = useState(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [heroPrompt, setHeroPrompt] = useState('');
  const [selectedTarget, setSelectedTarget] = useState(null); // { type: 'agent' | 'room', id }
  const { create: createStarter, creating: creatingStarter } = useCreateStarterAgent();
  const searchTimeoutRef = useRef(null);
  const importInputRef = useRef(null);

  useEffect(() => {
    fetchAgents();
    fetchRooms();
    api.getAllModels().then(setModels).catch(() => setModels({}));
  }, [fetchAgents, fetchRooms]);

  const options = useMemo(() => chiefModels(models), [models]);
  const chiefModel = chosenModel || options[0]?.id;
  const quickAgents = useMemo(() => [
    chief || { ...CHIEF_PLACEHOLDER, model: chiefModel },
    ...[...agents].sort((a, b) => (b.last_active || '').localeCompare(a.last_active || '')),
  ], [chief, chiefModel, agents]);

  const activeTarget = useMemo(() => {
    if (selectedTarget?.type === 'room') {
      const r = rooms.find(x => x.id === selectedTarget.id);
      if (r) return { type: 'room', item: r };
    }
    if (selectedTarget?.type === 'agent') {
      const a = quickAgents.find(x => x.id === selectedTarget.id);
      if (a) return { type: 'agent', item: a };
    }
    return { type: 'agent', item: quickAgents[0] };
  }, [quickAgents, rooms, selectedTarget]);

  const targetingChief = activeTarget.type === 'agent' && activeTarget.item.id === CHIEF_ID;

  const handleHeroSubmit = () => {
    const prompt = heroPrompt.trim();
    if (!prompt || opening) return;
    if (activeTarget.type === 'agent' && useActivityStore.getState().chats[activeTarget.item.id]) {
      toast.error('Wait for the current response to finish or stop it before sending another message.');
      return;
    }
    if (targetingChief) {
      if (activeTarget.item.model) openChief(prompt, activeTarget.item.model);
      return;
    }
    if (activeTarget.type === 'room') {
      const hasModelMember = (activeTarget.item.members || []).some(m => m.model);
      if (!hasModelMember) {
        toast.error(`Add at least one coworker with a model to #${activeTarget.item.name}`);
        return;
      }
      setHeroPrompt('');
      navigate(`/room/${activeTarget.item.id}`, { state: { initialPrompt: prompt } });
      return;
    }
    if (!activeTarget.item.model) {
      toast.error(`${activeTarget.item.name} has no model assigned yet`);
      return;
    }
    setHeroPrompt('');
    navigate(`/chat/${activeTarget.item.id}`, { state: { initialPrompt: prompt } });
  };

  const handleEdit = (agent) => { setEditingAgent(agent); setCustomModel(''); setEditorOpen(true); };
  const handleCreate = (model = '') => {
    setEditingAgent(null);
    setCustomModel(typeof model === 'string' ? model : '');
    setEditorOpen(true);
  };

  const handleDelete = async () => {
    await deleteAgent(deleteTarget.id);
    toast.success(`Deleted ${deleteTarget.name}`);
  };

  const handleImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data.name) { toast.error('Invalid agent file — missing name'); return; }
      await api.createAgent(data);
      toast.success(`Imported ${data.name}`);
      fetchAgents();
    } catch (err) {
      toast.error(err.message || 'Failed to import agent');
    }
  };

  useEffect(() => {
    if (searchMode !== 'sessions' || !search.trim()) {
      setSessionResults([]);
      return;
    }
    clearTimeout(searchTimeoutRef.current);
    setSessionSearching(true);
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const results = await api.searchSessions(search.trim());
        setSessionResults(results);
      } catch { setSessionResults([]); }
      finally { setSessionSearching(false); }
    }, 400);
  }, [search, searchMode]);

  const handleSessionSelect = useCallback((agentId, sessionId) => {
    navigate(`/chat/${agentId}`, { state: { sessionId } });
  }, [navigate]);

  const q = search.trim().toLowerCase();
  const filtered = agents.filter(a =>
    !q ||
    a.name.toLowerCase().includes(q) ||
    a.persona_role?.toLowerCase().includes(q) ||
    a.personality?.toLowerCase().includes(q) ||
    a.description?.toLowerCase().includes(q) ||
    a.model?.toLowerCase().includes(q) ||
    (Array.isArray(a.skills) && a.skills.some(s => String(s).toLowerCase().includes(q))),
  );

  const showOnboarding = !onboardingDismissed && models !== null && !hasAnyModelOption(models) && roster.length === 0 && !loading;
  const starterModel = !loading && agents.length === 0 ? pickStarterModel(models) : null;

  if (showOnboarding) {
    return (
      <OnboardingScreen
        onPull={() => { api.getAllModels().then(setModels).catch(() => {}); fetchAgents(); }}
        onDismiss={() => setOnboardingDismissed(true)}
        onCloudSetup={() => navigate('/settings')}
      />
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      {/* OpenBot-inspired Prompt-First Hero over subtle dot-grid canvas */}
      <section className="hive-dot-field border-b border-[var(--hive-border)] px-6 py-10 sm:py-12">
        <div className="max-w-2xl mx-auto w-full flex flex-col items-center gap-5">
          <div className="flex flex-col items-center text-center gap-2">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--hive-surface)] border border-[var(--hive-border)] text-xs text-gray-400">
              <HiveMark size={16} title="" />
              <span>Hive Workspace</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-gray-100">
              What are we working on?
            </h1>
          </div>

          {targetingChief && (
            <p className="text-sm text-gray-400 text-center -mt-2">
              Your chief of staff can assign work, bring in specialists, and combine their findings.
            </p>
          )}
          {/* Quick coworker & room selector pills */}
          <div className="flex flex-wrap justify-center gap-1.5 max-w-2xl">
            {quickAgents.slice(0, 5).map(a => {
              const isSelected = activeTarget.type === 'agent' && activeTarget.item.id === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-label={a.name}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedTarget({ type: 'agent', id: a.id })}
                  className={cn(
                    'inline-flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full text-xs border transition-colors',
                    isSelected
                      ? 'bg-[var(--hive-surface-hover)] border-[var(--accent)] text-gray-100 font-medium'
                      : 'bg-[var(--hive-surface)] border-[var(--hive-border)] text-gray-400 hover:text-gray-200 hover:border-[var(--hive-border-strong)]',
                  )}
                >
                  {a.id === CHIEF_ID ? <HiveMark size={20} title="" /> : <AgentAvatar name={a.name} color={a.avatar_color} size={20} />}
                  <span className="truncate max-w-[140px]">{a.name}</span>
                </button>
              );
            })}
            {rooms.slice(0, 3).map(r => {
              const isSelected = activeTarget.type === 'room' && activeTarget.item.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-label={'#' + r.name}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedTarget({ type: 'room', id: r.id })}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border transition-colors',
                    isSelected
                      ? 'bg-[var(--hive-surface-hover)] border-[var(--accent)] text-gray-100 font-medium'
                      : 'bg-[var(--hive-surface)] border-[var(--hive-border)] text-gray-400 hover:text-gray-200 hover:border-[var(--hive-border-strong)]',
                  )}
                >
                  <Hash size={12} className="text-[var(--accent)] flex-shrink-0" />
                  <span className="truncate max-w-[120px]">{r.name}</span>
                </button>
              );
            })}
          </div>

          {/* Floating unified prompt-first composer */}
          <div className="hive-composer rounded-2xl w-full">
            <textarea
              value={heroPrompt}
              onChange={e => setHeroPrompt(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleHeroSubmit();
                }
              }}
              placeholder={targetingChief ? 'Give your chief of staff a goal…' : activeTarget.type === 'room'
                ? `Message #${activeTarget.item.name} (${activeTarget.item.members?.length || 0} coworkers)…`
                : `Ask ${activeTarget.item.name} anything…`}
              rows={2}
              className="hive-bare-input w-full bg-transparent border-0 px-4 pt-3.5 pb-2 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-0 resize-none min-h-[60px] max-h-40"
            />
            <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
              <div className="flex items-center gap-2 min-w-0 text-xs text-gray-500">
                {targetingChief && !chief ? (
                  options.length ? (
                    <select
                      aria-label="Chief of Staff model"
                      className="max-w-full bg-transparent text-gray-300 text-xs truncate"
                      value={chiefModel}
                      onChange={e => setChosenModel(e.target.value)}
                    >
                      {options.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
                    </select>
                  ) : models === null ? 'Finding models…' : (
                    <button type="button" className="text-blue-400" onClick={() => navigate('/models')}>
                      Choose a model with tool calling
                    </button>
                  )
                ) : activeTarget.type === 'room' ? (
                  <>
                    <span className="truncate text-gray-300 font-medium">#{activeTarget.item.name}</span>
                    <span className="hidden sm:inline truncate text-gray-500">
                      {activeTarget.item.members?.length || 0} coworkers
                    </span>
                  </>
                ) : (
                  <>
                    <span className="truncate text-gray-300 font-medium">{activeTarget.item.name}</span>
                    {activeTarget.item.persona_role && (
                      <span className="hidden sm:inline truncate" style={{ color: activeTarget.item.avatar_color }}>
                        {activeTarget.item.persona_role}
                      </span>
                    )}
                    {activeTarget.item.model && (
                      <span className="hidden md:inline font-mono text-[11px] text-gray-500 truncate">
                        · {shortModelName(activeTarget.item.model)}
                      </span>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setRoomModalOpen(true)}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-gray-400 hover:text-gray-100 bg-[var(--hive-bg)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] transition-colors"
                >
                  <Hash size={12} /> New room
                </button>
                <Button
                  size="icon"
                  className="rounded-xl w-8 h-8"
                  onClick={handleHeroSubmit}
                  disabled={opening || !heroPrompt.trim() || (activeTarget.type === 'agent' && !activeTarget.item.model)}
                  title={activeTarget.type === 'room'
                    ? `Send to #${activeTarget.item.name} (Enter)`
                    : `Send to ${activeTarget.item.name} (Enter)`}
                >
                  <Send size={14} />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Coworker Directory + Collapsible Status Footer */}
      <div className="max-w-6xl mx-auto w-full px-6 py-7 flex flex-col gap-6 flex-1">
        {/* Live Chief of Staff parallel activity strip */}
        {chiefJobs.length > 0 && (
          <section
            aria-label="Live team activity"
            className="rounded-2xl border border-amber-500/35 bg-amber-500/[0.06] p-4 flex flex-col gap-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400">
                  <Users size={12} />
                </span>
                <span className="font-semibold text-gray-100">
                  {chiefJobs.length > 1
                    ? `${chiefJobs.length} agents working in parallel`
                    : `${chiefJobs[0].name} is working`}
                </span>
                <span className="text-gray-400">via Chief of Staff</span>
              </div>
              <Button size="sm" variant="secondary" onClick={() => openChief()}>
                Watch live <ChevronRight size={12} />
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {chiefJobs.map(job => (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() => openChief()}
                  className="text-left rounded-xl border border-[var(--hive-border)] bg-[var(--hive-surface)] hover:border-[var(--hive-border-strong)] px-3 py-2 flex items-start gap-2.5 transition-colors"
                >
                  <div className="relative shrink-0 mt-0.5">
                    <AgentAvatar name={job.name} color={job.avatarColor} size={22} />
                    <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-400 animate-pulse ring-2 ring-[var(--hive-surface)]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 justify-between">
                      <span className="text-xs font-medium text-gray-100 truncate">
                        {job.name}
                      </span>
                      <span className="text-[10.5px] text-amber-300 shrink-0">
                        {formatJobPhase(job.phase, job.currentTool)}
                      </span>
                    </div>
                    {job.task && (
                      <p className="text-[11px] text-gray-400 truncate mt-0.5" title={job.task}>
                        {job.task}
                      </p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Rooms strip (group chats) when any exist */}
        {rooms.length > 0 && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-gray-100">Rooms</h2>
                <span className="text-xs font-mono text-gray-500 bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-full px-2 py-0.5">
                  {rooms.length}
                </span>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setRoomModalOpen(true)}>
                <Hash size={13} /> New Room
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {rooms.map(room => (
                <button
                  key={room.id}
                  type="button"
                  onClick={() => navigate(`/room/${room.id}`)}
                  className="text-left rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] p-4 flex flex-col gap-2 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-sm text-gray-100 truncate">
                      <Hash size={14} className="text-[var(--accent)] flex-shrink-0" />
                      <span className="truncate">{room.name}</span>
                    </span>
                    <div className="flex -space-x-1.5 flex-shrink-0">
                      {(room.members || []).slice(0, 4).map(m => (
                        <div key={m.id} className="ring-2 ring-[var(--hive-surface)] rounded-lg">
                          <AgentAvatar name={m.name} color={m.avatar_color} size={18} />
                        </div>
                      ))}
                    </div>
                  </div>
                  {(room.topic || room.last_preview) && (
                    <p className="text-xs text-gray-400 line-clamp-2 leading-relaxed">
                      {room.topic || room.last_preview}
                    </p>
                  )}
                  <div className="flex items-center justify-between text-[11px] text-gray-500 pt-1">
                    <span>{room.members?.length || 0} coworkers</span>
                    <span>{room.message_count || 0} messages</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Section Header + Search / Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-gray-100">Coworkers</h2>
            <span className="text-xs font-mono text-gray-500 bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-full px-2 py-0.5">
              {agents.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial sm:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={searchMode === 'agents' ? 'Filter coworkers…' : 'Search conversation history…'}
                className="w-full bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-lg pl-8 pr-3 py-1.5 text-xs text-gray-100 placeholder-gray-500 focus:outline-none focus:border-[var(--hive-border-strong)]"
              />
            </div>

            <button
              type="button"
              onClick={() => { setSearchMode(m => m === 'agents' ? 'sessions' : 'agents'); setSearch(''); }}
              className={cn(
                'px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors inline-flex items-center gap-1.5',
                searchMode === 'sessions'
                  ? 'border-blue-500/50 bg-blue-500/10 text-blue-400'
                  : 'border-[var(--hive-border)] bg-[var(--hive-surface)] text-gray-400 hover:text-gray-200 hover:border-[var(--hive-border-strong)]',
              )}
              title="Toggle session search"
            >
              <MessageSquare size={12} />
              History
            </button>

            <input ref={importInputRef} type="file" accept=".json" className="hidden" onChange={handleImport} />
            <Button size="sm" variant="secondary" onClick={() => importInputRef.current?.click()} title="Import agent from JSON">
              <Upload size={13} /> Import
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setHireOpen(true)} title="Hire a coworker from role templates">
              <UserPlus size={13} /> Hire
            </Button>
            <Button size="sm" onClick={handleCreate} title="Create custom coworker">
              <Plus size={13} /> New
            </Button>
          </div>
        </div>

        {error && (
          <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-xl text-red-400 text-sm">
            {error}
          </div>
        )}

        {searchMode === 'sessions' ? (
          <div>
            {sessionSearching && <div className="text-gray-500 text-sm py-4 text-center">Searching…</div>}
            {!sessionSearching && search.trim() && (
              <SessionSearchResults results={sessionResults} agents={roster} onSelect={handleSessionSelect} />
            )}
            {!search.trim() && (
              <div className="text-center py-12 text-gray-500">
                <MessageSquare size={36} className="mx-auto mb-3 opacity-30" />
                <p className="text-sm">Type to search across all conversation history</p>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[...Array(3)].map((_, i) => <AgentCardSkeleton key={i} />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16 rounded-2xl border border-dashed border-[var(--hive-border-strong)] bg-[var(--hive-surface)]/40">
            <h3 className="text-base font-semibold text-gray-300">
              {agents.length === 0 ? 'No coworkers yet' : 'No matching coworkers'}
            </h3>
            <p className="text-xs text-gray-500 mt-1 mb-5">
              {agents.length === 0
                ? 'Your chief of staff can bring in temporary specialists or hire a coworker for recurring work.'
                : 'Try a different filter'}
            </p>
            {agents.length === 0 && (
              <div className="flex items-center justify-center gap-2">
                {starterModel && (
                  <Button size="sm" onClick={() => createStarter(starterModel)} disabled={creatingStarter}>
                    <Zap size={14} /> {creatingStarter ? 'Creating…' : 'Create starter coworker'}
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setHireOpen(true)}>
                  <UserPlus size={13} /> Hire from template
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map(agent => (
              <AgentCard
                key={agent.id}
                agent={agent}
                onEdit={handleEdit}
                onDelete={setDeleteTarget}
              />
            ))}
          </div>
        )}

        {/* Slim collapsible operational status footer */}
        <div className="mt-auto pt-2">
          <WorkspaceStatusBar models={models} coworkersCount={agents.length} roomsCount={rooms.length} />
        </div>
      </div>

      <AgentEditor
        open={editorOpen}
        onClose={() => { setEditorOpen(false); setCustomModel(''); }}
        agent={editingAgent}
        initialValues={(customModel || starterModel) ? { model: customModel || starterModel } : undefined}
      />

      <HireCoworkerModal
        open={hireOpen}
        onClose={() => setHireOpen(false)}
        onHired={(agent) => { if (agent?.id) navigate(`/chat/${agent.id}`); }}
        onCustom={(model) => handleCreate(model)}
      />

      <RoomEditorModal
        open={roomModalOpen}
        onClose={() => setRoomModalOpen(false)}
        onSaved={(room) => navigate(`/room/${room.id}`)}
      />

      <DeleteConfirm
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        itemName={deleteTarget?.name || ''}
        itemType="agent"
      />
    </div>
  );
}
