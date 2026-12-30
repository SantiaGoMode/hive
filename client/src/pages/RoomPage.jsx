import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom';
import {
  Hash, Send, Square, PanelRight, Users, SlidersHorizontal, Trash2,
  Brain, ChevronDown, ChevronUp, Loader, CheckCircle, XCircle, Copy, Check,
  Sparkles, Rocket, ExternalLink, MessageSquare, Eraser, AlertTriangle, X,
  Paperclip, Image, FileText, CornerDownRight,
} from 'lucide-react';
import { api, buildRoomWebSocketUrl, buildWebSocketProtocols } from '../lib/api';
import { useRoomStore } from '../stores/roomStore';
import { useActivityStore } from '../stores/activityStore';
import { AgentAvatar } from '../components/agents/AgentAvatar';
import { RoomEditorModal } from '../components/rooms/RoomEditorModal';
import { DeleteConfirm } from '../components/agents/DeleteConfirm';
import { MarkdownContent } from '../components/MarkdownContent';
import { Button } from '../components/ui/Button';
import { cn, formatDate } from '../lib/utils';
import { detectMentionQuery, buildMentionTag, insertMentionText, parseMentionedMembers } from '../lib/roomMentions';
import { toast } from '../stores/toastStore';

function formatElapsed(ms) {
  const sec = Math.max(0, ms) / 1000;
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
}

function shortModelName(modelId = '') {
  const s = String(modelId || '').trim();
  const slash = s.indexOf('/');
  return slash > 0 ? s.slice(slash + 1) : s;
}

function isReasoningCapableModel(modelId = '') {
  return /qwen3|qwq|deepseek-r1|phi4-reasoning|gemma4|gpt-oss|magistral|cogito|claude-(?:sonnet-4|opus-4|3-7)|^openai\/(?:o\d|gpt-5|codex)|gemini-(?:2\.5|3)/i.test(String(modelId || ''));
}

function formatToolResult(result) {
  if (result && typeof result === 'object' && typeof result.result === 'string') {
    return result.result;
  }
  return JSON.stringify(result, null, 2);
}

const FILE_SIZE_LIMIT = 10 * 1024 * 1024; // 10 MB

