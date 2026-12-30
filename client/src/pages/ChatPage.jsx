import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom';
import {
  History, SlidersHorizontal, Plus, Download, PanelRight,
  Brain, FolderOpen, Save, Trash2, RefreshCw, Play, RotateCcw,
  FileCode2, Wrench, Sparkles, X, MessageSquare, UserRound,
} from 'lucide-react';
import { api } from '../lib/api';
import { CHIEF_ID } from '../lib/chiefOfStaff';
import { useActivityStore } from '../stores/activityStore';
import { useMemoryDraft } from '../hooks/useMemoryDraft';
import { ChatWindow } from '../components/chat/ChatWindow';
import { SessionList } from '../components/sessions/SessionList';
import { AgentEditor } from '../components/agents/AgentEditor';
import { CoworkerProfileView } from '../components/agents/CoworkerProfileView';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { AgentAvatar } from '../components/agents/AgentAvatar';
import { cn, download, exportMarkdown, formatDate } from '../lib/utils';
import { modelBadge } from '../lib/modelLabels';
import { toast } from '../stores/toastStore';

function InspectorMemoryTab({ agentId }) {
  const memory = useMemoryDraft(agentId);
  const { load } = memory;
  useEffect(() => { load(); }, [load]);

  return (
    <div className="flex flex-col h-full gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-gray-500">
          Persistent notes in <code className="font-mono text-gray-400">MEMORY.md</code>
        </p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={memory.reload}
            disabled={memory.loading || memory.saving}
            title="Reload memory"
            className="p-1 text-gray-500 hover:text-gray-200 rounded hover:bg-[var(--hive-surface-hover)] transition-colors"
          >
            <RefreshCw size={12} />
          </button>
          {memory.saved && (
            <button
              type="button"
              onClick={memory.clear}
              disabled={memory.saving}
              title="Clear memory"
              className="p-1 text-gray-500 hover:text-red-400 rounded hover:bg-[var(--hive-surface-hover)] transition-colors disabled:opacity-40"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      <textarea
        value={memory.text}
        onChange={e => memory.edit(e.target.value)}
        placeholder="No memories recorded yet. Add facts, preferences, or project conventions for this coworker…"
        className="flex-1 min-h-[240px] w-full bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-xl p-3 text-xs font-mono text-gray-200 placeholder-gray-500 focus:outline-none focus:border-[var(--hive-border-strong)] resize-none leading-relaxed"
      />

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-gray-500 font-mono">
          {memory.text.length.toLocaleString()} chars
        </span>
        <Button size="sm" onClick={memory.save} disabled={!memory.dirty || memory.saving}>
          <Save size={12} /> {memory.saving ? 'Saving…' : 'Save memory'}
        </Button>
      </div>
    </div>
  );
}

function InspectorWorkspaceTab({ agent }) {
  const tools = Array.isArray(agent.tools) ? agent.tools : [];
  const hasSandbox = tools.includes('sandbox');
  const hasWorkspaceFiles = hasSandbox || tools.includes('sandbox_files');
  const [sandboxStatus, setSandboxStatus] = useState(null);
  const [files, setFiles] = useState([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [acting, setActing] = useState(false);
  const [previewFile, setPreviewFile] = useState(null); // { path, content }

  const refreshFiles = useCallback(async () => {
    if (!hasWorkspaceFiles) return;
    setLoadingFiles(true);
    try {
      const f = await api.getSandboxFiles(agent.id).catch(() => ({ files: [] }));
      setFiles(Array.isArray(f?.files) ? f.files : []);
    } finally {
      setLoadingFiles(false);
    }
  }, [agent.id, hasWorkspaceFiles]);

  const refreshStatus = useCallback(async () => {
    if (!hasSandbox) return;
    setLoadingStatus(true);
    try {
      const st = await api.getSandboxStatus(agent.id).catch(() => null);
      setSandboxStatus(st);
    } finally {
      setLoadingStatus(false);
    }
  }, [agent.id, hasSandbox]);

  const refreshWorkspace = useCallback(async () => {
    await Promise.all([refreshFiles(), refreshStatus()]);
  }, [refreshFiles, refreshStatus]);

  // Load files immediately without blocking on the Docker daemon probe.
  useEffect(() => {
    refreshFiles();
    refreshStatus();
  }, [refreshFiles, refreshStatus]);

  // Auto-refresh workspace files when the agent finishes a turn/tool call.
  useEffect(() => {
    if (!hasWorkspaceFiles) return undefined;
    const onSaved = (e) => {
      if (!e?.detail?.agentId || e.detail.agentId === agent.id) {
        refreshFiles();
      }
    };
    window.addEventListener('hive:session-saved', onSaved);
    return () => window.removeEventListener('hive:session-saved', onSaved);
  }, [agent.id, hasWorkspaceFiles, refreshFiles]);

  const containerRunning = Boolean(sandboxStatus?.running || sandboxStatus?.status === 'running');
  const dockerOffline = sandboxStatus?.docker === false || sandboxStatus?.status === 'docker-unavailable';

  const handleStart = async () => {
    setActing(true);
    try {
      await api.startSandbox(agent.id);
      toast.success('Sandbox started');
      await refreshWorkspace();
    } catch (e) {
      toast.error(e.message || 'Failed to start sandbox');
    } finally {
      setActing(false);
    }
  };

  const handleReset = async () => {
    setActing(true);
    try {
      await api.resetSandbox(agent.id);
      setPreviewFile(null);
      toast.success('Workspace reset');
      await refreshWorkspace();
    } catch (e) {
      toast.error(e.message || 'Failed to reset workspace');
    } finally {
      setActing(false);
    }
  };

  const openFile = async (filePath) => {
    try {
      const res = await api.getSandboxFile(agent.id, filePath);
      setPreviewFile({ path: filePath, content: res?.content ?? '' });
    } catch (e) {
      toast.error(e.message || 'Could not read file');
    }
  };

  return (
    <div className="flex flex-col gap-4 text-xs">
      {/* Identity summary */}
      {(agent.personality || agent.description) && (
        <div className="rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-3">
          <p className="text-[11px] font-medium text-gray-400 mb-1">Working Style</p>
          <p className="text-gray-300 leading-relaxed">{agent.personality || agent.description}</p>
        </div>
      )}

      {/* Skills */}
      <div>
        <p className="text-[11px] font-medium text-gray-400 mb-2 flex items-center gap-1.5">
          <Sparkles size={11} /> Skills
        </p>
        {Array.isArray(agent.skills) && agent.skills.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {agent.skills.map(skill => (
              <span
                key={skill}
                className="px-2 py-0.5 rounded-full bg-teal-500/10 border border-teal-500/25 text-teal-300 text-[11px]"
              >
                {skill}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-gray-500">No skills attached</p>
        )}
      </div>

      {/* Tool groups */}
      <div>
        <p className="text-[11px] font-medium text-gray-400 mb-2 flex items-center gap-1.5">
          <Wrench size={11} /> Tool Groups
        </p>
        {Array.isArray(agent.tools) && agent.tools.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {agent.tools.map(t => (
              <span
                key={t}
                className="px-2 py-0.5 rounded-md bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] text-gray-300 font-mono text-[11px]"
              >
                {t}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-gray-500">Chat only (no tools enabled)</p>
        )}
      </div>

      {/* Workspace & Sandbox files */}
      {hasWorkspaceFiles && (
        <div className="pt-2 border-t border-[var(--hive-border)] flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-gray-400 flex items-center gap-1.5">
              <FolderOpen size={11} /> Workspace Files
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={refreshWorkspace}
                disabled={loadingFiles}
                title="Refresh workspace"
                className="p-1 text-gray-500 hover:text-gray-200 rounded hover:bg-[var(--hive-surface-hover)] disabled:opacity-40"
              >
                <RefreshCw size={11} className={loadingFiles ? 'animate-spin' : ''} />
              </button>
              {hasSandbox && !dockerOffline && !containerRunning && sandboxStatus && (
                <button
                  type="button"
                  onClick={handleStart}
                  disabled={acting}
                  title="Start Docker container"
                  className="p-1 text-emerald-400 hover:text-emerald-300 rounded hover:bg-[var(--hive-surface-hover)] disabled:opacity-40"
                >
                  <Play size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={handleReset}
                disabled={acting}
                title="Reset workspace"
                className="p-1 text-gray-500 hover:text-red-400 rounded hover:bg-[var(--hive-surface-hover)] disabled:opacity-40"
              >
                <RotateCcw size={11} />
              </button>
            </div>
          </div>

          {hasSandbox && (
            <div className="flex items-center gap-2 text-[11px] text-gray-500">
              <span
                className={cn(
                  'w-1.5 h-1.5 rounded-full flex-shrink-0',
                  containerRunning ? 'bg-emerald-400' : dockerOffline ? 'bg-amber-500/80' : 'bg-gray-600',
                )}
              />
              <span className="truncate">
                {loadingStatus && !sandboxStatus
                  ? 'Checking container…'
                  : containerRunning
                    ? 'Docker container running'
                    : dockerOffline
                      ? 'Local files ready · Docker offline (shell disabled)'
                      : 'Container stopped (local files ready)'}
              </span>
            </div>
          )}

          {previewFile ? (
            <div className="rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] overflow-hidden">
              <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-[var(--hive-border)]">
                <span className="font-mono text-[11px] text-gray-300 truncate">{previewFile.path}</span>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="p-0.5 text-gray-500 hover:text-gray-200"
                >
                  <X size={12} />
                </button>
              </div>
              <pre className="p-2.5 text-[11px] font-mono text-gray-300 overflow-auto max-h-60 whitespace-pre-wrap break-words">
                {previewFile.content || '(empty file)'}
              </pre>
            </div>
          ) : files.length === 0 ? (
            <p className="text-gray-600">No workspace files yet</p>
          ) : (
            <div className="flex flex-col gap-0.5 max-h-56 overflow-y-auto">
              {files.slice(0, 60).map((f) => {
                const filePath = typeof f === 'string' ? f : f.path;
                const isDir = typeof f === 'object' && f.type === 'dir';
                return (
                  <button
                    key={filePath}
                    type="button"
                    disabled={isDir}
                    onClick={() => !isDir && openFile(filePath)}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-md text-left text-gray-300 hover:bg-[var(--hive-surface-hover)] disabled:opacity-60 font-mono text-[11px] truncate"
                  >
                    <FileCode2 size={11} className="text-gray-500 flex-shrink-0" />
                    <span className="truncate">{filePath}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPage() {
  const { agentId } = useParams();
  // A newly opened thread must never inherit another coworker's messages
  // while its profile and saved conversation are loading independently.
  return <AgentChat key={agentId} agentId={agentId} />;
}

function AgentChat({ agentId }) {
  const location = useLocation();
  const navigate = useNavigate();

  const [agent, setAgent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeView, setActiveView] = useState(() => (location.state?.view === 'profile' ? 'profile' : 'chat'));
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('threads'); // 'threads' | 'memory' | 'workspace'
  const [editOpen, setEditOpen] = useState(false);

  // Chat session state — lifted here so SessionList & CoworkerSidebar can load into ChatWindow
  const [chatKey, setChatKey] = useState(0);
  const [initialMessages, setInitialMessages] = useState([]);
  const [initialSessionId, setInitialSessionId] = useState(null);
  const [explicitSession, setExplicitSession] = useState(() => Boolean(location.state?.sessionId));
  const [initialPrompt, setInitialPrompt] = useState(null);
  // Clearing the prompt from browser history must not trigger an older thread load.
  const [openedFromHome] = useState(() => Boolean(location.state?.initialPrompt));
  const sessionRequest = useRef(0);
  const [sessionListKey, setSessionListKey] = useState(0);
  const chatMessagesRef = useRef([]);

  const loadAgent = useCallback((silent = false) => {
    if (!silent) setLoading(true);
    api.getAgent(agentId)
      .then(a => { setAgent(a); setLoading(false); })
      .catch(() => { setAgent(null); setLoading(false); });
  }, [agentId]);

  useEffect(() => { loadAgent(false); }, [loadAgent]);

  // Reset conversation state when switching coworkers unless navigating with a specific sessionId.
  useEffect(() => {
    setActiveView(location.state?.view === 'profile' ? 'profile' : 'chat');
    if (!location.state?.sessionId) {
      setInitialMessages([]);
      setInitialSessionId(null);
      setExplicitSession(false);
      setChatKey(k => k + 1);
    }
  }, [agentId, location.state?.newChat, location.state?.sessionId, location.state?.view, location.state?.resume]);

  // Capture an initialPrompt sent from Home's prompt-first composer, then clear route state
  // so browser refresh doesn't re-send it.
  useEffect(() => {
    const prompt = location.state?.initialPrompt;
    if (!prompt || typeof prompt !== 'string') return;
    setInitialMessages([]);
    setInitialSessionId(null);
    setInitialPrompt(prompt);
    setChatKey(k => k + 1);
    navigate(location.pathname, { replace: true, state: {} });
  }, [location.pathname, location.state?.initialPrompt, navigate]);

  // Auto-load a session when navigated here from sidebar or search results.
  // When returning to Chief of Staff via browser Back/refresh (no explicit session,
  // prompt, or newChat) and Chief is idle, load its latest thread so finished
  // background work is immediately visible.
  useEffect(() => {
    const request = ++sessionRequest.current;
    const sessId = location.state?.sessionId;
    if (sessId) {
      api.getSession(agentId, sessId)
        .then(session => {
          if (request !== sessionRequest.current) return;
          setInitialMessages(session.messages.map(m => ({ ...m, timestamp: m.timestamp || Date.now() })));
          setInitialSessionId(sessId);
          setExplicitSession(true);
          setInitialPrompt(null);
          setChatKey(k => k + 1);
        })
        .catch(() => {});
      return;
    }
    if (
      agentId === CHIEF_ID
      && !openedFromHome
      && !location.state?.newChat
      && !location.state?.initialPrompt
      && !useActivityStore.getState().chats[CHIEF_ID]
    ) {
      api.getSessions(CHIEF_ID)
        .then(list => {
          const latest = Array.isArray(list) ? list[0] : null;
          if (request !== sessionRequest.current || !latest?.id) return null;
          return api.getSession(CHIEF_ID, latest.id).then(session => ({ id: latest.id, session }));
        })
        .then(res => {
          if (request !== sessionRequest.current || !res?.session) return;
          // If an active run started/connected while loading, let ChatWindow re-attach instead.
          if (useActivityStore.getState().chats[CHIEF_ID]) return;
          setInitialMessages(res.session.messages.map(m => ({ ...m, timestamp: m.timestamp || Date.now() })));
          setInitialSessionId(res.id);
          setExplicitSession(false);
          setInitialPrompt(null);
          setChatKey(k => k + 1);
        })
        .catch(() => {});
    }
    return undefined;
  }, [agentId, openedFromHome, location.state?.sessionId, location.state?.newChat, location.state?.initialPrompt, location.state?.resume]);

  const startNewChat = useCallback(() => {
    sessionRequest.current++;
    setInitialMessages([]);
    setInitialSessionId(null);
    setExplicitSession(false);
    setInitialPrompt(null);
    setChatKey(k => k + 1);
  }, []);

  const loadSession = useCallback(async (sessId) => {
    const request = ++sessionRequest.current;
    try {
      const session = await api.getSession(agentId, sessId);
      if (request !== sessionRequest.current) return;
      setInitialMessages(session.messages.map(m => ({ ...m, timestamp: m.timestamp || Date.now() })));
      setInitialSessionId(sessId);
      setExplicitSession(true);
      setInitialPrompt(null);
      setChatKey(k => k + 1);
    } catch {
      if (request === sessionRequest.current) toast.error('Could not load this conversation.');
    }
  }, [agentId]);

  const handleSessionSaved = useCallback(() => {
    setSessionListKey(k => k + 1);
    loadAgent(true);
  }, [loadAgent]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); startNewChat(); }
      if (mod && (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 'i')) {
        e.preventDefault();
        setInspectorOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [startNewChat]);

  const handleExport = useCallback((format) => {
    const msgs = chatMessagesRef.current;
    if (!msgs.length) return;
    const sessionData = {
      id: initialSessionId || 'live',
      agent_id: agentId,
      messages: msgs,
      created_at: msgs[0]?.timestamp || Date.now(),
    };
    const ts = formatDate(Date.now()).replace(/[^a-z0-9]/gi, '-');
    if (format === 'json') {
      download(JSON.stringify(sessionData, null, 2), `${agent?.name || agentId}-${ts}.json`, 'application/json');
    } else {
      download(exportMarkdown(sessionData), `${agent?.name || agentId}-${ts}.md`, 'text/markdown');
    }
  }, [agentId, agent, initialSessionId]);

  if (loading) return <div className="flex items-center justify-center h-64 text-sm text-gray-500">Loading coworker…</div>;
  if (!agent) return (
    <div className="flex flex-col items-center justify-center h-64 gap-3 text-gray-500">
      <p className="text-sm">Coworker not found</p>
      <div className="flex gap-4 text-sm">
        <Link to="/" className="text-blue-400 hover:text-blue-300">Return to Home</Link>
        <Link to="/models" className="text-blue-400 hover:text-blue-300">Browse models</Link>
      </div>
    </div>
  );

  const model = agent.model ? modelBadge(agent.model) : null;

  return (
    <div className="flex flex-col h-full bg-[var(--hive-bg)]">
      {/* Minimal OpenBot-style sticky chat header */}
      <header className="h-12 flex items-center gap-3 px-4 border-b border-[var(--hive-border)] bg-[var(--hive-bg)]/90 backdrop-blur sticky top-0 z-10 flex-shrink-0">
        <AgentAvatar name={agent.name} color={agent.avatar_color} size={28} />
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="font-semibold text-sm text-gray-100 truncate">{agent.name}</span>
          {agent.persona_role && (
            <span
              className="text-xs font-medium truncate hidden sm:inline"
              style={{ color: agent.avatar_color }}
            >
              {agent.persona_role}
            </span>
          )}
          {model && (
            <Badge color={model.color} className="text-[11px] max-w-[180px] truncate hidden md:inline-flex" title={model.title}>
              {model.text}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          {/* OpenBot-style Chat | Profile view toggle */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--hive-surface)] border border-[var(--hive-border)] mr-1">
            {[
              { id: 'chat', label: 'Chat', icon: MessageSquare },
              { id: 'profile', label: 'Profile', icon: UserRound },
            ].map(({ id, label, icon }) => {
              const ViewIcon = icon;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveView(id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                    activeView === id
                      ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                      : 'text-gray-400 hover:text-gray-200',
                  )}
                >
                  <ViewIcon size={12} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {activeView === 'chat' && (
            <>
              <Button size="sm" variant="ghost" onClick={startNewChat} title="New chat (⌘N)">
                <Plus size={14} /> <span className="hidden md:inline">New chat</span>
              </Button>

              {/* Export dropdown */}
              <div className="relative group">
                <Button size="icon" variant="ghost" title="Export conversation" aria-haspopup="menu">
                  <Download size={15} />
                </Button>
                <div
                  className="absolute right-0 top-full mt-1 hidden group-hover:flex group-focus-within:flex flex-col bg-[var(--hive-elevated)] border border-[var(--hive-border-strong)] rounded-lg shadow-xl overflow-hidden z-20 min-w-[112px]"
                  role="menu"
                >
                  <button role="menuitem" onClick={() => handleExport('md')} className="px-3.5 py-2 text-xs text-gray-200 hover:bg-[var(--hive-surface-hover)] focus:bg-[var(--hive-surface-hover)] text-left">
                    Markdown
                  </button>
                  <button role="menuitem" onClick={() => handleExport('json')} className="px-3.5 py-2 text-xs text-gray-200 hover:bg-[var(--hive-surface-hover)] focus:bg-[var(--hive-surface-hover)] text-left">
                    JSON
                  </button>
                </div>
              </div>

              <Button
                size="icon"
                variant="ghost"
                onClick={() => setInspectorOpen(v => !v)}
                title="Coworker inspector (⌘I / ⌘H)"
                aria-label="Toggle coworker inspector"
                aria-pressed={inspectorOpen}
                className={inspectorOpen ? 'bg-[var(--hive-surface-hover)] text-gray-100' : ''}
              >
                <PanelRight size={15} />
              </Button>
            </>
          )}

          <Button size="icon" variant="ghost" onClick={() => setEditOpen(true)} title="Configure coworker">
            <SlidersHorizontal size={15} />
          </Button>
        </div>
      </header>

      {activeView === 'profile' && (
        <CoworkerProfileView
          agent={agent}
          onAgentUpdated={() => loadAgent(true)}
          onDeleted={() => navigate('/')}
          onOpenEditor={() => setEditOpen(true)}
          onSelectSession={(sessId) => {
            setActiveView('chat');
            loadSession(sessId);
          }}
        />
      )}

      {/* Keep ChatWindow mounted while viewing Profile so switching Chat ↔ Profile never wipes active threads */}
      <div className={cn('relative flex flex-1 overflow-hidden', activeView === 'profile' && 'hidden')}>
        {/* Main chat column */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col">
          <ChatWindow
            key={chatKey}
            agent={agent}
            initialMessages={initialMessages}
            initialSessionId={initialSessionId}
            lockToSession={explicitSession}
            initialPrompt={initialPrompt}
            onInitialPromptConsumed={() => setInitialPrompt(null)}
            onSessionSaved={handleSessionSaved}
            onMessagesChange={msgs => { chatMessagesRef.current = msgs; }}
          />
        </div>

        {/* Slide-out Right Inspector (overlay drawer below xl so narrow panes never squeeze the composer) */}
        {inspectorOpen && (
          <>
            <div
              className="fixed inset-0 bg-black/40 z-20 xl:hidden"
              onClick={() => setInspectorOpen(false)}
              aria-hidden="true"
            />
            <aside
              aria-label="Coworker inspector"
              className="fixed xl:static inset-y-0 right-0 z-30 w-80 max-w-[85vw] flex-shrink-0 bg-[var(--hive-sidebar)] border-l border-[var(--hive-border)] shadow-2xl xl:shadow-none flex flex-col overflow-hidden"
            >
              <div className="flex items-center gap-1 px-2.5 py-2 border-b border-[var(--hive-border)] flex-shrink-0">
                {[
                  { id: 'threads', label: 'Threads', icon: History },
                  { id: 'memory', label: 'Memory', icon: Brain },
                  { id: 'workspace', label: 'Workspace', icon: FolderOpen },
                ].map(({ id, label, icon }) => {
                  const TabIcon = icon;
                  return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setInspectorTab(id)}
                    className={cn(
                      'flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors',
                      inspectorTab === id
                        ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                        : 'text-gray-500 hover:text-gray-200 hover:bg-[var(--hive-surface)]',
                    )}
                  >
                    <TabIcon size={12} />
                    <span>{label}</span>
                  </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setInspectorOpen(false)}
                  aria-label="Close inspector"
                  className="xl:hidden p-1 text-gray-500 hover:text-gray-200 rounded"
                >
                  <X size={13} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3">
                {inspectorTab === 'threads' && (
                  <SessionList
                    key={sessionListKey}
                    agentId={agentId}
                    onContinue={(sessId) => {
                      loadSession(sessId);
                      if (window.innerWidth < 1280) setInspectorOpen(false);
                    }}
                  />
                )}
                {inspectorTab === 'memory' && <InspectorMemoryTab agentId={agentId} />}
                {inspectorTab === 'workspace' && <InspectorWorkspaceTab agent={agent} />}
              </div>
            </aside>
          </>
        )}
      </div>

      <AgentEditor
        open={editOpen}
        onClose={() => { setEditOpen(false); loadAgent(true); }}
        agent={agent}
      />
    </div>
  );
}
