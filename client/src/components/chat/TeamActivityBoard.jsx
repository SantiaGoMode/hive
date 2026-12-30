import { useState } from 'react';
import {
  Users, Loader, CheckCircle, AlertTriangle, Square, ChevronDown, ChevronUp,
  Wrench, Brain, XCircle,
} from 'lucide-react';
import { AgentAvatar } from '../agents/AgentAvatar';
import { MarkdownContent } from '../MarkdownContent';
import { cn } from '../../lib/utils';
import { formatDuration, formatJobPhase, shortModelLabel, summarizeToolArg } from '../../lib/chiefOfStaff';

function workerTitle(worker) {
  return worker.name || worker.role || 'Coworker';
}

function previewTail(text, maxChars = 220) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  return '…' + clean.slice(-maxChars).trimStart();
}

function SubToolPill({ tool }) {
  const hint = summarizeToolArg(tool.args);
  return (
    <span
      title={hint ? `${tool.name}: ${hint}` : tool.name}
      className={cn(
        'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[11px] font-mono max-w-full',
        tool.status === 'pending'
          ? 'border-blue-500/35 bg-blue-500/10 text-blue-300'
          : tool.status === 'error'
            ? 'border-red-500/30 bg-red-500/10 text-red-300'
            : 'border-[var(--hive-border)] bg-[var(--hive-bg)] text-gray-400',
      )}
    >
      {tool.status === 'pending' ? (
        <Loader size={10} className="animate-spin shrink-0" />
      ) : tool.status === 'error' ? (
        <XCircle size={10} className="shrink-0" />
      ) : (
        <CheckCircle size={10} className="text-emerald-400 shrink-0" />
      )}
      <span className="truncate">{tool.name}</span>
      {hint && <span className="text-gray-500 truncate max-w-[120px]">· {hint}</span>}
    </span>
  );
}