async function readFileAsAttachment(file) {
  return new Promise((resolve, reject) => {
    const isImage = file.type.startsWith('image/');
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    if (isImage) {
      reader.onload = () => resolve({ type: 'image', name: file.name, dataUrl: reader.result, mimeType: file.type });
      reader.readAsDataURL(file);
    } else {
      reader.onload = () => resolve({ type: 'text', name: file.name, content: reader.result });
      reader.readAsText(file);
    }
  });
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => { navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
      title="Copy message"
      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-gray-500 hover:text-gray-200 rounded transition-opacity"
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

function RoomToolCard({ name, args, result, serverName, status = 'done' }) {
  const [open, setOpen] = useState(false);
  const hasError = status === 'error' || result?.error;
  const displayName = name?.includes('__') ? name.split('__').slice(1).join('__') : name;
  return (
    <div className="border border-[var(--hive-border)] rounded-xl overflow-hidden text-xs mt-1.5 bg-[var(--hive-surface)]">
      <button
        type="button"
        onClick={() => result && setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--hive-surface-hover)] text-gray-400 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {status === 'pending' ? (
            <Loader size={12} className="text-blue-400 animate-spin flex-shrink-0" />
          ) : hasError ? (
            <XCircle size={12} className="text-red-400 flex-shrink-0" />
          ) : (
            <CheckCircle size={12} className="text-emerald-400 flex-shrink-0" />
          )}
          {serverName && (
            <span className="text-purple-400 bg-purple-500/10 border border-purple-500/20 rounded px-1.5 py-0.5 text-[11px] font-medium flex-shrink-0">
              {serverName}
            </span>
          )}
          <span className="font-mono text-gray-300 truncate">{displayName}</span>
        </div>
        {result && (open ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
      </button>
      {open && result && (
        <div className="bg-[var(--hive-bg)] px-3 py-2 space-y-2 border-t border-[var(--hive-border)]">
          {args && Object.keys(args).length > 0 && (
            <div>
              <p className="text-gray-500 mb-1">Arguments</p>
              <pre className="text-gray-300 font-mono text-xs overflow-auto max-h-28">{JSON.stringify(args, null, 2)}</pre>
            </div>
          )}
          <div>
            <p className="text-gray-500 mb-1">{hasError ? 'Error' : 'Result'}</p>
            <pre className={cn('font-mono text-xs overflow-auto max-h-36 whitespace-pre-wrap break-words', hasError ? 'text-red-400' : 'text-gray-300')}>
              {formatToolResult(result)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function RoomMessageRow({ msg }) {
  if (msg.role === 'user') {
    return (
      <div className="group flex justify-end">
        <div className="max-w-[80%] flex flex-col items-end gap-1">
          <div className="rounded-2xl rounded-br-sm px-4 py-2.5 text-sm bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] text-gray-100 leading-relaxed">
            <p className="whitespace-pre-wrap">{msg.content}</p>
          </div>
          {msg.timestamp && (
            <span className="text-[11px] text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity px-1">
              {formatDate(msg.timestamp)}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="group flex gap-3 items-start">
      <div className="mt-0.5 flex-shrink-0">
        <AgentAvatar name={msg.agent_name || 'Coworker'} color={msg.agent_color || '#d97706'} size={28} />
      </div>
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-gray-200">{msg.agent_name || 'Coworker'}</span>
          {msg.agent_role && (
            <span className="text-[11px] font-medium" style={{ color: msg.agent_color || '#d97706' }}>
              {msg.agent_role}
            </span>
          )}
          {msg.timestamp && <span className="text-[11px] text-gray-500">{formatDate(msg.timestamp)}</span>}
          {msg.content && <CopyButton text={msg.content} />}
        </div>

        {msg.thinking && (
          <details className="rounded-xl border border-purple-500/25 bg-purple-500/[0.06] px-3 py-2 text-xs">
            <summary className="cursor-pointer text-purple-300/90 select-none flex items-center gap-1.5 list-none">
              <Brain size={12} className="text-purple-400 flex-shrink-0" />
              <span>Reasoning</span>
              {msg.thinkingDurationMs ? (
                <span className="text-purple-300/60 font-mono text-[11px]">· {formatElapsed(msg.thinkingDurationMs)}</span>
              ) : null}
            </summary>
            <p className="mt-2 border-l-2 border-purple-500/30 pl-2.5 text-gray-300/85 whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto">
              {msg.thinking}
            </p>
          </details>
        )}

        {msg.content && (
          <div className="text-[14.5px] text-gray-100 leading-relaxed">
            <MarkdownContent>{msg.content}</MarkdownContent>
          </div>
        )}

        {msg.toolEvents?.map((te, idx) => (
          <RoomToolCard key={idx} name={te.name} args={te.args} result={te.result} serverName={te.serverName} />
        ))}
      </div>
    </div>
  );
}

function LiveSpeakerBlock({ speaker, thinking, text, liveTools, elapsedMs, showThinking }) {
  const [expanded, setExpanded] = useState(true);
  const scrollRef = useRef(null);

  useEffect(() => {
    if (expanded && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [thinking, expanded]);

  const pendingTool = [...(liveTools || [])].reverse().find(t => t.status === 'pending');
  const statusLabel = pendingTool
    ? `Running ${pendingTool.name?.includes('__') ? pendingTool.name.split('__').slice(1).join('__') : pendingTool.name}…`
    : thinking
      ? 'Thinking…'
      : showThinking
        ? `Thinking with ${shortModelName(speaker.model)}…`
        : 'Replying…';

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-3 items-start">
        <div className="mt-0.5 flex-shrink-0">
          <AgentAvatar name={speaker.agentName} color={speaker.agentColor} size={28} />
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-gray-200">{speaker.agentName}</span>
            {speaker.agentRole && (
              <span className="text-[11px] font-medium" style={{ color: speaker.agentColor }}>
                {speaker.agentRole}
              </span>
            )}
            <span className="text-[11px] font-mono text-gray-500">
              {speaker.totalTurns > 1 ? `Turn ${speaker.turnIndex + 1}/${speaker.totalTurns}` : 'Live'}
            </span>
            {speaker.handoffFrom && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/25 text-[10px] font-medium text-purple-300">
                <CornerDownRight size={10} /> Tagged by {speaker.handoffFrom}
              </span>
            )}
            {speaker.upcomingNames?.length > 0 && (
              <span className="text-[11px] text-gray-500">
                · Up next: {speaker.upcomingNames.join(', ')}
              </span>
            )}
          </div>

          {(thinking || !text) && (
            <div className="rounded-xl border border-purple-500/25 bg-purple-500/[0.06] overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <button
                  type="button"
                  onClick={() => thinking && setExpanded(v => !v)}
                  className={cn('flex items-center gap-2 text-xs font-medium min-w-0', thinking ? 'cursor-pointer' : 'cursor-default')}
                >
                  {pendingTool ? (
                    <Loader size={13} className="text-blue-400 animate-spin flex-shrink-0" />
                  ) : (
                    <Brain size={13} className={cn('text-purple-400 flex-shrink-0', !text && 'animate-pulse')} />
                  )}
                  <span className="text-purple-200 truncate">{statusLabel}</span>
                  {!text && (
                    <span className="text-[11px] font-mono text-purple-300/70 flex-shrink-0">
                      {formatElapsed(elapsedMs)}
                    </span>
                  )}
                </button>
                {thinking && (
                  <button
                    type="button"
                    onClick={() => setExpanded(v => !v)}
                    className="p-0.5 text-purple-300/70 hover:text-purple-200 rounded"
                    aria-label={expanded ? 'Collapse reasoning' : 'Expand reasoning'}
                  >
                    {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                )}
              </div>
              {thinking && expanded && (
                <div ref={scrollRef} className="px-3 pb-2.5 pt-1 border-t border-purple-500/15 max-h-52 overflow-y-auto">
                  <p className="border-l-2 border-purple-500/40 pl-2.5 text-xs text-gray-300/90 leading-relaxed whitespace-pre-wrap">
                    {thinking}
                    {!text && <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-purple-400/80 animate-pulse" />}
                  </p>
                </div>
              )}
            </div>
          )}

          {liveTools.length > 0 && (
            <div className="flex flex-col gap-1">
              {liveTools.map((tc, i) => (
                <RoomToolCard key={i} {...tc} />
              ))}
            </div>
          )}

          {text && (
            <div className="text-[14.5px] text-gray-100 leading-relaxed">
              <MarkdownContent>{text}</MarkdownContent>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MissionsInspectorTab() {
  const [runs, setRuns] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.getColonies()
      .then(list => setRuns(Array.isArray(list) ? list.slice(0, 8) : []))
      .catch(() => setRuns([]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] p-3 flex flex-col gap-2">
        <p className="font-medium text-gray-200 flex items-center gap-1.5">
          <Rocket size={12} className="text-blue-400" /> Autonomous Background Missions
        </p>
        <p className="text-gray-400 leading-relaxed">
          Need long-running multi-step delivery with git worktrees, approval gates, and artifacts? Open the Mission Runner.
        </p>
        <Link
          to="/colony"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 mt-0.5"
        >
          Open autonomous Mission Runner <ExternalLink size={11} />
        </Link>
      </div>

      <div>
        <p className="text-[11px] font-medium text-gray-400 mb-2">Recent background runs</p>
        {loading ? (
          <p className="text-gray-500">Loading…</p>
        ) : runs.length === 0 ? (
          <p className="text-gray-500">No background missions yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {runs.map(run => (
              <Link
                key={run.id}
                to={run.team_id ? `/colony/${run.team_id}/run/${run.id}` : '/colony'}
                className="block rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] px-3 py-2 transition-colors"
              >
                <p className="text-gray-200 font-medium truncate">{run.goal || run.id}</p>
                <div className="flex items-center justify-between text-[11px] text-gray-500 mt-1">
                  <span className="capitalize">{run.status || 'done'}</span>
                  {run.created_at && <span>{formatDate(run.created_at * 1000)}</span>}
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function RoomPage() {
  const { roomId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { fetchRooms, deleteRoom } = useRoomStore();
  const statuses = useActivityStore(s => s.statuses);
  const roomStreaming = useActivityStore(s => s.rooms?.[roomId] === 'streaming');

  const [room, setRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [mentionMatch, setMentionMatch] = useState(null); // { start, end, query }
  const [mentionIndex, setMentionIndex] = useState(0);
  const [targetIds, setTargetIds] = useState([]); // empty = all room members
  const [showThinking, setShowThinking] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('members'); // 'members' | 'missions'
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [roomError, setRoomError] = useState(null);

  // Live streaming state for the currently speaking coworker
  const [isActive, setIsActive] = useState(false);
  const [activeSpeaker, setActiveSpeaker] = useState(null);
  const [streamingThinking, setStreamingThinking] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [liveTools, setLiveTools] = useState([]);
  const [elapsedMs, setElapsedMs] = useState(0);

  const wsRef = useRef(null);
  const activeRoomIdRef = useRef(roomId);
  const mountedRef = useRef(true);
  const turnStartRef = useRef(null);
  const bottomRef = useRef(null);
  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const consumedInitialRef = useRef(null);

  const mergeRoomMessages = useCallback((prev, incoming) => {
    const items = Array.isArray(incoming) ? incoming : [incoming];
    let next = prev;
    for (const msg of items) {
      if (!msg) continue;
      if (msg.id) {
        const idx = next.findIndex(m => m.id === msg.id);
        if (idx >= 0) {
          if (msg.thinkingDurationMs && !next[idx].thinkingDurationMs) {
            if (next === prev) next = [...prev];
            next[idx] = { ...next[idx], ...msg };
          }
          continue;
        }
      }
      if (next === prev) next = [...prev];
      next.push(msg);
    }
    return next;
  }, []);

  const closeWs = useCallback(() => {
    if (wsRef.current) {
      const sock = wsRef.current;
      sock._detached = true;
      wsRef.current = null;
      try { sock.close(); } catch { /* ignore */ }
    }
  }, []);

  const connectRoomSocket = useCallback((frame, { isAttach = false } = {}) => {
    closeWs();
    const targetRoomId = roomId;

    const protocols = buildWebSocketProtocols();
    const ws = protocols.length
      ? new WebSocket(buildRoomWebSocketUrl(targetRoomId), protocols)
      : new WebSocket(buildRoomWebSocketUrl(targetRoomId));
    ws._detached = false;
    wsRef.current = ws;

    let finished = false;
    let currentPriorText = '';
    let currentRoundText = '';
    let capturedThinkingMs = null;

    const resetLive = () => {
      finished = true;
      setIsActive(false);
      setActiveSpeaker(null);
      setStreamingText('');
      setStreamingThinking('');
      setLiveTools([]);
      setElapsedMs(0);
      turnStartRef.current = null;
      if (wsRef.current === ws) {
        closeWs();
      }
    };

    ws.onopen = () => {
      if (ws._detached || wsRef.current !== ws) return;
      if (ws.readyState === WebSocket.OPEN) ws.send(frame);
    };

    ws.onmessage = (e) => {
      if (ws._detached || wsRef.current !== ws) return;
      let data;
      try { data = JSON.parse(e.data); } catch { return; }

      if (data.type === 'room_snapshot') {
        if (Array.isArray(data.completedMessages) && data.completedMessages.length > 0) {
          setMessages(prev => mergeRoomMessages(prev, data.completedMessages));
        }
        currentPriorText = data.priorText || '';
        currentRoundText = data.currentText || '';
        capturedThinkingMs = data.thinkingDurationMs ?? null;
        turnStartRef.current = data.startedAt || Date.now();
        setElapsedMs(Math.max(0, Date.now() - turnStartRef.current));
        setActiveSpeaker(data.activeSpeaker || null);
        setStreamingThinking(data.streamingThinking || '');
        setStreamingText(data.streamingText || '');
        setLiveTools(Array.isArray(data.liveTools) ? [...data.liveTools] : []);
        setIsActive(true);
        return;
      }

      if (data.type === 'room_idle') {
        resetLive();
        if (data.recentlyFinished) {
          api.getRoom(targetRoomId)
            .then(fresh => {
              if (!mountedRef.current || activeRoomIdRef.current !== targetRoomId || !fresh) return;
              setRoom(fresh);
              setMessages(Array.isArray(fresh.messages) ? fresh.messages : []);
            })
            .catch(() => {});
        }
        return;
      }

      if (data.type === 'room_user_message' && data.message) {
        setMessages(prev => mergeRoomMessages(prev, data.message));
      } else if (data.type === 'room_turn_start') {
        currentPriorText = '';
        currentRoundText = '';
        capturedThinkingMs = null;
        turnStartRef.current = Date.now();
        setElapsedMs(0);
        setStreamingThinking('');
        setStreamingText('');
        setLiveTools([]);
        setIsActive(true);
        setActiveSpeaker({
          agentId: data.agentId,
          agentName: data.agentName,
          agentRole: data.agentRole,
          agentColor: data.agentColor,
          model: data.model,
          turnIndex: data.turnIndex,
          totalTurns: data.totalTurns,
          upcomingNames: data.upcomingNames || [],
          handoffFrom: data.handoffFrom || null,
        });
      } else if (data.type === 'chunk') {
        if (data.kind === 'thinking') {
          setStreamingThinking(prev => prev + data.content);
        } else {
          if (capturedThinkingMs == null && turnStartRef.current) {
            capturedThinkingMs = Date.now() - turnStartRef.current;
          }
          currentRoundText += data.content;
          setStreamingText(currentPriorText ? `${currentPriorText}\n\n${currentRoundText}` : currentRoundText);
        }
      } else if (data.type === 'done_partial') {
        if (currentRoundText) {
          currentPriorText = currentPriorText ? `${currentPriorText}\n\n${currentRoundText}` : currentRoundText;
          setStreamingText(currentPriorText);
        }
        currentRoundText = '';
      } else if (data.type === 'tool_call') {
        setLiveTools(prev => [...prev, {
          id: data.id ?? null,
          name: data.name,
          args: data.args,
          result: null,
          status: 'pending',
          serverName: data.serverName ?? null,
        }]);
      } else if (data.type === 'tool_result') {
        setLiveTools(prev => {
          let matched = false;
          return prev.map(t => {
            if (matched || t.status !== 'pending') return t;
            const ok = data.id != null ? t.id === data.id : t.name === data.name;
            if (!ok) return t;
            matched = true;
            return { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' };
          });
        });
      } else if (data.type === 'room_turn_done') {
        if (data.message) {
          const finalThinkingMs = data.message.thinking
            ? (capturedThinkingMs ?? (turnStartRef.current ? Date.now() - turnStartRef.current : null))
            : null;
          const enriched = finalThinkingMs
            ? { ...data.message, thinkingDurationMs: finalThinkingMs }
            : data.message;
          setMessages(prev => mergeRoomMessages(prev, enriched));
        }
        capturedThinkingMs = null;
        setStreamingThinking('');
        setStreamingText('');
        setLiveTools([]);
      } else if (data.type === 'room_done') {
        resetLive();
        fetchRooms();
      } else if (data.type === 'stopped') {
        resetLive();
      } else if (data.type === 'error') {
        const msg = data.message || 'Room response failed';
        setRoomError(msg);
        toast.error(msg);
        resetLive();
      }
    };

    ws.onerror = () => {
      if (finished || ws._detached || wsRef.current !== ws) return;
      if (!isAttach) toast.error('Room connection failed');
      resetLive();
    };

    ws.onclose = () => {
      if (finished || ws._detached || wsRef.current !== ws) return;
      // Unexpected drop (e.g. background browser tab disconnect): the room run
      // continues server-side, so clear local socket state and sync fresh state.
      resetLive();
      api.getRoom(targetRoomId)
        .then(fresh => {
          if (!mountedRef.current || activeRoomIdRef.current !== targetRoomId || !fresh) return;
          setRoom(fresh);
          setMessages(Array.isArray(fresh.messages) ? fresh.messages : []);
          if (!isAttach && fresh.active && !wsRef.current) {
            setIsActive(true);
            connectRoomSocket(JSON.stringify({ type: 'attach' }), { isAttach: true });
          }
        })
        .catch(() => {});
    };
  }, [roomId, closeWs, fetchRooms, mergeRoomMessages]);

  const attachToActiveRoom = useCallback(() => {
    if (wsRef.current) return;
    setRoomError(null);
    setIsActive(true);
    setElapsedMs(0);
    turnStartRef.current = Date.now();
    connectRoomSocket(JSON.stringify({ type: 'attach' }), { isAttach: true });
  }, [connectRoomSocket]);

  const loadRoom = useCallback(async () => {
    const targetRoomId = roomId;
    setLoading(true);
    try {
      const data = await api.getRoom(targetRoomId);
      if (!mountedRef.current || activeRoomIdRef.current !== targetRoomId) return;
      setRoom(data);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      const anyReasoning = (data.members || []).some(m => isReasoningCapableModel(m.model));
      setShowThinking(anyReasoning);
      if (data.active) {
        attachToActiveRoom();
      }
    } catch {
      if (!mountedRef.current || activeRoomIdRef.current !== targetRoomId) return;
      setRoom(null);
      setMessages([]);
    } finally {
      if (mountedRef.current && activeRoomIdRef.current === targetRoomId) setLoading(false);
    }
  }, [roomId, attachToActiveRoom]);

  useEffect(() => {
    mountedRef.current = true;
    activeRoomIdRef.current = roomId;
    closeWs();
    setIsActive(false);
    setActiveSpeaker(null);
    setStreamingText('');
    setStreamingThinking('');
    setLiveTools([]);
    setTargetIds([]);
    setRoomError(null);
    loadRoom();
    return () => {
      mountedRef.current = false;
      closeWs();
    };
  }, [roomId, loadRoom, closeWs]);

  // Auto-attach if this room starts or is already running in the background
  // (e.g. returned from another tab or started from a second window).
  useEffect(() => {
    if (!roomStreaming || isActive || wsRef.current || loading || !room) return;
    attachToActiveRoom();
  }, [roomStreaming, isActive, loading, room, attachToActiveRoom]);

  useEffect(() => {
    if (!isActive) return undefined;
    if (!turnStartRef.current) turnStartRef.current = Date.now();
    const timer = setInterval(() => {
      if (turnStartRef.current) setElapsedMs(Date.now() - turnStartRef.current);
    }, 100);
    return () => clearInterval(timer);
  }, [isActive]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, activeSpeaker, streamingText, streamingThinking, liveTools]);

  const members = room?.members || [];
  const activeMembers = members.filter(m => Boolean(m.model));

  const mentionCandidates = mentionMatch
    ? activeMembers.filter(m => {
        const q = mentionMatch.query.toLowerCase();
        if (!q) return true;
        return m.name.toLowerCase().includes(q) || (m.persona_role || '').toLowerCase().includes(q);
      })
    : [];

  const updateMentionFromInput = useCallback((value, cursorPos) => {
    const found = detectMentionQuery(value, cursorPos);
    setMentionMatch(found);
    setMentionIndex(0);
  }, []);

  // Restore the caret as React commits the replacement, before another
  // keystroke or paste can move it.
  const mentionCursor = useRef(null);
  useLayoutEffect(() => {
    const cursor = mentionCursor.current;
    mentionCursor.current = null;
    if (cursor === null || !inputRef.current) return;
    inputRef.current.focus();
    inputRef.current.setSelectionRange(cursor, cursor);
  }, [input, mentionMatch]);

  const applyMention = useCallback((member) => {
    if (!mentionMatch) return;
    const tag = buildMentionTag(member, activeMembers);
    const { nextText, nextCursor } = insertMentionText(input, mentionMatch, tag);
    mentionCursor.current = nextCursor;
    setInput(nextText);
    setMentionMatch(null);
    setMentionIndex(0);
  }, [mentionMatch, activeMembers, input]);

  const addFiles = useCallback(async (files) => {
    const toAdd = [];
    for (const file of files) {
      if (file.size > FILE_SIZE_LIMIT) { toast.error(`${file.name} is too large (max 10 MB)`); continue; }
      try {
        toAdd.push(await readFileAsAttachment(file));
      } catch (e) { toast.error(e.message); }
    }
    if (toAdd.length) setAttachments(prev => [...prev, ...toAdd]);
  }, []);

  const handleFileInput = useCallback((e) => {
    addFiles(Array.from(e.target.files || []));
    e.target.value = '';
  }, [addFiles]);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    addFiles(Array.from(e.dataTransfer.files || []));
  }, [addFiles]);

  const toggleTarget = (id) => {
    setTargetIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const sendRoomMessage = useCallback((rawText, promptAttachments = []) => {
    const trimmed = String(rawText || '').trim();
    if ((!trimmed && !promptAttachments.length) || isActive || !room) return;
    if (activeMembers.length === 0) {
      toast.error('Add at least one coworker with a configured model to this room.');
      return;
    }

    setInput('');
    setAttachments([]);
    setMentionMatch(null);
    if (inputRef.current) inputRef.current.style.height = 'auto';
    setRoomError(null);
    setIsActive(true);
    setActiveSpeaker(null);
    setStreamingText('');
    setStreamingThinking('');
    setLiveTools([]);
    setElapsedMs(0);
    turnStartRef.current = Date.now();

    const frame = JSON.stringify({
      type: 'room_chat',
      content: trimmed,
      ...(promptAttachments.length > 0 ? { attachments: promptAttachments } : {}),
      ...(targetIds.length > 0 ? { targetAgentIds: targetIds } : {}),
      reasoning: showThinking,
    });

    connectRoomSocket(frame, { isAttach: false });
  }, [isActive, room, activeMembers.length, targetIds, showThinking, connectRoomSocket]);

  // Auto-send initialPrompt forwarded from Home's prompt-first command bar
  useEffect(() => {
    const prompt = location.state?.initialPrompt;
    if (!prompt || typeof prompt !== 'string' || !room || loading) return;
    if (consumedInitialRef.current === prompt) return;
    consumedInitialRef.current = prompt;
    navigate(location.pathname, { replace: true, state: {} });
    sendRoomMessage(prompt);
  }, [location.pathname, location.state?.initialPrompt, room, loading, navigate, sendRoomMessage]);

  const handleStop = useCallback(() => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'stop' }));
    }
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && isActive) handleStop();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setInspectorOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, handleStop]);

  const handleClear = async () => {
    try {
      await api.clearRoomMessages(roomId);
      setMessages([]);
      toast.success('Cleared room messages');
      fetchRooms();
    } catch (e) {
      toast.error(e.message || 'Failed to clear messages');
    }
  };

  const handleDelete = async () => {
    await deleteRoom(roomId);
    toast.success(`Deleted #${room?.name}`);
    navigate('/');
  };

  if (loading) return <div className="flex items-center justify-center h-64 text-sm text-gray-500">Loading room…</div>;
  if (!room) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3 text-gray-500">
        <p className="text-sm">Room not found</p>
        <Link to="/" className="text-sm text-blue-400 hover:text-blue-300">Return to Home</Link>
      </div>
    );
  }

  const starterPrompts = [
    'Do a quick standup — share your perspective on how we should work together in this room',
    'Brainstorm a plan and risks for our next goal, building on each other’s ideas',
  ];

  const mentionedMembers = targetIds.length === 0 ? parseMentionedMembers(input, activeMembers) : [];
  const replyingSummary = targetIds.length > 0
    ? `Replying: ${members.filter(m => targetIds.includes(m.id)).map(m => `@${m.name}`).join(', ')}`
    : mentionedMembers.length > 0
      ? `Replying: ${mentionedMembers.map(m => `@${m.name}`).join(', ')}`
      : `Replying: All ${activeMembers.length} coworker${activeMembers.length === 1 ? '' : 's'} (or @mention)`;

  return (
    <div className="flex flex-col h-full bg-[var(--hive-bg)]">
      {/* Minimal sticky room header */}
      <header className="h-12 flex items-center gap-3 px-4 border-b border-[var(--hive-border)] bg-[var(--hive-bg)]/90 backdrop-blur sticky top-0 z-10 flex-shrink-0">
        <div className="w-7 h-7 rounded-lg bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] flex items-center justify-center flex-shrink-0">
          <Hash size={14} className="text-[var(--accent)]" />
        </div>

        <div className="flex-1 min-w-0 flex items-center gap-2.5">
          <h1 className="font-semibold text-sm text-gray-100 truncate">{room.name}</h1>
          {room.topic && (
            <span className="text-xs text-gray-500 truncate hidden md:inline">
              · {room.topic}
            </span>
          )}
        </div>

        {/* Stacked coworker avatars trigger */}
        <button
          type="button"
          onClick={() => { setInspectorTab('members'); setInspectorOpen(true); }}
          title="View room members"
          className="hidden sm:flex items-center gap-1.5 px-2 py-1 rounded-full bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] transition-colors"
        >
          <div className="flex -space-x-1.5">
            {members.slice(0, 4).map(m => (
              <div key={m.id} className="ring-2 ring-[var(--hive-surface)] rounded-lg">
                <AgentAvatar name={m.name} color={m.avatar_color} size={18} />
              </div>
            ))}
          </div>
          <span className="text-[11px] text-gray-400 font-medium pl-0.5">
            {members.length}
          </span>
        </button>

        <div className="flex items-center gap-1 flex-shrink-0">
          {messages.length > 0 && (
            <Button size="icon" variant="ghost" onClick={handleClear} disabled={isActive} title="Clear messages">
              <Eraser size={15} />
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            onClick={() => setInspectorOpen(v => !v)}
            title="Room inspector (⌘I)"
            aria-label="Toggle room inspector"
            aria-pressed={inspectorOpen}
            className={inspectorOpen ? 'bg-[var(--hive-surface-hover)] text-gray-100' : ''}
          >
            <PanelRight size={15} />
          </Button>
          <Button size="icon" variant="ghost" onClick={() => setEditOpen(true)} title="Edit room & coworkers">
            <SlidersHorizontal size={15} />
          </Button>
        </div>
      </header>

      <div className="relative flex flex-1 overflow-hidden">
        {/* Main group chat column (supports drag-and-drop file/image attachments) */}
        <div
          className={cn('flex-1 min-w-0 overflow-hidden flex flex-col transition-colors', dragOver && 'bg-blue-500/[0.03]')}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
            <div className="max-w-3xl mx-auto w-full min-h-full flex flex-col gap-6">
              {messages.length === 0 && !activeSpeaker && (
                <div className="flex-1 flex flex-col items-center justify-center py-8 gap-4 text-center px-2">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] flex items-center justify-center">
                    <Hash size={22} className="text-[var(--accent)]" />
                  </div>
                  <div className="max-w-lg">
                    <h2 className="text-xl font-semibold text-gray-100 tracking-tight">#{room.name}</h2>
                    <p className="text-sm text-gray-400 mt-1.5 leading-relaxed">
                      {room.topic || 'A shared room where your coworkers collaborate in one conversation. Message everyone or @mention someone specific.'}
                    </p>
                  </div>

                  {members.length > 0 ? (
                    <div className="flex flex-wrap justify-center gap-2 max-w-xl">
                      {members.map(m => (
                        <div
                          key={m.id}
                          className="inline-flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full bg-[var(--hive-surface)] border border-[var(--hive-border)] text-xs"
                        >
                          <AgentAvatar name={m.name} color={m.avatar_color} size={20} />
                          <span className="font-medium text-gray-200">{m.name}</span>
                          {m.persona_role && (
                            <span className="text-gray-500">{m.persona_role}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Button size="sm" onClick={() => setEditOpen(true)}>
                      <Users size={14} /> Add coworkers to this room
                    </Button>
                  )}

                  {activeMembers.length > 0 && (
                    <div className="flex flex-wrap justify-center gap-2 max-w-xl mt-2">
                      {starterPrompts.map(prompt => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => sendRoomMessage(prompt)}
                          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs text-gray-300 bg-[var(--hive-surface)] border border-[var(--hive-border)] hover:border-[var(--hive-border-strong)] hover:bg-[var(--hive-surface-hover)] hover:text-gray-100 transition-colors text-left"
                        >
                          <Sparkles size={11} className="text-blue-400 flex-shrink-0" />
                          <span>{prompt}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {messages.map((msg) => (
                <RoomMessageRow key={msg.id} msg={msg} />
              ))}

              {isActive && activeSpeaker && (
                <LiveSpeakerBlock
                  speaker={activeSpeaker}
                  thinking={streamingThinking}
                  text={streamingText}
                  liveTools={liveTools}
                  elapsedMs={elapsedMs}
                  showThinking={showThinking}
                />
              )}

              <div ref={bottomRef} />
            </div>
          </div>

          {roomError && (
            <div className="px-4 sm:px-6 pb-2">
              <div className="max-w-3xl mx-auto flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
                <AlertTriangle size={13} className="flex-shrink-0" />
                <span>{roomError}</span>
                <button type="button" onClick={() => setRoomError(null)} className="ml-auto text-red-400/70 hover:text-red-200"><X size={13} /></button>
              </div>
            </div>
          )}

          {/* Unified Floating Group Composer */}
          <div className="px-4 sm:px-6 pb-4 pt-1 flex-shrink-0">
            <div className="max-w-3xl mx-auto w-full relative">
              {/* Inline @mention autocomplete popover */}
              {mentionCandidates.length > 0 && !isActive && (
                <div
                  role="listbox"
                  aria-label="Mention a coworker"
                  className="absolute bottom-full left-2 mb-2 z-30 w-72 rounded-xl bg-[var(--hive-elevated)] border border-[var(--hive-border-strong)] shadow-2xl overflow-hidden py-1"
                >
                  <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                    Mention coworker
                  </p>
                  {mentionCandidates.map((m, idx) => (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={idx === mentionIndex}
                      onMouseEnter={() => setMentionIndex(idx)}
                      onMouseDown={(e) => { e.preventDefault(); applyMention(m); }}
                      className={cn(
                        'w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors',
                        idx === mentionIndex
                          ? 'bg-[var(--hive-surface-hover)] text-gray-100'
                          : 'text-gray-300 hover:bg-[var(--hive-surface)]',
                      )}
                    >
                      <AgentAvatar name={m.name} color={m.avatar_color} size={22} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium truncate">{m.name}</p>
                        {m.persona_role && (
                          <p className="text-[11px] text-gray-500 truncate">{m.persona_role}</p>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-gray-500 flex-shrink-0">
                        {buildMentionTag(m, activeMembers)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className={cn('hive-composer rounded-2xl', dragOver && 'ring-2 ring-blue-500/50')}>
                {/* Attachment chips */}
                {attachments.length > 0 && (
                  <div className="flex gap-2 flex-wrap px-3.5 pt-3">
                    {attachments.map((att, i) => (
                      <div key={i} className="flex items-center gap-1.5 bg-[var(--hive-elevated)] border border-[var(--hive-border-strong)] rounded-lg px-2 py-1 text-xs text-gray-300">
                        {att.type === 'image' ? <Image size={11} className="text-blue-400" /> : <FileText size={11} className="text-emerald-400" />}
                        <span className="max-w-[140px] truncate">{att.name}</span>
                        <button
                          type="button"
                          onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))}
                          className="text-gray-500 hover:text-gray-200 ml-0.5"
                          aria-label={`Remove ${att.name}`}
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick target chips (@everyone vs specific coworkers) */}
                {activeMembers.length > 1 && (
                  <div className="flex items-center gap-1.5 flex-wrap px-3.5 pt-2.5">
                    <button
                      type="button"
                      disabled={isActive}
                      onClick={() => setTargetIds([])}
                      className={cn(
                        'px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors',
                        targetIds.length === 0
                          ? 'border-[var(--accent)] bg-[var(--hive-surface-hover)] text-gray-100'
                          : 'border-[var(--hive-border)] text-gray-500 hover:text-gray-200',
                      )}
                    >
                      All
                    </button>
                    {activeMembers.map(m => {
                      const picked = targetIds.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={isActive}
                          onClick={() => toggleTarget(m.id)}
                          className={cn(
                            'inline-flex items-center gap-1 pl-1 pr-2 py-0.5 rounded-full text-[11px] border transition-colors',
                            picked
                              ? 'border-[var(--accent)] bg-[var(--hive-surface-hover)] text-gray-100 font-medium'
                              : 'border-[var(--hive-border)] text-gray-400 hover:text-gray-200',
                          )}
                        >
                          <AgentAvatar name={m.name} color={m.avatar_color} size={14} />
                          <span>{buildMentionTag(m, activeMembers)}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={e => {
                    const val = e.target.value;
                    setInput(val);
                    updateMentionFromInput(val, e.target.selectionStart);
                  }}
                  onClick={e => updateMentionFromInput(e.target.value, e.target.selectionStart)}
                  onKeyDown={e => {
                    if (mentionCandidates.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setMentionIndex(idx => (idx + 1) % mentionCandidates.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setMentionIndex(idx => (idx - 1 + mentionCandidates.length) % mentionCandidates.length);
                        return;
                      }
                      if (e.key === 'Enter' || e.key === 'Tab') {
                        e.preventDefault();
                        applyMention(mentionCandidates[mentionIndex] || mentionCandidates[0]);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setMentionMatch(null);
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendRoomMessage(input, attachments);
                    }
                  }}
                  placeholder={dragOver ? 'Drop files here…' : (activeMembers.length > 0 ? `Message #${room.name}… (type @ to mention)` : 'Add coworkers with models to start chatting')}
                  rows={1}
                  disabled={activeMembers.length === 0 || isActive}
                  className="hive-bare-input w-full bg-transparent border-0 px-4 pt-3 pb-2 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-0 resize-none min-h-[44px] max-h-40 overflow-y-auto disabled:opacity-50"
                  onInput={e => { e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={handleFileInput}
                      accept="image/*,text/*,.md,.json,.csv,.yaml,.yml,.toml,.py,.js,.ts,.jsx,.tsx,.html,.css,.sh"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isActive || activeMembers.length === 0}
                      className="p-1.5 text-gray-400 hover:text-gray-100 rounded-lg hover:bg-[var(--hive-surface-hover)] transition-colors disabled:opacity-30 flex-shrink-0"
                      title="Attach file or image"
                      aria-label="Attach file"
                    >
                      <Paperclip size={15} />
                    </button>

                    <button
                      type="button"
                      aria-pressed={showThinking}
                      onClick={() => setShowThinking(v => !v)}
                      disabled={isActive}
                      className={cn(
                        'flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium transition-colors disabled:opacity-40 flex-shrink-0',
                        showThinking
                          ? 'border-purple-500/40 bg-purple-500/15 text-purple-300 hover:bg-purple-500/25'
                          : 'border-[var(--hive-border)] bg-transparent text-gray-400 hover:text-gray-200 hover:border-[var(--hive-border-strong)]',
                      )}
                      title="Stream live reasoning from coworkers"
                    >
                      <Brain size={13} />
                      <span>Thinking</span>
                    </button>

                    <span className="hidden sm:inline text-[11px] text-gray-500 truncate ml-0.5 max-w-[260px]">
                      {replyingSummary}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                    <span className="hidden md:inline text-[11px] text-gray-500">
                      {isActive ? 'Esc to stop' : '↵ Send'}
                    </span>
                    {isActive ? (
                      <Button variant="danger" size="icon" className="rounded-xl w-8 h-8" onClick={handleStop} title="Stop team turn (Esc)">
                        <Square size={14} />
                      </Button>
                    ) : (
                      <Button
                        size="icon"
                        className="rounded-xl w-8 h-8"
                        onClick={() => sendRoomMessage(input, attachments)}
                        disabled={(!input.trim() && attachments.length === 0) || activeMembers.length === 0}
                        title="Send to room (Enter)"
                      >
                        <Send size={14} />
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Slide-out Right Inspector (overlay drawer below xl so narrow panes stay usable) */}
        {inspectorOpen && (
          <>
            <div
              className="fixed inset-0 bg-black/40 z-20 xl:hidden"
              onClick={() => setInspectorOpen(false)}
              aria-hidden="true"
            />
            <aside
              aria-label="Room inspector"
              className="fixed xl:static inset-y-0 right-0 z-30 w-80 max-w-[85vw] flex-shrink-0 bg-[var(--hive-sidebar)] border-l border-[var(--hive-border)] shadow-2xl xl:shadow-none flex flex-col overflow-hidden"
            >
              <div className="flex items-center gap-1 px-2.5 py-2 border-b border-[var(--hive-border)] flex-shrink-0">
                {[
                  { id: 'members', label: 'Members', icon: Users },
                  { id: 'missions', label: 'Missions', icon: Rocket },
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
                  aria-label="Close room inspector"
                  className="xl:hidden p-1 text-gray-500 hover:text-gray-200 rounded"
                >
                  <X size={13} />
                </button>
              </div>

            <div className="flex-1 overflow-y-auto p-3">
              {inspectorTab === 'members' ? (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-gray-400">
                      {members.length} coworker{members.length === 1 ? '' : 's'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditOpen(true)}
                      className="text-xs text-blue-400 hover:text-blue-300"
                    >
                      Manage
                    </button>
                  </div>

                  {members.length === 0 ? (
                    <p className="text-xs text-gray-500 py-4 text-center">No coworkers in this room yet.</p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {members.map(m => {
                        const working = statuses[m.id] === 'streaming';
                        return (
                          <div
                            key={m.id}
                            className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[var(--hive-surface)] border border-[var(--hive-border)]"
                          >
                            <div className="relative flex-shrink-0">
                              <AgentAvatar name={m.name} color={m.avatar_color} size={30} />
                              <span
                                className={cn(
                                  'absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[var(--hive-surface)]',
                                  working ? 'bg-amber-400 animate-pulse' : 'bg-emerald-500',
                                )}
                              />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-semibold text-gray-200 truncate">{m.name}</p>
                              <p className="text-[11px] text-gray-500 truncate">
                                {m.persona_role || shortModelName(m.model) || 'No model'}
                              </p>
                            </div>
                            <Link
                              to={`/chat/${m.id}`}
                              title={`Open 1-on-1 DM with ${m.name}`}
                              className="p-1.5 text-gray-500 hover:text-gray-100 hover:bg-[var(--hive-surface-hover)] rounded-lg transition-colors"
                            >
                              <MessageSquare size={13} />
                            </Link>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="pt-3 mt-2 border-t border-[var(--hive-border)] flex flex-col gap-2">
                    <Button size="sm" variant="ghost" className="justify-start text-red-400 hover:text-red-300" onClick={() => setDeleteOpen(true)}>
                      <Trash2 size={13} /> Delete #{room.name}
                    </Button>
                  </div>
                </div>
              ) : (
                <MissionsInspectorTab />
              )}
            </div>
          </aside>
          </>
        )}
      </div>

      <RoomEditorModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        room={room}
        onSaved={(updated) => setRoom(updated)}
      />

      <DeleteConfirm
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        itemName={`#${room.name}`}
        itemType="room"
      />
    </div>
  );
}
