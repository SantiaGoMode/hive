import { useState, useRef, useEffect, useCallback } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  Send, Square, Copy, Check, ChevronDown, ChevronUp, Wrench, CheckCircle,
  XCircle, Loader, Paperclip, X, Image, FileText, Zap, AlertTriangle, Brain,
  Sparkles, Hash, ArrowUpRight,
} from 'lucide-react';
import { CHIEF_ID, isWorkerTool, formatDuration } from '../../lib/chiefOfStaff';
import { LiveTeamBoard, ParallelResultGroup } from './TeamActivityBoard';
import { useAgentStore } from '../../stores/agentStore';
import { useRoomStore } from '../../stores/roomStore';
import { useActivityStore } from '../../stores/activityStore';
import { useWebSocket } from '../../hooks/useWebSocket';
import { Button } from '../ui/Button';
import { AgentAvatar } from '../agents/AgentAvatar';
import { MarkdownContent } from '../MarkdownContent';
import { cn, formatDate } from '../../lib/utils';
import { chatSendState } from '../../lib/frontendRegression';
import { toast } from '../../stores/toastStore';
import { api, downloadAuthenticated } from '../../lib/api';
import { useAuthenticatedUrl } from '../../hooks/useAuthenticatedUrl';

// Heuristic for models that natively emit live reasoning/thinking tokens so
// the chat Thinking toggle can default ON for them without editing the agent.
function isReasoningCapableModel(modelId = '') {
  return /qwen3|qwq|deepseek-r1|phi4-reasoning|gemma4|gpt-oss|magistral|cogito|claude-(?:sonnet-4|opus-4|3-7)|^openai\/(?:o\d|gpt-5|codex)|gemini-(?:2\.5|3)/i.test(String(modelId || ''));
}

function formatElapsed(ms) {
  const sec = Math.max(0, ms) / 1000;
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
}

function shortModelName(modelId = '') {
  const s = String(modelId || '').trim();
  const slash = s.indexOf('/');
  return slash > 0 ? s.slice(slash + 1) : s;
}

function buildStarterPrompts(agent) {
  if (agent.id === CHIEF_ID) return [
    'Who’s on my team and what can I delegate to each person?',
    'Spin up a strategist, critic, and pricing analyst in parallel to evaluate my idea',
    'Help me prioritize my week and decide what to delegate',
  ];
  const tools = Array.isArray(agent.tools) ? agent.tools : [];
  const prompts = [];
  if (tools.includes('sandbox')) {
    prompts.push('Inspect the workspace files and summarize the current state');
  }
  if (tools.includes('web_search')) {
    prompts.push('Research the latest best practices on a topic and cite primary sources');
  }
  if (tools.includes('memory')) {
    prompts.push('Review what you remember so far and suggest what we should tackle next');
  }
  if (prompts.length < 3) {
    prompts.push(`Introduce how you work as ${agent.persona_role || 'my coworker'} and what you need from me`);
  }
  if (prompts.length < 3) {
    prompts.push('Break down a complex goal into clear milestones and risks');
  }
  return prompts.slice(0, 3);
}