function LiveWorkerCard({ worker, now, expanded, onToggle, multi }) {
  const isRunning = worker.status === 'running';
  const isError = worker.status === 'error';
  const isStopped = worker.status === 'stopped';
  const isDone = worker.status === 'done';

  const elapsed = worker.durationMs != null
    ? worker.durationMs
    : (worker.startedAt ? Math.max(0, now - worker.startedAt) : 0);

  const subTools = Array.isArray(worker.subTools) ? worker.subTools : [];
  const activeSubTool = [...subTools].reverse().find(t => t.status === 'pending');
  const phaseLabel = formatJobPhase(worker.phase, worker.currentTool || activeSubTool?.name);
  const liveOutput = worker.response || worker.streamText || '';
  const modelLabel = shortModelLabel(worker.model);
  const roleMatchesName = worker.role && worker.name && worker.role.trim().toLowerCase() === worker.name.trim().toLowerCase();
  const subtitle = [!roleMatchesName && worker.role, modelLabel].filter(Boolean).join(' · ');

  return (
    <div
      data-worker-job={worker.jobId}
      className={cn(
        'rounded-xl border transition-all overflow-hidden flex flex-col bg-[var(--hive-surface)]',
        isRunning && 'border-amber-500/35',
        isDone && 'border-emerald-500/25',
        isError && 'border-red-500/35',
        isStopped && 'border-[var(--hive-border)]',
        multi && expanded && 'sm:col-span-2',
      )}
    >
      {/* Card header */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[var(--hive-surface-hover)] transition-colors"
      >
        <div className="relative shrink-0">
          <AgentAvatar name={worker.name || 'W'} color={worker.avatarColor || '#d97706'} size={24} />
          <span
            aria-hidden="true"
            className={cn(
              'absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[var(--hive-surface)]',
              isRunning ? 'bg-amber-400 animate-pulse'
                : isDone ? 'bg-emerald-400'
                  : isError ? 'bg-red-400'
                    : 'bg-gray-500',
            )}
          />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-gray-100 truncate">
              {workerTitle(worker)}
            </span>
            {worker.created && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300 shrink-0">
                New
              </span>
            )}
          </div>
          {subtitle && (
            <p className="text-[11px] text-gray-500 truncate leading-tight mt-0.5">{subtitle}</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {elapsed > 0 && (
            <span className="text-[11px] font-mono text-gray-500">
              {formatDuration(elapsed)}
            </span>
          )}
          {isRunning ? (
            <Loader size={13} className="text-blue-400 animate-spin" />
          ) : isDone ? (
            <CheckCircle size={13} className="text-emerald-400" />
          ) : isError ? (
            <AlertTriangle size={13} className="text-red-400" />
          ) : (
            <Square size={11} className="text-gray-500" />
          )}
          {expanded ? <ChevronUp size={12} className="text-gray-500" /> : <ChevronDown size={12} className="text-gray-500" />}
        </div>
      </button>

      {/* Body: always shows what the worker is working on + real-time status */}
      <div className="px-3 pb-2.5 space-y-2 border-t border-[var(--hive-border)] pt-2 text-xs">
        {worker.task && (
          <p className={cn('text-gray-400 leading-snug', !expanded && 'line-clamp-2')}>
            {worker.task}
          </p>
        )}

        {/* Live status strip while running */}
        {isRunning && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px]">
              {activeSubTool ? (
                <Wrench size={11} className="text-blue-400 shrink-0" />
              ) : worker.phase === 'thinking' ? (
                <Brain size={11} className="text-purple-400 animate-pulse shrink-0" />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0" />
              )}
              <span className={cn(
                'font-medium truncate',
                worker.phase === 'thinking' ? 'text-purple-300' : 'text-blue-300',
              )}>
                {phaseLabel}
              </span>
              {activeSubTool && summarizeToolArg(activeSubTool.args) && (
                <span className="text-gray-500 truncate font-mono">
                  {summarizeToolArg(activeSubTool.args)}
                </span>
              )}
            </div>

            {!expanded && worker.streamText && (
              <div className="rounded-lg bg-[var(--hive-bg)] border border-[var(--hive-border)] px-2.5 py-1.5 text-[11.5px] text-gray-300 leading-relaxed whitespace-pre-wrap break-words max-h-20 overflow-hidden">
                {previewTail(worker.streamText, 240)}
                <span className="inline-block w-1.5 h-3 ml-0.5 align-middle bg-amber-400/80 animate-pulse" />
              </div>
            )}

            {!expanded && !worker.streamText && worker.streamThinking && (
              <div className="rounded-lg bg-purple-500/[0.06] border border-purple-500/20 px-2.5 py-1.5 text-[11px] text-purple-200/80 leading-relaxed whitespace-pre-wrap break-words max-h-16 overflow-hidden">
                {previewTail(worker.streamThinking, 180)}
                <span className="inline-block w-1.5 h-3 ml-0.5 align-middle bg-purple-400/80 animate-pulse" />
              </div>
            )}
          </div>
        )}

        {/* Sub-tool chips */}
        {subTools.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {subTools.slice(-6).map((t, idx) => (
              <SubToolPill key={t.id || `${t.name}-${idx}`} tool={t} />
            ))}
          </div>
        )}

        {/* Collapsed finished preview */}
        {!expanded && isDone && liveOutput && (
          <p className="text-[11.5px] text-gray-300/90 line-clamp-2 leading-relaxed">
            {liveOutput}
          </p>
        )}

        {!expanded && isError && (
          <p className="text-[11.5px] text-red-400 line-clamp-2">
            {worker.error || 'Worker did not produce a final answer.'}
          </p>
        )}

        {!expanded && isStopped && (
          <p className="text-[11px] text-gray-500">Stopped before finishing.</p>
        )}

        {/* Expanded inspector: full thinking + live/final response + sub-tool outputs */}
        {expanded && (
          <div className="space-y-2.5 pt-1">
            {worker.streamThinking && (
              <div className="rounded-lg bg-purple-500/[0.06] border border-purple-500/20 p-2.5">
                <p className="text-[11px] font-medium text-purple-300 mb-1 flex items-center gap-1">
                  <Brain size={11} /> Reasoning
                </p>
                <p className="text-[11.5px] text-gray-300/90 whitespace-pre-wrap break-words max-h-48 overflow-y-auto leading-relaxed">
                  {worker.streamThinking}
                  {isRunning && !worker.streamText && (
                    <span className="inline-block w-1.5 h-3 ml-0.5 align-middle bg-purple-400/80 animate-pulse" />
                  )}
                </p>
              </div>
            )}

            {isError ? (
              <div className="rounded-lg bg-red-500/10 border border-red-500/25 p-2.5 text-red-300 whitespace-pre-wrap break-words">
                {worker.error || 'Worker did not produce a final answer.'}
              </div>
            ) : liveOutput ? (
              <div className="rounded-lg bg-[var(--hive-bg)] border border-[var(--hive-border)] p-2.5 max-h-72 overflow-y-auto text-gray-200 leading-relaxed">
                {isRunning ? (
                  <p className="whitespace-pre-wrap break-words">
                    {liveOutput}
                    <span className="inline-block w-1.5 h-3.5 ml-0.5 align-middle bg-amber-400/80 animate-pulse" />
                  </p>
                ) : (
                  <div className="text-xs">
                    <MarkdownContent>{liveOutput}</MarkdownContent>
                  </div>
                )}
              </div>
            ) : isRunning ? (
              <p className="text-gray-500 italic">Waiting for output…</p>
            ) : isStopped ? (
              <p className="text-gray-500">Stopped before producing a response.</p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

export function LiveTeamBoard({ workers, now }) {
  const [expandedIds, setExpandedIds] = useState({});

  if (!workers?.length) return null;

  const running = workers.filter(w => w.status === 'running');
  const doneCount = workers.filter(w => w.status === 'done').length;
  const errorCount = workers.filter(w => w.status === 'error').length;
  const finishedCount = workers.length - running.length;
  const multi = workers.length > 1;

  let headline;
  if (running.length > 1) {
    headline = `${running.length} agents working in parallel`;
  } else if (running.length === 1) {
    headline = `${running[0].name} is working`;
  } else if (errorCount > 0 && doneCount > 0) {
    headline = `${doneCount} of ${workers.length} agents finished · ${errorCount} failed`;
  } else if (errorCount === workers.length) {
    headline = `${workers.length} ${workers.length === 1 ? 'agent' : 'agents'} failed`;
  } else if (workers.length === 1) {
    headline = `${workers[0].name} finished`;
  } else {
    headline = `All ${workers.length} agents finished`;
  }

  const allExpanded = workers.every(w => expandedIds[w.jobId]);
  const toggleAll = () => {
    if (allExpanded) {
      setExpandedIds({});
    } else {
      const next = {};
      for (const w of workers) next[w.jobId] = true;
      setExpandedIds(next);
    }
  };

  return (
    <section
      aria-label="Live team activity"
      className="flex gap-3"
    >
      <div className="w-7 flex-shrink-0" />
      <div className="flex-1 min-w-0 rounded-2xl border border-[var(--hive-border-strong)] bg-[var(--hive-bg)] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0 text-xs">
            {running.length > 0 ? (
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400 shrink-0">
                <Users size={12} />
              </span>
            ) : errorCount > 0 ? (
              <AlertTriangle size={14} className="text-amber-400 shrink-0" />
            ) : (
              <CheckCircle size={14} className="text-emerald-400 shrink-0" />
            )}
            <span className="font-semibold text-gray-200 truncate">{headline}</span>
            {multi && (
              <span className="px-1.5 py-0.5 rounded-full bg-[var(--hive-surface)] border border-[var(--hive-border)] text-[11px] font-mono text-gray-400 shrink-0">
                {finishedCount}/{workers.length} done
              </span>
            )}
          </div>

          {multi && (
            <button
              type="button"
              onClick={toggleAll}
              className="text-[11px] text-gray-400 hover:text-gray-200 px-2 py-0.5 rounded-md hover:bg-[var(--hive-surface)] transition-colors shrink-0"
            >
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </button>
          )}
        </div>

        <div className={cn('grid gap-2', multi ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}>
          {workers.map(w => (
            <LiveWorkerCard
              key={w.jobId}
              worker={w}
              now={now}
              multi={multi}
              expanded={Boolean(expandedIds[w.jobId])}
              onToggle={() => setExpandedIds(prev => ({ ...prev, [w.jobId]: !prev[w.jobId] }))}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

export function ParallelResultGroup({ args, result }) {
  const results = Array.isArray(result?.results) ? result.results : null;
  const fallbackAssignments = Array.isArray(args?.assignments) ? args.assignments : [];

  const entries = results || fallbackAssignments.map(a => ({
    name: a.coworker || a.role || 'Worker',
    temporary: !a.coworker && Boolean(a.role),
    task: a.task,
    error: result?.error || 'No result recorded.',
    status: 'error',
  }));

  if (!entries.length) {
    return (
      <details className="mt-1.5 rounded-xl border border-[var(--hive-border)] bg-[var(--hive-surface)] text-xs">
        <summary className="flex items-center gap-2 px-3 py-2.5 cursor-pointer">
          <AlertTriangle size={13} className="text-amber-400 shrink-0" />
          <span className="font-medium text-gray-200">Parallel run</span>
          <span className="text-gray-500 truncate flex-1">{result?.error || 'No assignments'}</span>
          <ChevronDown size={12} className="text-gray-500 shrink-0" />
        </summary>
        <div className="border-t border-[var(--hive-border)] p-3 text-red-400">
          {result?.error || 'No results recorded.'}
        </div>
      </details>
    );
  }

  const stoppedCount = entries.filter(e => e.status === 'stopped').length;
  const errorCount = entries.filter(e => e.status !== 'stopped' && (e.error || e.status === 'error')).length;
  const doneCount = entries.length - errorCount - stoppedCount;

  return (
    <div className="mt-1.5 rounded-xl border border-[var(--hive-border)] bg-[var(--hive-bg)] p-2.5 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <Users size={13} className="text-blue-400 shrink-0" />
          <span className="font-medium text-gray-200 truncate">
            {entries.length} {entries.length === 1 ? 'agent' : 'agents'} worked in parallel
          </span>
        </div>
        <span className="text-[11px] font-mono text-gray-500 shrink-0">
          {[`${doneCount} done`, errorCount && `${errorCount} failed`, stoppedCount && `${stoppedCount} stopped`].filter(Boolean).join(' · ')}
        </span>
      </div>

      <div className={cn('grid gap-2', entries.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}>
        {entries.map((entry, idx) => {
          const title = entry.name || entry.role || 'Coworker';
          const stopped = entry.status === 'stopped';
          const failed = Boolean(entry.error) || entry.status === 'error';
          const modelLabel = shortModelLabel(entry.model);
          return (
            <details
              key={entry.jobId || `${title}-${idx}`}
              className="rounded-xl border border-[var(--hive-border)] bg-[var(--hive-surface)] text-xs overflow-hidden"
            >
              <summary className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-[var(--hive-surface-hover)] transition-colors">
                {stopped ? (
                  <Square size={13} className="text-gray-400 shrink-0" />
                ) : failed ? (
                  <AlertTriangle size={13} className="text-amber-400 shrink-0" />
                ) : (
                  <CheckCircle size={13} className="text-emerald-400 shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-medium text-gray-200 truncate">{title}</span>
                    {entry.created && (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300 shrink-0">
                        New
                      </span>
                    )}
                    {entry.durationMs != null && (
                      <span className="text-[10.5px] font-mono text-gray-500 shrink-0">
                        {formatDuration(entry.durationMs)}
                      </span>
                    )}
                  </div>
                  {entry.task && (
                    <p className="text-[11px] text-gray-500 truncate">{entry.task}</p>
                  )}
                </div>
                <ChevronDown size={12} className="text-gray-500 shrink-0" />
              </summary>
              <div className="border-t border-[var(--hive-border)] p-3 space-y-2 whitespace-pre-wrap break-words max-h-72 overflow-auto">
                {modelLabel && (
                  <p className="text-[11px] font-mono text-gray-500">Model: {modelLabel}</p>
                )}
                {entry.task && <p className="text-gray-400">{entry.task}</p>}
                {stopped ? (
                  <p className="text-gray-400">Stopped</p>
                ) : failed ? (
                  <p className="text-red-400">{entry.error || 'Worker did not produce a final answer.'}</p>
                ) : (
                  <p className="text-gray-200">{entry.response || 'No result recorded.'}</p>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}
