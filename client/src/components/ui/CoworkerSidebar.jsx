import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Plus, Search, ChevronRight, ChevronDown, MessageSquare,
  PanelLeftClose, UserPlus, Hash,
} from 'lucide-react';
import { useAgentStore } from '../../stores/agentStore';
import { useRoomStore } from '../../stores/roomStore';
import { useActivityStore } from '../../stores/activityStore';
import { api } from '../../lib/api';
import { AgentAvatar } from '../agents/AgentAvatar';
import { AgentEditor } from '../agents/AgentEditor';
import { HireCoworkerModal } from '../agents/HireCoworkerModal';
import { RoomEditorModal } from '../rooms/RoomEditorModal';
import { CHIEF_ID, CHIEF_PLACEHOLDER, formatJobPhase } from '../../lib/chiefOfStaff';
import { useChiefChat } from '../../hooks/useChiefChat';
import { HiveMark } from './HiveMark';
import { cn } from '../../lib/utils';

export function CoworkerSidebar({ onCollapse }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { agents, loading, fetchAgents } = useAgentStore();
  const { chief, opening, openChief } = useChiefChat();
  const coworkers = agents.filter(a => a.id !== CHIEF_ID);
  const { rooms, fetchRooms } = useRoomStore();
  const statuses = useActivityStore(s => s.statuses);
  const activeRooms = useActivityStore(s => s.rooms);
  const jobs = useActivityStore(s => s.jobs);
  const activeJobs = Object.values(jobs || {});
  const chiefJobs = activeJobs.filter(j => j.parentId === CHIEF_ID);
  const jobByAgentId = new Map();
  for (const job of activeJobs) {
    if (job.agentId && !jobByAgentId.has(job.agentId)) jobByAgentId.set(job.agentId, job);
  }

  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState({});
  const [sessionsByAgent, setSessionsByAgent] = useState({});
  const [loadingSessions, setLoadingSessions] = useState({});
  const [editorOpen, setEditorOpen] = useState(false);
  const [customInit, setCustomInit] = useState(null);
  const [hireOpen, setHireOpen] = useState(false);
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const fetchedAgentsRef = useRef(false);

  const activeAgentMatch = location.pathname.match(/^\/chat\/([^/]+)/);
  const activeAgentId = activeAgentMatch ? activeAgentMatch[1] : null;
  const activeRoomMatch = location.pathname.match(/^\/room\/([^/]+)/);
  const activeRoomId = activeRoomMatch ? activeRoomMatch[1] : null;
  const activeSessionId = location.state?.sessionId || null;

  useEffect(() => {
    if (fetchedAgentsRef.current) return;
    if (agents.length === 0 && !loading) {
      fetchedAgentsRef.current = true;
      fetchAgents();
    }
  }, [agents.length, loading, fetchAgents]);

  useEffect(() => {
    fetchRooms();
  }, [fetchRooms]);

  useEffect(() => {
    const onRoomsChanged = () => { fetchRooms(); };
    const onAgentsChanged = () => { fetchAgents(); };
    window.addEventListener('hive:rooms-changed', onRoomsChanged);
    window.addEventListener('hive:agents-changed', onAgentsChanged);
    return () => {
      window.removeEventListener('hive:rooms-changed', onRoomsChanged);
      window.removeEventListener('hive:agents-changed', onAgentsChanged);
    };
  }, [fetchRooms, fetchAgents]);

  const loadSessions = useCallback(async (agentId) => {
    setLoadingSessions(prev => ({ ...prev, [agentId]: true }));
    try {
      const list = await api.getSessions(agentId);
      setSessionsByAgent(prev => ({ ...prev, [agentId]: Array.isArray(list) ? list : [] }));
    } catch {
      setSessionsByAgent(prev => ({ ...prev, [agentId]: [] }));
    } finally {
      setLoadingSessions(prev => ({ ...prev, [agentId]: false }));
    }
  }, []);

  // Auto-expand active coworker's recent chats when navigating into an existing coworker.
  useEffect(() => {
    if (!activeAgentId) return;
    if (!agents.some(a => a.id === activeAgentId)) return;
    setExpanded(prev => (prev[activeAgentId] ? prev : { ...prev, [activeAgentId]: true }));
    if (!sessionsByAgent[activeAgentId]) {
      loadSessions(activeAgentId);
    }
  }, [activeAgentId, agents, sessionsByAgent, loadSessions]);

  // A save reaches every tab. Only refetch visible lists, and invalidate a
  // collapsed list so it loads fresh the next time it is opened.
  useEffect(() => {
    const onSaved = (e) => {
      const id = e?.detail?.agentId;
      if (!id) return;
      if (expanded[id]) loadSessions(id);
      else setSessionsByAgent(prev => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    };
    window.addEventListener('hive:session-saved', onSaved);
    return () => window.removeEventListener('hive:session-saved', onSaved);
  }, [expanded, loadSessions]);

  const toggleExpand = (agentId, e) => {
    e.stopPropagation();
    const next = !expanded[agentId];
    setExpanded(prev => ({ ...prev, [agentId]: next }));
    if (next && !sessionsByAgent[agentId]) {
      loadSessions(agentId);
    }
  };

  const renderThreads = agent => {
    const threads = sessionsByAgent[agent.id] || [];
    const threadsLoading = !!loadingSessions[agent.id];
    const isActive = activeAgentId === agent.id;
    return (
      <div className="ml-4 pl-2.5 mt-0.5 mb-1.5 border-l border-[var(--hive-border)] space-y-0.5">
        {threadsLoading ? (
          <p className="text-[11px] text-gray-500 px-2 py-1">Loading threads…</p>
        ) : threads.length === 0 ? (
          <p className="text-[11px] text-gray-500 px-2 py-1">No chats yet</p>
        ) : (
          threads.slice(0, 6).map(sess => {
            const title = sess.title || sess.preview || sess.id.slice(0, 8);
            const isCurrentThread = isActive && activeSessionId === sess.id;
            return (
              <button
                key={sess.id}
                type="button"
                onClick={() => navigate(`/chat/${agent.id}`, { state: { sessionId: sess.id } })}
                title={title}
                className={cn(
                  'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-left text-xs transition-colors',
                  isCurrentThread
                    ? 'bg-[var(--hive-surface-hover)] text-gray-100 font-medium'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-[var(--hive-surface)]',
                )}
              >
                <MessageSquare size={11} className="text-gray-600 flex-shrink-0" />
                <span className="truncate">{title}</span>
              </button>
            );
          })
        )}
      </div>
    );
  };

  const q = query.trim().toLowerCase();
  const filteredRooms = rooms.filter(r =>
    !q ||
    r.name.toLowerCase().includes(q) ||
    r.topic?.toLowerCase().includes(q) ||
    (r.members || []).some(m => m.name.toLowerCase().includes(q)),
  );
  const filteredAgents = coworkers.filter(a =>
    !q ||
    a.name.toLowerCase().includes(q) ||
    a.persona_role?.toLowerCase().includes(q) ||
    a.model?.toLowerCase().includes(q),
  );

  return (
    <aside
      aria-label="Coworkers sidebar"
      className="w-64 flex-shrink-0 bg-[var(--hive-sidebar)] border-r border-[var(--hive-border)] flex flex-col select-none"
    >
      {/* Header */}
      <div className="h-12 px-3 flex items-center justify-between border-b border-[var(--hive-border)] flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">Workspace</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setRoomModalOpen(true)}
            className="p-1.5 text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] rounded-md transition-colors"
            title="New group room"
            aria-label="New group room"
          >
            <Hash size={14} />
          </button>
          <button
            type="button"
            onClick={() => setEditorOpen(true)}
            className="p-1.5 text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] rounded-md transition-colors"
            title="New coworker"
            aria-label="New coworker"
          >
            <Plus size={14} />
          </button>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              className="p-1.5 text-gray-500 hover:text-gray-200 hover:bg-[var(--hive-surface-hover)] rounded-md transition-colors"
              title="Collapse sidebar (⌘B)"
              aria-label="Collapse coworkers sidebar"
            >
              <PanelLeftClose size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Filter input */}
      <div className="px-2.5 pt-2.5 pb-1.5 flex-shrink-0">
        <div className="relative">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter rooms & coworkers…"
            className="w-full bg-[var(--hive-surface)] border border-[var(--hive-border)] rounded-lg pl-7 pr-2.5 py-1.5 text-xs text-gray-200 placeholder-gray-500 focus:outline-none focus:border-[var(--hive-border-strong)]"
          />
        </div>
      </div>

      {/* Scrollable Rooms + Coworkers list */}
      <div className="flex-1 overflow-y-auto px-2 py-1 space-y-4">
        <div>
          <div className={cn(
            'flex items-center gap-1.5 px-1.5 py-2 rounded-lg',
            activeAgentId === CHIEF_ID ? 'bg-[var(--hive-surface-hover)]' : 'hover:bg-[var(--hive-surface)]',
          )}>
            <button
              type="button"
              aria-label="Toggle Chief of Staff threads"
              aria-expanded={!!expanded[CHIEF_ID]}
              onClick={e => toggleExpand(CHIEF_ID, e)}
              className="p-0.5 text-gray-500 hover:text-gray-200"
            >
              {expanded[CHIEF_ID] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            <button
              type="button"
              className="flex items-center gap-2 flex-1 min-w-0 text-left"
              disabled={opening}
              onClick={() => { if (activeAgentId !== CHIEF_ID || activeSessionId) openChief(); }}
            >
              <HiveMark size={26} title="" />
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold text-gray-100 truncate">{chief?.name || CHIEF_PLACEHOLDER.name}</span>
                <span className={cn(
                  'block text-[11px] truncate',
                  chiefJobs.length > 0 ? 'text-amber-300' : 'text-gray-500',
                )}>
                  {opening
                    ? 'Opening…'
                    : chiefJobs.length > 1
                      ? `${chiefJobs.length} agents working…`
                      : chiefJobs.length === 1
                        ? `${chiefJobs[0].name} working…`
                        : statuses[CHIEF_ID] === 'streaming'
                          ? 'Working…'
                          : 'Coordinate your team'}
                </span>
              </span>
            </button>
            {chief && (
              <button
                type="button"
                aria-label="New chat with Chief of Staff"
                onClick={() => navigate('/chat/' + CHIEF_ID, { state: { newChat: Date.now() } })}
                className="p-1 text-gray-500 hover:text-gray-200"
              >
                <Plus size={13} />
              </button>
            )}
          </div>
          {chiefJobs.length > 0 && (
            <div
              aria-label="Active Chief of Staff workers"
              className="ml-3 pl-2.5 mt-1 mb-1 border-l border-amber-500/35 space-y-1"
            >
              {chiefJobs.map(job => (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() => openChief()}
                  title={job.task ? `${job.name}: ${job.task}` : job.name}
                  className="w-full text-left px-2 py-1 rounded-md bg-[var(--hive-surface)]/80 hover:bg-[var(--hive-surface-hover)] transition-colors"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
                    <span className="text-[11px] font-medium text-gray-200 truncate">{job.name}</span>
                    <span className="text-[10px] text-amber-300/90 ml-auto shrink-0">
                      {formatJobPhase(job.phase, job.currentTool)}
                    </span>
                  </div>
                  {job.task && (
                    <p className="text-[10.5px] text-gray-500 truncate mt-0.5 pl-3">
                      {job.task}
                    </p>
                  )}
                </button>
              ))}
            </div>
          )}
          {expanded[CHIEF_ID] && renderThreads(chief || CHIEF_PLACEHOLDER)}
        </div>

        {/* Rooms (Group Chats) */}
        <div>
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Rooms
            </span>
            <button
              type="button"
              onClick={() => setRoomModalOpen(true)}
              className="p-0.5 text-gray-500 hover:text-gray-200 rounded transition-colors"
              title="Create a group chat room"
              aria-label="Create room"
            >
              <Plus size={12} />
            </button>
          </div>

          {filteredRooms.length === 0 ? (
            <button
              type="button"
              onClick={() => setRoomModalOpen(true)}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-gray-500 hover:text-gray-200 hover:bg-[var(--hive-surface)] transition-colors"
            >
              <Hash size={13} className="text-gray-600 flex-shrink-0" />
              <span>{rooms.length === 0 ? 'New group chat…' : 'No matching rooms'}</span>
            </button>
          ) : (
            <div className="space-y-0.5">
              {filteredRooms.map(room => {
                const isActive = activeRoomId === room.id;
                const anyWorking = activeRooms?.[room.id] === 'streaming';
                return (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => navigate(`/room/${room.id}`)}
                    className={cn(
                      'relative w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors',
                      isActive
                        ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                        : 'text-gray-300 hover:bg-[var(--hive-surface)] hover:text-gray-100',
                    )}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-[var(--accent)]"
                      />
                    )}
                    <Hash size={14} className={cn('flex-shrink-0', isActive ? 'text-[var(--accent)]' : 'text-gray-500')} />
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] font-medium truncate leading-tight">{room.name}</p>
                      {room.topic && (
                        <p className="text-[11px] text-gray-500 truncate leading-tight mt-0.5">{room.topic}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {anyWorking && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />}
                      <span className="text-[10px] font-mono text-gray-500">
                        {room.members?.length || 0}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Coworkers (1-on-1 DMs + Threads) */}
        <div>
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Coworkers
            </span>
            <span className="text-[10px] font-mono text-gray-600">{coworkers.length}</span>
          </div>

          {loading && agents.length === 0 ? (
            <div className="px-2 py-4 text-xs text-gray-500 text-center">Loading coworkers…</div>
          ) : filteredAgents.length === 0 ? (
            <div className="px-3 py-4 text-center">
              <p className="text-xs text-gray-500">
                {coworkers.length === 0 ? 'No coworkers yet' : 'No matching coworkers'}
              </p>
              {coworkers.length === 0 && (
                <button
                  type="button"
                  onClick={() => setEditorOpen(true)}
                  className="mt-2 inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                >
                  <Plus size={12} /> Hire first coworker
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredAgents.map(agent => {
                const isActive = activeAgentId === agent.id;
                const isStreaming = statuses[agent.id] === 'streaming';
                const activeJob = jobByAgentId.get(agent.id) || null;
                const isExpanded = !!expanded[agent.id];

                return (
                  <div key={agent.id}>
                    <div
                      className={cn(
                        'group relative flex items-center gap-1.5 px-1.5 py-1.5 rounded-lg transition-colors',
                        isActive
                          ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                          : 'text-gray-300 hover:bg-[var(--hive-surface)] hover:text-gray-100',
                      )}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-[var(--accent)]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={(e) => toggleExpand(agent.id, e)}
                        aria-label={isExpanded ? `Collapse ${agent.name} threads` : `Expand ${agent.name} threads`}
                        className="p-0.5 text-gray-500 hover:text-gray-200 rounded transition-colors flex-shrink-0"
                      >
                        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>

                      <button
                        type="button"
                        onClick={() => navigate(`/chat/${agent.id}`)}
                        className="flex-1 flex items-center gap-2 min-w-0 text-left"
                      >
                        <div className="relative flex-shrink-0">
                          <AgentAvatar name={agent.name} color={agent.avatar_color} size={26} />
                          <span
                            title={isStreaming ? 'Working' : agent.last_active ? 'Available' : 'New'}
                            className={cn(
                              'absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[var(--hive-sidebar)]',
                              isStreaming
                                ? 'bg-amber-400 animate-pulse'
                                : agent.last_active
                                  ? 'bg-emerald-500'
                                  : 'bg-gray-600',
                            )}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[13px] font-medium truncate leading-tight">{agent.name}</p>
                          {activeJob ? (
                            <p
                              title={activeJob.task}
                              className="text-[11px] text-amber-300/90 truncate leading-tight mt-0.5"
                            >
                              {formatJobPhase(activeJob.phase, activeJob.currentTool)}
                              {activeJob.task ? ` · ${activeJob.task}` : ''}
                            </p>
                          ) : agent.persona_role && (
                            <p className="text-[11px] text-gray-500 truncate leading-tight mt-0.5">
                              {agent.persona_role}
                            </p>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/chat/${agent.id}`, { state: { newChat: Date.now() } });
                        }}
                        title={`New chat with ${agent.name}`}
                        aria-label={`New chat with ${agent.name}`}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-gray-500 hover:text-gray-100 hover:bg-[var(--hive-elevated)] rounded transition-all flex-shrink-0"
                      >
                        <Plus size={12} />
                      </button>
                    </div>

                    {isExpanded && renderThreads(agent)}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Quick workspace footer */}
      <div className="px-2 py-2 border-t border-[var(--hive-border)] flex items-center gap-1 flex-shrink-0">
        <button
          type="button"
          onClick={() => setRoomModalOpen(true)}
          className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface)] transition-colors"
        >
          <Hash size={12} /> New Room
        </button>
        <button
          type="button"
          onClick={() => setHireOpen(true)}
          className="flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-gray-400 hover:text-gray-100 hover:bg-[var(--hive-surface)] transition-colors"
        >
          <UserPlus size={12} /> Hire
        </button>
      </div>

      <AgentEditor
        open={editorOpen}
        onClose={() => { setEditorOpen(false); setCustomInit(null); fetchAgents(); }}
        agent={null}
        initialValues={customInit}
      />

      <HireCoworkerModal
        open={hireOpen}
        onClose={() => setHireOpen(false)}
        onHired={(agent) => { if (agent?.id) navigate(`/chat/${agent.id}`); }}
        onCustom={(model) => {
          setCustomInit(model ? { model } : null);
          setEditorOpen(true);
        }}
      />

      <RoomEditorModal
        open={roomModalOpen}
        onClose={() => setRoomModalOpen(false)}
        onSaved={(room) => navigate(`/room/${room.id}`)}
      />
    </aside>
  );
}