// A media-producing tool (generate_image/generate_speech) returns { url, mime }.
// Only treat same-origin artifact URLs as media. The component fetches them
// with an auth header and gives the element an in-memory Blob URL.
function mediaSrc(result) {
  const url = result?.url;
  const mime = result?.mime || '';
  if (!url || typeof url !== 'string' || !url.startsWith('/api/artifacts/')) return null;
  if (!/^(image|audio|video)\//.test(mime)) return null;
  return { url, mime };
}

// ── Copy button ───────────────────────────────────────────────────────────────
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

// ── Tool call helpers ─────────────────────────────────────────────────────────
function parseMcpToolName(name, serverName) {
  if (serverName) return { displayName: name.includes('__') ? name.split('__').slice(1).join('__') : name, mcpServer: serverName };
  if (name.includes('__')) {
    const idx = name.indexOf('__');
    return { displayName: name.slice(idx + 2), mcpServer: null };
  }
  return { displayName: name, mcpServer: null };
}

function formatToolResult(result) {
  if (result && typeof result === 'object' && typeof result.result === 'string') {
    return result.result;
  }
  return JSON.stringify(result, null, 2);
}

function assignmentLabel(name, args, result) {
  switch (name) {
    case 'list_team': return 'Team roster';
    case 'list_models': return 'Available models';
    case 'list_group_chats': return 'Group chats';
    case 'get_coworker': return result?.coworker?.name || args?.coworker || 'Coworker details';
    case 'delegate_task': return result?.name || args?.coworker || 'Coworker';
    case 'spawn_specialist': return result?.name || args?.role || 'Coworker';
    case 'run_parallel': return `Parallel team (${result?.results?.length || args?.assignments?.length || 0})`;
    case 'hire_coworker': return (result?.hired ? 'Hired ' : 'Hire ') + (result?.name || args?.name || 'coworker');
    case 'update_coworker': return (result?.updated ? 'Updated ' : 'Update ') + (result?.name || args?.coworker || 'coworker');
    case 'delete_coworker': return (result?.deleted ? 'Deleted ' : 'Delete ') + (result?.name || args?.coworker || 'coworker');
    case 'delete_group_chat': return (result?.deleted ? 'Deleted room ' : 'Delete room ') + (result?.name || args?.room || '');
    default: return null;
  }
}

function RoomCreatedCard({ args, result, pending = false }) {
  const inRouter = useInRouterContext();
  const roomName = result?.name || args?.name || 'Group chat';
  const topic = result?.topic || args?.topic || '';
  const members = Array.isArray(result?.members) ? result.members : [];
  const roomUrl = result?.room_id ? `/room/${result.room_id}` : (result?.url || null);
  const openBtnClass = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs font-medium transition-colors shrink-0';

  return (
    <div className="mt-1.5 rounded-xl border border-[var(--hive-border)] bg-[var(--hive-surface)] px-3 py-2.5 text-xs space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {pending
            ? <Loader size={13} className="text-blue-400 animate-spin shrink-0" />
            : result?.error
              ? <AlertTriangle size={13} className="text-amber-400 shrink-0" />
              : <Hash size={13} className="text-emerald-400 shrink-0" />}
          <span className="font-medium text-gray-100 truncate">{roomName}</span>
          {!pending && !result?.error && (
            <span className="text-[11px] text-emerald-400/90 shrink-0">Group chat ready</span>
          )}
        </div>
        {!pending && !result?.error && roomUrl && (
          inRouter
            ? <Link to={roomUrl} className={openBtnClass}>Open room <ArrowUpRight size={12} /></Link>
            : <a href={roomUrl} className={openBtnClass}>Open room <ArrowUpRight size={12} /></a>
        )}
      </div>
      {topic && <p className="text-gray-400">{topic}</p>}
      {result?.error && <p className="text-red-400">{result.error}</p>}
      {members.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {members.map(m => (
            <span
              key={m.id || m.name}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--hive-bg)] border border-[var(--hive-border)] text-[11px] text-gray-300"
            >
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: m.avatar_color || '#d97706' }} />
              {m.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// A stopped turn has no collective tool_result. Keep any individual answers
// already received, and distinguish cancelled assignments from failures.
function stoppedTool(tool, index, workers) {
  if (tool.status !== 'pending' || !isWorkerTool(tool.name)) return tool;
  const parent = tool.id || `parallel-${index + 1}`;
  const results = workers.filter(w => w.parentCallId === parent || w.jobId === parent)
    .map(({ name, task, status, response, error, durationMs, model, created }) => ({
      name, task, response, error, durationMs, model, created,
      status: status === 'running' ? 'stopped' : status,
    }));
  const result = tool.name === 'run_parallel' ? { results } : results[0] || { status: 'stopped' };
  return { ...tool, status: 'stopped', result };
}

function AssignmentCard({ name, args, result, pending = false, durationMs = null }) {
  const brief = args?.task || args?.instructions;
  const roster = result?.coworkers?.map(a => [a.name, a.role, a.model].filter(Boolean).join(' · ')).join('\n');
  const modelList = result?.models?.map(m => m.id).join(', ');
  const roomList = result?.rooms?.map(r => `#${r.name}${r.members?.length ? ` (${r.members.map(m => m.name).join(', ')})` : ''}`).join('\n');
  const coworkerSummary = result?.coworker
    ? [result.coworker.role, result.coworker.model, result.coworker.tools?.join(', ')].filter(Boolean).join(' · ')
    : null;
  const changeSummary = result?.updated
    ? [result.role, result.model, result.tools?.length ? `tools: ${result.tools.join(', ')}` : null].filter(Boolean).join(' · ')
    : result?.deleted
      ? 'Removed'
      : null;
  const detail = result?.error || result?.response || roster || modelList || roomList || coworkerSummary || changeSummary
    || (result?.coworkers ? 'No coworkers yet.' : result?.rooms ? 'No group chats yet.' : result?.role);
  return (
    <details className="mt-1.5 rounded-xl border border-[var(--hive-border)] bg-[var(--hive-surface)] text-xs">
      <summary className="flex items-center gap-2 px-3 py-2.5 cursor-pointer">
        {pending ? <Loader size={13} className="text-blue-400 animate-spin shrink-0" />
          : result?.status === 'stopped' ? <Square size={13} className="text-gray-400 shrink-0" />
          : result?.error || result == null ? <AlertTriangle size={13} className="text-amber-400 shrink-0" />
            : <CheckCircle size={13} className="text-emerald-400 shrink-0" />}
        <span className="font-medium text-gray-200 truncate">{assignmentLabel(name, args, result)}</span>
        <span className="text-gray-500 truncate flex-1">{result?.status === 'stopped' ? 'Stopped' : brief}</span>
        {durationMs != null && !pending && (
          <span className="text-[11px] font-mono text-gray-500 shrink-0">{formatDuration(durationMs)}</span>
        )}
        <ChevronDown size={12} className="text-gray-500 shrink-0" />
      </summary>
      <div className="border-t border-[var(--hive-border)] p-3 space-y-2 whitespace-pre-wrap break-words max-h-72 overflow-auto">
        {brief && <p className="text-gray-400">{brief}</p>}
        <p className={result?.error ? 'text-red-400' : 'text-gray-200'}>
          {pending ? 'Working…' : result?.status === 'stopped' ? 'Stopped' : detail || (typeof result === 'string' ? result : 'No result recorded.')}
        </p>
      </div>
    </details>
  );
}

function ToolCallCard({ name, args, result, serverName, durationMs }) {
  const [open, setOpen] = useState(false);
  const hasError = result?.error;
  const { displayName, mcpServer } = parseMcpToolName(name, serverName);
  const media = mediaSrc(result);
  const mediaUrl = useAuthenticatedUrl(media?.url);
  if (name === 'run_parallel') {
    return <ParallelResultGroup args={args} result={result} />;
  }
  if (name === 'create_group_chat' || name === 'update_group_chat') {
    return <RoomCreatedCard args={args} result={result} />;
  }
  if (assignmentLabel(name, args, result)) {
    return <AssignmentCard name={name} args={args} result={result} durationMs={durationMs} />;
  }
  return (
    <div className="border border-[var(--hive-border)] rounded-xl overflow-hidden text-xs mt-1.5 bg-[var(--hive-surface)]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-[var(--hive-surface-hover)] text-gray-400 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {hasError ? <XCircle size={12} className="text-red-400 flex-shrink-0" /> : <CheckCircle size={12} className="text-emerald-400 flex-shrink-0" />}
          {mcpServer && (
            <span className="text-purple-400 bg-purple-500/10 border border-purple-500/20 rounded px-1.5 py-0.5 text-[11px] font-medium flex-shrink-0">{mcpServer}</span>
          )}
          <span className="font-mono text-gray-300 truncate">{displayName}</span>
        </div>
        {open ? <ChevronUp size={12} className="flex-shrink-0" /> : <ChevronDown size={12} className="flex-shrink-0" />}
      </button>
      {media && (
        <div className="bg-[var(--hive-bg)] px-3 py-2 border-t border-[var(--hive-border)]">
          {media.mime.startsWith('image/') ? (
            <img src={mediaUrl} alt={result.artifact || 'generated image'} className="max-w-full rounded-lg" />
          ) : media.mime.startsWith('audio/') ? (
            <audio controls src={mediaUrl} className="w-full" />
          ) : (
            <video controls src={mediaUrl} className="max-w-full rounded-lg" />
          )}
          <button
            type="button"
            onClick={() => downloadAuthenticated(`${result.url}?download=1`, result.artifact)}
            className="mt-1 inline-block text-blue-300 hover:underline"
          >
            Download {result.artifact}
          </button>
        </div>
      )}
      {open && (
        <div className="bg-[var(--hive-bg)] px-3 py-2.5 space-y-2 border-t border-[var(--hive-border)]">
          {args && Object.keys(args).length > 0 && (
            <div>
              <p className="text-gray-500 mb-1">Arguments</p>
              <pre className="text-gray-300 font-mono text-xs overflow-auto max-h-32">{JSON.stringify(args, null, 2)}</pre>
            </div>
          )}
          <div>
            <p className="text-gray-500 mb-1">{hasError ? 'Error' : 'Result'}</p>
            <pre className={cn('font-mono text-xs overflow-auto max-h-40 whitespace-pre-wrap break-words', hasError ? 'text-red-400' : 'text-gray-300')}>
              {formatToolResult(result)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Live tool call (executing right now) ─────────────────────────────────────
function ActiveToolCall({ name, args, result, status, subAgent, serverName }) {
  const [open, setOpen] = useState(false);
  const { displayName, mcpServer } = parseMcpToolName(name, serverName);
  if (name === 'create_group_chat' || name === 'update_group_chat') {
    return <RoomCreatedCard args={args} result={result} pending={status === 'pending'} />;
  }
  if (assignmentLabel(name, args, result)) {
    return <AssignmentCard name={name} args={args} result={result} pending={status === 'pending'} />;
  }
  return (
    <div className={cn(
      'flex items-start gap-2 px-3 py-2 rounded-xl border text-xs mt-1',
      subAgent
        ? 'bg-purple-500/[0.06] border-purple-500/25 ml-4'
        : 'bg-[var(--hive-surface)] border-[var(--hive-border)]',
    )}>
      <div className="mt-0.5 flex-shrink-0">
        {status === 'pending' && <Loader size={12} className="text-blue-400 animate-spin" />}
        {status === 'done'    && <CheckCircle size={12} className="text-emerald-400" />}
        {status === 'error'   && <XCircle size={12} className="text-red-400" />}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-gray-300 flex items-center gap-1.5 min-w-0 flex-wrap">
            {subAgent && <span className="text-purple-400 mr-0.5">{subAgent} →</span>}
            {mcpServer && (
              <span className="text-purple-300 bg-purple-500/10 border border-purple-500/20 rounded px-1.5 py-0.5 font-medium not-font-mono">{mcpServer}</span>
            )}
            <span>
              {status === 'pending' && !mcpServer ? 'Calling ' : ''}
              <span className="text-blue-300">{displayName}</span>
            </span>
            {args?.agent_id && <span className="text-gray-500">→ {args.agent_id}</span>}
          </span>
          {result && (
            <button type="button" onClick={() => setOpen(!open)} className="text-gray-500 hover:text-gray-300 flex-shrink-0">
              {open ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            </button>
          )}
        </div>
        {open && result && (
          <pre className="mt-1.5 text-gray-400 font-mono overflow-auto max-h-32 whitespace-pre-wrap break-words">{formatToolResult(result)}</pre>
        )}
      </div>
    </div>
  );
}

// ── Message row (editorial flat assistant responses + sleek user pills) ───────
function MessageBubble({ msg, agentName, agentColor }) {
  const isUser = msg.role === 'user';

  if (isUser) {
    return (
      <div className="group flex justify-end">
        <div className="max-w-[80%] flex flex-col items-end gap-1">
          <div className="rounded-2xl rounded-br-sm px-4 py-2.5 text-sm bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] text-gray-100 leading-relaxed">
            <p className="whitespace-pre-wrap">{msg.content}</p>
          </div>
          {msg.timestamp && (
            <span className="text-[11px] text-gray-600 opacity-0 group-hover:opacity-100 transition-opacity px-1">
              {formatDate(msg.timestamp)}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Tool-only assistant turn (no prose text)
  if (!msg.content && msg.toolEvents?.length) {
    return (
      <div className="group flex gap-3 items-start">
        <div className="mt-0.5 flex-shrink-0">
          <AgentAvatar name={agentName} color={agentColor} size={28} />
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-1">
          {msg.toolEvents.map((te, i) => (
            <ToolCallCard key={i} name={te.name} args={te.args} result={te.result} serverName={te.serverName} durationMs={te.durationMs} />
          ))}
          {msg.truncated && (
            <div className="text-xs text-amber-500/80 flex items-center gap-1 mt-0.5">
              <span>⚠</span> Response cut off — increase Max Tokens in agent settings
            </div>
          )}
          {msg.timestamp && <span className="text-[11px] text-gray-600 mt-0.5">{formatDate(msg.timestamp)}</span>}
        </div>
      </div>
    );
  }

  // Editorial flat assistant response directly on the canvas
  return (
    <div className="group flex gap-3 items-start">
      <div className="mt-0.5 flex-shrink-0">
        <AgentAvatar name={agentName} color={agentColor} size={28} />
      </div>
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-gray-300">{agentName}</span>
          {msg.timestamp && <span className="text-[11px] text-gray-600">{formatDate(msg.timestamp)}</span>}
          <CopyButton text={msg.content || ''} />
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

        {msg.content ? (
          <div className="text-[14.5px] text-gray-100 leading-relaxed">
            <MarkdownContent>{msg.content}</MarkdownContent>
          </div>
        ) : (!msg.toolEvents?.length && (msg.thinking || msg.truncated)) ? (
          <div className="text-xs text-amber-400/90 flex items-center gap-1.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2">
            <AlertTriangle size={12} className="flex-shrink-0" />
            <span>The model finished its token budget while reasoning without writing a reply. Try sending again, toggling Thinking off, or increasing Max Tokens.</span>
          </div>
        ) : null}

        {msg.truncated && (
          <div className="text-xs text-amber-500/80 flex items-center gap-1 mt-0.5">
            <span>⚠</span> Response cut off — increase Max Tokens in agent settings
          </div>
        )}

        {msg.toolEvents?.map((te, i) => (
          <ToolCallCard key={i} name={te.name} args={te.args} result={te.result} serverName={te.serverName} durationMs={te.durationMs} />
        ))}
      </div>
    </div>
  );
}

// ── Live thinking & activity drawer ───────────────────────────────────────────
function LiveThinkingPanel({
  agentName,
  agentColor,
  model,
  thinking,
  hasAnswer,
  elapsedMs,
  thinkingDurationMs,
  liveTools,
  liveWorkers,
  compactedInfo,
  thinkingEnabled,
}) {
  const [expanded, setExpanded] = useState(true);
  const [tall, setTall] = useState(false);
  const scrollRef = useRef(null);

  useEffect(() => {
    if (expanded && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [thinking, expanded]);

  const activeWorkers = (liveWorkers || []).filter(w => w.status === 'running');
  const pendingTool = [...(liveTools || [])].reverse().find(t => t.status === 'pending');
  const lastFinishedTool = !pendingTool && liveTools?.length ? liveTools[liveTools.length - 1] : null;
  const activeThinking = !hasAnswer;

  let statusLabel;
  if (hasAnswer) {
    statusLabel = thinkingDurationMs
      ? `Thought for ${formatElapsed(thinkingDurationMs)}`
      : 'Reasoning';
  } else if (activeWorkers.length > 1) {
    statusLabel = `${activeWorkers.length} agents working in parallel…`;
  } else if (activeWorkers.length === 1) {
    statusLabel = `${activeWorkers[0].name} is working…`;
  } else if (pendingTool) {
    const { displayName } = parseMcpToolName(pendingTool.name, pendingTool.serverName);
    statusLabel = assignmentLabel(pendingTool.name, pendingTool.args)
      ? 'Coordinating your team…' : `Running ${displayName}…`;
  } else if (thinking) {
    statusLabel = 'Thinking…';
  } else if (liveWorkers?.length > 0) {
    statusLabel = 'Synthesizing team results…';
  } else if (lastFinishedTool) {
    const { displayName } = parseMcpToolName(lastFinishedTool.name, lastFinishedTool.serverName);
    statusLabel = `Analyzing ${displayName} result…`;
  } else if (thinkingEnabled) {
    statusLabel = model ? `Thinking with ${shortModelName(model)}…` : 'Thinking…';
  } else {
    statusLabel = model ? `Waiting for ${shortModelName(model)}…` : 'Working…';
  }

  return (
    <div className="flex gap-3 items-start">
      <div className="mt-0.5 flex-shrink-0">
        <AgentAvatar name={agentName} color={agentColor} size={28} />
      </div>
      <div className="flex-1 min-w-0 rounded-xl border border-purple-500/25 bg-purple-500/[0.06] overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-3.5 py-2">
          <button
            type="button"
            onClick={() => thinking && setExpanded(v => !v)}
            className={cn('flex items-center gap-2 text-xs font-medium min-w-0', thinking ? 'cursor-pointer' : 'cursor-default')}
          >
            {(pendingTool || activeWorkers.length > 0) ? (
              <Loader size={13} className="text-blue-400 animate-spin flex-shrink-0" />
            ) : (
              <Brain size={13} className={cn('text-purple-400 flex-shrink-0', activeThinking && 'animate-pulse')} />
            )}
            <span className="text-purple-200 truncate">{statusLabel}</span>
            {activeThinking && (
              <span className="text-[11px] font-mono text-purple-300/70 flex-shrink-0">
                {formatElapsed(elapsedMs)}
              </span>
            )}
            {compactedInfo && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 flex-shrink-0">
                Context compacted
              </span>
            )}
          </button>
          {thinking && (
            <div className="flex items-center gap-1 flex-shrink-0">
              {expanded && thinking.length > 400 && (
                <button
                  type="button"
                  onClick={() => setTall(v => !v)}
                  className="text-[11px] text-purple-300/70 hover:text-purple-200 px-1.5 py-0.5 rounded hover:bg-purple-900/30 transition-colors"
                >
                  {tall ? 'Compact' : 'Expand'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpanded(v => !v)}
                aria-label={expanded ? 'Collapse reasoning' : 'Expand reasoning'}
                className="p-0.5 text-purple-300/70 hover:text-purple-200 rounded hover:bg-purple-900/30 transition-colors"
              >
                {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            </div>
          )}
        </div>
        {thinking && expanded && (
          <div
            ref={scrollRef}
            className={cn(
              'px-3.5 pb-3 pt-1.5 border-t border-purple-500/15 overflow-y-auto transition-all',
              tall ? 'max-h-[30rem]' : 'max-h-64',
            )}
          >
            <p className="border-l-2 border-purple-500/40 pl-2.5 text-xs text-gray-300/90 leading-relaxed whitespace-pre-wrap">
              {thinking}
              {activeThinking && <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-purple-400/80 animate-pulse" />}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main ChatWindow ───────────────────────────────────────────────────────────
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

function buildMessageContent(text, attachments) {
  if (!attachments.length) return text;
  const parts = [];
  if (text) parts.push({ type: 'text', text });
  for (const att of attachments) {
    if (att.type === 'image') {
      parts.push({ type: 'image_url', image_url: { url: att.dataUrl } });
    } else {
      parts.push({ type: 'text', text: `\n\n[Attached file: ${att.name}]\n${att.content}` });
    }
  }
  return parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts;
}

export function ChatWindow({
  agent,
  initialMessages,
  initialSessionId,
  lockToSession = false,
  initialPrompt,
  onInitialPromptConsumed,
  onSessionSaved,
  onMessagesChange,
}) {
  const [messages, setMessages]           = useState(initialMessages || []);
  const [input, setInput]                 = useState('');
  const [phase, setPhase]                 = useState('idle');
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [liveTools, setLiveTools]         = useState([]);
  const [liveWorkers, setLiveWorkers]     = useState([]);
  const [sessionId, setSessionId]         = useState(initialSessionId || null);
  const [attachments, setAttachments]     = useState([]);
  const [dragOver, setDragOver]           = useState(false);
  const [stats, setStats]                 = useState(null);
  const [ollamaDown, setOllamaDown]       = useState(false);
  const [sessionSaveError, setSessionSaveError] = useState(null);
  const [showThinking, setShowThinking]   = useState(() => Boolean(agent.reasoning) || isReasoningCapableModel(agent.model));
  const [elapsedMs, setElapsedMs]         = useState(0);
  const [nowMs, setNowMs]                 = useState(() => Date.now());
  const [thinkingDurationMs, setThinkingDurationMs] = useState(null);
  const [compactedInfo, setCompactedInfo] = useState(null);

  const bottomRef  = useRef(null);
  const inputRef   = useRef(null);
  const fileInputRef = useRef(null);
  const turnStartRef = useRef(null);
  const consumedInitialRef = useRef(null);
  const attachedRef = useRef(false);
  const pendingReconnectRef = useRef(false);
  const onMessagesChangeRef = useRef(onMessagesChange);
  const { connect, disconnect, wsRef } = useWebSocket(agent.id);
  const activeChat = useActivityStore(s => s.chats[agent.id]);

  useEffect(() => { onMessagesChangeRef.current = onMessagesChange; }, [onMessagesChange]);

  // Reset only when switching coworkers or loading a different saved session —
  // editing the coworker's model or reasoning mid-chat must NOT wipe the live thread.
  useEffect(() => {
    setMessages(initialMessages || []);
    setSessionId(initialSessionId || null);
    setStreamingText('');
    setStreamingThinking('');
    setLiveTools([]);
    setLiveWorkers([]);
    setPhase('idle');
    setSessionSaveError(null);
    setElapsedMs(0);
    setThinkingDurationMs(null);
    setCompactedInfo(null);
    attachedRef.current = false;
    pendingReconnectRef.current = false;
  }, [agent.id, initialMessages, initialSessionId]);

  useEffect(() => {
    setShowThinking(Boolean(agent.reasoning) || isReasoningCapableModel(agent.model));
  }, [agent.id, agent.model, agent.reasoning]);

  useEffect(() => {
    if (phase === 'idle') return undefined;
    if (!turnStartRef.current) turnStartRef.current = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (turnStartRef.current) setElapsedMs(now - turnStartRef.current);
    }, 100);
    return () => clearInterval(timer);
  }, [phase]);

  const liveToolsRef = useRef([]);
  const liveWorkersRef = useRef([]);

  useEffect(() => {
    liveToolsRef.current = liveTools;
  }, [liveTools]);

  useEffect(() => {
    liveWorkersRef.current = liveWorkers;
  }, [liveWorkers]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, streamingThinking, liveTools, liveWorkers]);

  useEffect(() => {
    onMessagesChangeRef.current?.(messages);
  }, [messages]);

  const commitStreamingText = useCallback((text, tools, truncated = false, thinking = '', durationMs = null) => {
    if (!text && !tools?.length && !thinking && !truncated) return;
    const workerByCallId = new Map();
    for (const w of liveWorkersRef.current) {
      if (w.jobId) workerByCallId.set(w.jobId, w);
    }
    const enrichedTools = tools?.length
      ? tools.map(t => {
          const w = t.id ? workerByCallId.get(t.id) : null;
          return w?.durationMs != null ? { ...t, durationMs: w.durationMs } : t;
        })
      : undefined;
    setMessages(prev => [...prev, {
      role: 'assistant',
      content: text,
      toolEvents: enrichedTools,
      ...(thinking ? { thinking } : {}),
      ...(thinking && durationMs ? { thinkingDurationMs: durationMs } : {}),
      truncated,
      timestamp: Date.now(),
    }]);
    setStreamingText('');
    setStreamingThinking('');
    setLiveTools([]);
    setLiveWorkers([]);
    setElapsedMs(0);
    setThinkingDurationMs(null);
    setCompactedInfo(null);
    turnStartRef.current = null;
    liveToolsRef.current = [];
    liveWorkersRef.current = [];
  }, []);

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

  const bindRunSocket = useCallback((ws, { startFrame, initialSession = null }) => {
    let currentText = '';
    let currentTools = [];
    let currentThinking = '';
    let capturedThinkingMs = null;
    let priorText = '';
    let finished = false;

    const updateWorkers = (updater) => {
      const next = updater(liveWorkersRef.current);
      liveWorkersRef.current = next;
      setLiveWorkers(next);
    };

    const upsertWorker = (jobId, seed) => {
      updateWorkers(prev => {
        const idx = prev.findIndex(w => w.jobId === jobId);
        if (idx === -1) {
          return [...prev, {
            jobId,
            parentCallId: null,
            workerId: null,
            agentId: null,
            name: 'Coworker',
            role: '',
            avatarColor: '#d97706',
            model: '',
            task: '',
            temporary: false,
            created: false,
            status: 'running',
            phase: 'starting',
            currentTool: null,
            currentToolArgs: null,
            subTools: [],
            streamThinking: '',
            streamText: '',
            response: null,
            error: null,
            startedAt: Date.now(),
            finishedAt: null,
            durationMs: null,
            ...seed,
          }];
        }
        const next = [...prev];
        next[idx] = { ...next[idx], ...seed };
        return next;
      });
    };

    const finalize = () => {
      finished = true;
      attachedRef.current = false;
      pendingReconnectRef.current = false;
      const finalText = [priorText, currentText].filter(Boolean).join('\n\n');
      const finalThinkingMs = capturedThinkingMs ?? (turnStartRef.current ? Date.now() - turnStartRef.current : null);
      commitStreamingText(finalText, currentTools, false, currentThinking, finalThinkingMs);
      setPhase('idle');
      disconnect();
    };

    const sendFrame = () => {
      if (ws.readyState === WebSocket.OPEN) ws.send(startFrame);
    };
    if (ws.readyState === WebSocket.OPEN) sendFrame();
    else ws.onopen = sendFrame;

    ws.onmessage = (e) => {
      let data;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }

      if (data.type === 'run_snapshot') {
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages(data.messages);
        }
        if (data.sessionId) setSessionId(data.sessionId);
        priorText = data.priorText || '';
        currentText = data.currentText || '';
        currentThinking = data.streamingThinking || '';
        capturedThinkingMs = data.thinkingDurationMs ?? null;
        currentTools = Array.isArray(data.liveTools) ? [...data.liveTools] : [];
        const workers = Array.isArray(data.liveWorkers) ? [...data.liveWorkers] : [];
        liveToolsRef.current = currentTools;
        liveWorkersRef.current = workers;
        setLiveTools(currentTools);
        setLiveWorkers(workers);
        setStreamingText(data.streamingText || '');
        setStreamingThinking(currentThinking);
        setThinkingDurationMs(capturedThinkingMs);
        setCompactedInfo(data.compactedInfo || null);
        if (data.stats) setStats(data.stats);
        setSessionSaveError(data.sessionSaveError || null);
        const startedAt = data.startedAt || Date.now();
        turnStartRef.current = startedAt;
        const now = Date.now();
        setNowMs(now);
        setElapsedMs(Math.max(0, now - startedAt));
        setPhase(data.phase || 'streaming');
        if (
          workers.some(w => w.created)
          || currentTools.some(t =>
            ((t.name === 'create_group_chat' || t.name === 'update_group_chat') && t.result?.new_coworkers?.length)
            || (t.name === 'hire_coworker' && t.result?.hired)
            || (t.name === 'update_coworker' && t.result?.updated)
            || (t.name === 'delete_coworker' && t.result?.deleted),
          )
        ) {
          useAgentStore.getState().fetchAgents();
        }
        if (currentTools.some(t =>
          (t.name === 'create_group_chat' && t.result?.created)
          || (t.name === 'update_group_chat' && t.result?.updated)
          || (t.name === 'delete_group_chat' && t.result?.deleted),
        )) {
          useRoomStore.getState().fetchRooms();
        }
        return;
      }

      if (data.type === 'run_idle') {
        finished = true;
        attachedRef.current = false;
        pendingReconnectRef.current = false;
        setPhase('idle');
        disconnect();
        if (data.sessionId && (!initialSession || data.sessionId === initialSession)) {
          api.getSession(agent.id, data.sessionId)
            .then(sess => {
              if (!sess?.messages || attachedRef.current) return;
              setMessages(sess.messages.map(m => ({ ...m, timestamp: m.timestamp || Date.now() })));
              setSessionId(data.sessionId);
              onSessionSaved?.(data.sessionId);
            })
            .catch(() => {});
        }
        return;
      }

      if (data.type === 'run_other_session') {
        finished = true;
        attachedRef.current = false;
        pendingReconnectRef.current = false;
        setPhase('idle');
        disconnect();
        return;
      }

      if (data.type === 'chunk') {
        if (data.kind === 'thinking') {
          currentThinking += data.content;
          setStreamingThinking(currentThinking);
          setPhase('streaming');
          return;
        }
        if (capturedThinkingMs == null && turnStartRef.current) {
          capturedThinkingMs = Date.now() - turnStartRef.current;
          setThinkingDurationMs(capturedThinkingMs);
        }
        currentText += data.content;
        const display = priorText ? priorText + '\n\n' + currentText : currentText;
        setStreamingText(display);
        setPhase('streaming');

      } else if (data.type === 'done_partial') {
        if (currentText) {
          priorText = priorText ? priorText + '\n\n' + currentText : currentText;
          setStreamingText(priorText);
        }
        currentText = '';
        setPhase('tools');

      } else if (data.type === 'tool_call') {
        const entry = { id: data.id ?? null, name: data.name, args: data.args, result: null, status: 'pending', serverName: data.serverName ?? null };
        currentTools = [...liveToolsRef.current, entry];
        setLiveTools(currentTools);
        liveToolsRef.current = currentTools;

        if (data.name === 'delegate_task' || data.name === 'spawn_specialist') {
          const jobId = data.id || `${data.name}-${currentTools.length}`;
          if (!liveWorkersRef.current.some(w => w.jobId === jobId)) {
            upsertWorker(jobId, {
              parentCallId: data.id ?? null,
              name: data.args?.coworker || data.args?.role || 'Coworker',
              role: data.args?.role || '',
              task: data.args?.task || '',
              temporary: false,
            });
          }
        } else if (data.name === 'run_parallel' && Array.isArray(data.args?.assignments)) {
          const parentId = data.id || `parallel-${currentTools.length}`;
          data.args.assignments.forEach((spec, idx) => {
            const jobId = `${parentId}:${idx}`;
            if (!liveWorkersRef.current.some(w => w.jobId === jobId)) {
              upsertWorker(jobId, {
                parentCallId: parentId,
                name: spec?.coworker || spec?.role || spec?.name || `Worker ${idx + 1}`,
                role: spec?.role || spec?.name || '',
                task: spec?.task || '',
                temporary: false,
              });
            }
          });
        }

      } else if (data.type === 'worker_start') {
        if (data.created) {
          useAgentStore.getState().fetchAgents();
        }
        if (data.jobId) {
          upsertWorker(data.jobId, {
            parentCallId: data.parentCallId ?? null,
            workerId: data.workerId ?? null,
            agentId: data.agentId ?? null,
            name: data.name || 'Coworker',
            role: data.role || '',
            avatarColor: data.avatarColor || '#d97706',
            model: data.model || '',
            task: data.task || '',
            temporary: false,
            created: Boolean(data.created),
            status: 'running',
            phase: 'starting',
            startedAt: data.startedAt || Date.now(),
          });
        }

      } else if (data.type === 'token') {
        if (data.delta) {
          updateWorkers(prev => {
            let idx = data.jobId ? prev.findIndex(w => w.jobId === data.jobId) : -1;
            if (idx === -1 && data.subAgent) {
              const runningMatches = prev.reduce((acc, w, i) => (w.status === 'running' && w.name === data.subAgent ? [...acc, i] : acc), []);
              if (runningMatches.length === 1) idx = runningMatches[0];
            }
            if (idx === -1) return prev;
            const next = [...prev];
            const target = next[idx];
            if (data.kind === 'thinking') {
              next[idx] = { ...target, streamThinking: target.streamThinking + data.delta, phase: 'thinking' };
            } else {
              next[idx] = { ...target, streamText: target.streamText + data.delta, phase: 'writing' };
            }
            return next;
          });
        }

      } else if (data.type === 'worker_done') {
        if (data.jobId) {
          updateWorkers(prev => prev.map(w => {
            if (w.jobId !== data.jobId) return w;
            const nextStatus = data.status || (data.error ? 'error' : 'done');
            return {
              ...w,
              status: nextStatus,
              phase: nextStatus,
              currentTool: null,
              currentToolArgs: null,
              durationMs: data.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
              finishedAt: Date.now(),
              ...(data.response != null ? { response: data.response } : {}),
              ...(data.error != null ? { error: data.error } : {}),
            };
          }));
        }

      } else if (data.type === 'tool_result') {
        if (
          (data.name === 'hire_coworker' && data.result?.hired)
          || (data.name === 'update_coworker' && data.result?.updated)
          || (data.name === 'delete_coworker' && data.result?.deleted)
          || (data.name === 'run_parallel' && Array.isArray(data.result?.results) && data.result.results.some(r => r.created))
          || ((data.name === 'create_group_chat' || data.name === 'update_group_chat') && Array.isArray(data.result?.new_coworkers) && data.result.new_coworkers.length > 0)
        ) {
          useAgentStore.getState().fetchAgents();
        }
        if (
          (data.name === 'create_group_chat' && data.result?.created)
          || (data.name === 'update_group_chat' && data.result?.updated)
          || (data.name === 'delete_group_chat' && data.result?.deleted)
        ) {
          useRoomStore.getState().fetchRooms();
        }
        let matched = false;
        currentTools = liveToolsRef.current.map(t => {
          if (matched || t.status !== 'pending' || t.subAgent) return t;
          const isMatch = data.id != null ? t.id === data.id : t.name === data.name;
          if (!isMatch) return t;
          matched = true;
          return { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' };
        });
        setLiveTools(currentTools);
        liveToolsRef.current = currentTools;

        if (data.name === 'delegate_task' || data.name === 'spawn_specialist') {
          updateWorkers(prev => prev.map(w => {
            const match = data.id != null ? (w.jobId === data.id || w.parentCallId === data.id) : false;
            if (!match || w.status !== 'running') return w;
            const isErr = Boolean(data.result?.error);
            return {
              ...w,
              name: data.result?.name || w.name,
              status: isErr ? 'error' : 'done',
              phase: isErr ? 'error' : 'done',
              currentTool: null,
              currentToolArgs: null,
              durationMs: w.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
              finishedAt: Date.now(),
              ...(data.result?.response != null ? { response: data.result.response } : {}),
              ...(data.result?.error != null ? { error: data.result.error } : {}),
            };
          }));
        } else if (data.name === 'run_parallel' && Array.isArray(data.result?.results)) {
          const byJob = new Map();
          data.result.results.forEach((r, idx) => {
            const key = r.jobId || (data.id ? `${data.id}:${idx}` : null);
            if (key) byJob.set(key, r);
          });
          updateWorkers(prev => prev.map(w => {
            const r = byJob.get(w.jobId);
            if (!r || w.status !== 'running') return w;
            const isErr = Boolean(r.error) || r.status === 'error';
            return {
              ...w,
              name: r.name || w.name,
              status: isErr ? 'error' : 'done',
              phase: isErr ? 'error' : 'done',
              currentTool: null,
              currentToolArgs: null,
              durationMs: r.durationMs ?? w.durationMs ?? (w.startedAt ? Date.now() - w.startedAt : null),
              finishedAt: Date.now(),
              ...(r.response != null ? { response: r.response } : {}),
              ...(r.error != null ? { error: r.error } : {}),
            };
          }));
        }

      } else if (data.type === 'sub_tool_call') {
        if (data.jobId && liveWorkersRef.current.some(w => w.jobId === data.jobId)) {
          updateWorkers(prev => prev.map(w => {
            if (w.jobId !== data.jobId) return w;
            return {
              ...w,
              phase: 'tool',
              currentTool: data.name,
              currentToolArgs: data.args || null,
              subTools: [...w.subTools, { id: data.id ?? null, name: data.name, args: data.args, result: null, status: 'pending' }],
            };
          }));
          return;
        }
        const entry = { name: data.name, args: data.args, result: null, status: 'pending', subAgent: data.subAgent };
        currentTools = [...liveToolsRef.current, entry];
        setLiveTools(currentTools);
        liveToolsRef.current = currentTools;

      } else if (data.type === 'sub_tool_result') {
        if (data.jobId && liveWorkersRef.current.some(w => w.jobId === data.jobId)) {
          updateWorkers(prev => prev.map(w => {
            if (w.jobId !== data.jobId) return w;
            let resolvedOne = false;
            const subTools = w.subTools.map(st => {
              if (resolvedOne || st.status !== 'pending') return st;
              const match = data.id != null ? st.id === data.id : st.name === data.name;
              if (!match) return st;
              resolvedOne = true;
              return { ...st, result: data.result, status: data.result?.error ? 'error' : 'done' };
            });
            const stillPending = [...subTools].reverse().find(st => st.status === 'pending');
            return {
              ...w,
              subTools,
              phase: stillPending ? 'tool' : (w.status === 'running' ? 'thinking' : w.phase),
              currentTool: stillPending?.name || null,
              currentToolArgs: stillPending?.args || null,
            };
          }));
          return;
        }
        currentTools = liveToolsRef.current.map(t =>
          t.name === data.name && t.status === 'pending' && t.subAgent === data.subAgent
            ? { ...t, result: data.result, status: data.result?.error ? 'error' : 'done' }
            : t,
        );
        setLiveTools(currentTools);
        liveToolsRef.current = currentTools;

      } else if (data.type === 'context_compacted') {
        setCompactedInfo(data);

      } else if (data.type === 'stats') {
        setStats({ tps: data.tps, output_tokens: data.output_tokens, input_tokens: data.input_tokens });

      } else if (data.type === 'session_save_error') {
        const msg = data.message || 'Response generated, but Hive could not save it to chat history.';
        setSessionSaveError(msg);
        toast.error(msg);

      } else if (data.type === 'done') {
        setOllamaDown(false);
        finished = true;
        attachedRef.current = false;
        pendingReconnectRef.current = false;
        const finalText = [priorText, currentText].filter(Boolean).join('\n\n');
        const finalThinkingMs = capturedThinkingMs ?? (turnStartRef.current ? Date.now() - turnStartRef.current : null);
        commitStreamingText(finalText, currentTools, data.truncated, currentThinking, finalThinkingMs);
        if (data.sessionId) {
          setSessionId(data.sessionId);
          onSessionSaved?.(data.sessionId);
        }
        setPhase('idle');
        disconnect();

      } else if (data.type === 'stopped') {
        currentTools = currentTools.map((tool, i) => stoppedTool(tool, i, liveWorkersRef.current));
        if (data.sessionId) {
          setSessionId(data.sessionId);
          onSessionSaved?.(data.sessionId);
        }
        finalize();

      } else if (data.type === 'error') {
        const msg = data.message || '';
        if (msg.includes('Ollama') || msg.includes('fetch') || msg.includes('ECONNREFUSED')) {
          setOllamaDown(true);
        }
        toast.error(msg || 'Error during generation');
        finalize();
      }
    };

    ws.onerror = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setOllamaDown(true);
      toast.error('Connection failed — is Ollama running?');
      finalize();
    };

    ws.onclose = () => {
      if (finished) return;
      // If the browser tab was backgrounded when the socket dropped, keep the
      // current UI intact and automatically re-attach once the tab is visible.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        pendingReconnectRef.current = true;
        attachedRef.current = false;
        return;
      }
      toast.error('Connection to Hive closed unexpectedly');
      finalize();
    };
  }, [agent.id, commitStreamingText, disconnect, onSessionSaved]);

  const attachToActiveRun = useCallback(() => {
    if (attachedRef.current) return;
    attachedRef.current = true;
    const ws = connect();
    const attachFrame = JSON.stringify({
      type: 'attach',
      ...(lockToSession && sessionId ? { sessionId } : {}),
    });
    bindRunSocket(ws, { startFrame: attachFrame, initialSession: sessionId });
  }, [connect, lockToSession, sessionId, bindRunSocket]);

  // Automatically re-attach when returning to an agent that has a background run in progress.
  useEffect(() => {
    if (phase !== 'idle' || initialPrompt || attachedRef.current || !activeChat) return;
    if (lockToSession && sessionId !== activeChat) return;
    attachToActiveRun();
  }, [agent.id, phase, initialPrompt, activeChat, lockToSession, sessionId, attachToActiveRun]);

  // Re-attach cleanly when returning to a browser tab whose socket dropped while hidden.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (pendingReconnectRef.current) {
        pendingReconnectRef.current = false;
        disconnect();
        attachToActiveRun();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [disconnect, attachToActiveRun]);

  const sendPrompt = useCallback((rawText, promptAttachments = []) => {
    if (!chatSendState({ input: rawText, attachments: promptAttachments, agent, isActive: phase !== 'idle' }).canSend) {
      return;
    }

    if (activeChat) {
      toast.error('Wait for the current response to finish or stop it before sending another message.');
      return;
    }
    const trimmed = rawText.trim();
    const content = buildMessageContent(trimmed, promptAttachments);
    const displayContent = trimmed || promptAttachments.map(a => `[${a.name}]`).join(' ');
    const userMsg = { role: 'user', content: displayContent, timestamp: Date.now() };
    const history = [...messages, userMsg];
    setMessages(history);
    setInput('');
    if (inputRef.current) inputRef.current.style.height = 'auto';
    setAttachments([]);
    setPhase('streaming');
    setStreamingText('');
    setStreamingThinking('');
    setLiveTools([]);
    setLiveWorkers([]);
    setStats(null);
    setSessionSaveError(null);
    setElapsedMs(0);
    setNowMs(Date.now());
    setThinkingDurationMs(null);
    setCompactedInfo(null);
    turnStartRef.current = Date.now();
    liveToolsRef.current = [];
    liveWorkersRef.current = [];
    attachedRef.current = true;

    const ws = connect();
    const wireMessages = [
      ...history.slice(0, -1).map(m => ({ role: m.role, content: m.content })),
      { role: 'user', content },
    ];
    const startFrame = JSON.stringify({
      type: 'chat',
      model: agent.model,
      messages: wireMessages,
      sessionId: sessionId || undefined,
      reasoning: showThinking,
    });
    bindRunSocket(ws, { startFrame, initialSession: sessionId });
  }, [messages, phase, agent, sessionId, showThinking, connect, bindRunSocket, activeChat]);

  const handleSend = useCallback(() => {
    sendPrompt(input, attachments);
  }, [sendPrompt, input, attachments]);

  // Auto-send initialPrompt forwarded from the Home command bar (guarded against double-fire).
  useEffect(() => {
    if (!initialPrompt || !agent.model) return;
    if (consumedInitialRef.current === initialPrompt) return;
    // StrictMode tears down the first socket before it can open. Wait until
    // the mount survives cleanup before consuming the Home prompt.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      consumedInitialRef.current = initialPrompt;
      sendPrompt(initialPrompt, []);
      onInitialPromptConsumed?.();
    });
    return () => { cancelled = true; };
  }, [initialPrompt, agent.model, sendPrompt, onInitialPromptConsumed]);

  const handleStop = useCallback(() => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'stop' }));
  }, [wsRef]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && phase !== 'idle') handleStop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, handleStop]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
  };

  const isActive = phase !== 'idle';
  const starterPrompts = buildStarterPrompts(agent);

  return (
    <div
      className={cn('flex flex-col h-full bg-[var(--hive-bg)] transition-colors', dragOver && 'bg-blue-500/[0.03]')}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Centered editorial message column */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-3xl mx-auto w-full min-h-full flex flex-col gap-6">
          {messages.length === 0 && (
            <div className="flex-1 flex flex-col items-center justify-center py-8 gap-4 text-center px-2">
              <AgentAvatar name={agent.name} color={agent.avatar_color} size={56} />
              <div className="max-w-lg">
                <p className="text-xl font-semibold text-gray-100 tracking-tight">{agent.name}</p>
                {agent.persona_role && (
                  <p className="text-xs font-medium mt-0.5" style={{ color: agent.avatar_color }}>
                    {agent.persona_role}
                  </p>
                )}
                <p className="text-sm text-gray-400 mt-2 leading-relaxed">
                  {agent.personality || agent.description || 'Ready to chat'}
                </p>

                {Array.isArray(agent.skills) && agent.skills.length > 0 && (
                  <div className="flex flex-wrap justify-center gap-1.5 mt-3.5">
                    {agent.skills.slice(0, 5).map(skill => (
                      <span
                        key={skill}
                        className="px-2.5 py-0.5 text-xs rounded-full bg-teal-600/15 border border-teal-500/30 text-teal-300"
                      >
                        {skill}
                      </span>
                    ))}
                    {agent.skills.length > 5 && (
                      <span className="px-2 py-0.5 text-xs rounded-full bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] text-gray-400">
                        +{agent.skills.length - 5}
                      </span>
                    )}
                  </div>
                )}

                {agent.id === CHIEF_ID ? (
                  <p className="text-xs text-gray-500 mt-3">
                    Existing coworkers use their own models. New coworkers I spin up inherit mine and stay on your team.
                  </p>
                ) : agent.tools?.length > 0 && (
                  <p className="text-xs text-blue-400 mt-3 flex items-center justify-center gap-1.5">
                    <Wrench size={11} /> {agent.tools.length} tool group{agent.tools.length === 1 ? '' : 's'} enabled
                  </p>
                )}
              </div>

              {agent.model && (
                <div className="flex flex-wrap justify-center gap-2 max-w-xl mt-2">
                  {starterPrompts.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => sendPrompt(prompt, [])}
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

          {messages.map((msg, i) => (
            <MessageBubble key={i} msg={msg} agentName={agent.name} agentColor={agent.avatar_color} />
          ))}

          {/* Live thinking & activity drawer */}
          {(phase === 'streaming' || phase === 'tools') && (streamingThinking || !streamingText) && (
            <LiveThinkingPanel
              agentName={agent.name}
              agentColor={agent.avatar_color}
              model={agent.model}
              thinking={streamingThinking}
              hasAnswer={Boolean(streamingText)}
              elapsedMs={elapsedMs}
              thinkingDurationMs={thinkingDurationMs}
              liveTools={liveTools}
              liveWorkers={liveWorkers}
              compactedInfo={compactedInfo}
              thinkingEnabled={showThinking}
            />
          )}

          {/* Real-time parallel team activity board */}
          {(phase === 'streaming' || phase === 'tools') && liveWorkers.length > 0 && (
            <LiveTeamBoard workers={liveWorkers} now={nowMs} />
          )}

          {/* Non-worker live tool calls — stay visible across tool AND subsequent streaming rounds */}
          {(phase === 'streaming' || phase === 'tools') && liveTools.some(tc => !isWorkerTool(tc.name)) && (
            <div className="flex gap-3">
              <div className="w-7 flex-shrink-0" />
              <div className="flex-1 flex flex-col gap-1">
                {liveTools.filter(tc => !isWorkerTool(tc.name)).map((tc, i) => (
                  <ActiveToolCall key={tc.id || i} {...tc} />
                ))}
              </div>
            </div>
          )}

          {/* Live streaming assistant answer */}
          {(phase === 'streaming' || phase === 'tools') && streamingText && (
            <MessageBubble
              msg={{ role: 'assistant', content: streamingText }}
              agentName={agent.name}
              agentColor={agent.avatar_color}
            />
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Warning banners (centered) */}
      {ollamaDown && (
        <div className="px-4 sm:px-6 pb-2">
          <div className="max-w-3xl mx-auto flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 text-xs">
            <AlertTriangle size={13} className="flex-shrink-0" />
            <span>Ollama is not responding. Start it with <code className="bg-yellow-500/20 px-1 rounded font-mono">ollama serve</code> then try again.</span>
            <button type="button" onClick={() => setOllamaDown(false)} className="ml-auto text-yellow-500/60 hover:text-yellow-300"><X size={13} /></button>
          </div>
        </div>
      )}

      {sessionSaveError && (
        <div className="px-4 sm:px-6 pb-2">
          <div className="max-w-3xl mx-auto flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
            <AlertTriangle size={13} className="flex-shrink-0" />
            <span>{sessionSaveError}</span>
            <button type="button" onClick={() => setSessionSaveError(null)} className="ml-auto text-red-400/70 hover:text-red-200"><X size={13} /></button>
          </div>
        </div>
      )}

      {/* Floating unified OpenBot-style composer */}
      <div className="px-4 sm:px-6 pb-4 pt-1 flex-shrink-0">
        <div className="max-w-3xl mx-auto w-full">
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
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={inputRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={dragOver ? 'Drop files here…' : (agent.model ? 'Message…' : 'No model assigned — edit this agent first')}
              rows={1}
              disabled={!agent.model || isActive}
              className="hive-bare-input w-full bg-transparent border-0 px-4 pt-3.5 pb-2 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-0 resize-none min-h-[46px] max-h-40 overflow-y-auto disabled:opacity-50"
              onInput={e => { e.target.style.height = 'auto'; e.target.style.height = `${e.target.scrollHeight}px`; }}
            />

            {/* Bottom toolbar inside the composer card */}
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
                  disabled={isActive}
                  className="p-1.5 text-gray-400 hover:text-gray-100 rounded-lg hover:bg-[var(--hive-surface-hover)] transition-colors disabled:opacity-30 flex-shrink-0"
                  title="Attach file"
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
                  title={showThinking ? 'Live thinking enabled — click to turn off' : 'Live thinking off — click to stream model reasoning (supported models)'}
                >
                  <Brain size={13} />
                  <span>Thinking</span>
                </button>

                {agent.model && (
                  <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono text-gray-500 truncate max-w-[180px]">
                    {shortModelName(agent.model)}
                  </span>
                )}

                {stats && !isActive && (stats.tps || stats.output_tokens) && (
                  <span className="hidden md:inline-flex items-center gap-1 text-[11px] font-mono text-gray-600 ml-1">
                    <Zap size={10} />
                    {stats.tps ? `${stats.tps} tok/s` : null}
                    {stats.tps && stats.output_tokens ? ' · ' : null}
                    {stats.output_tokens ? `${stats.output_tokens.toLocaleString()} out` : null}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-shrink-0 ml-auto">
                <span className="hidden md:inline text-[11px] text-gray-500">
                  {isActive ? 'Esc to stop' : '↵ Send'}
                </span>
                {isActive ? (
                  <Button variant="danger" size="icon" className="rounded-xl w-8 h-8" onClick={handleStop} title="Stop generation (Esc)">
                    <Square size={14} />
                  </Button>
                ) : (
                  <Button
                    size="icon"
                    className="rounded-xl w-8 h-8"
                    onClick={handleSend}
                    disabled={!chatSendState({ input, attachments, agent, isActive }).canSend}
                    title="Send (Enter)"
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
  );
}
