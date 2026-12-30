// ── Unified Agent Execution Loop ──────────────────────────────────────────────
// Single, fault-tolerant multi-round tool-calling engine shared by interactive
// WebSocket chat (`websocket.js`) and headless runs (`agentRunner.js`: colonies,
// subagents, pipelines, schedules, webhooks, Discord).
//
// Enforces uniformly across every execution mode:
//   • Per-round timeout + AbortSignal propagation into model streams AND tools
//   • Per-agent tool allowlist enforcement (passed to executeTool)
//   • Canonical-key 5-layer doom-loop & permission circuit-breakers
//   • Context budgeting, two-stage compaction, and head+tail tool truncation
//   • Local Ollama-only workarounds (never corrupting frontier cloud outputs)
//   • Multi-turn reasoning/thinking & provider metadata preservation
//   • Optional graceful wrap-up synthesis round on maxRounds
//   • Aggregated token usage & lossless turn transcript capture

const providers = require('./providers');
const {
  extractTextToolCalls, isPermissionError, permissionGuidance, failureText,
  MODEL_ROUND_TIMEOUT_MS,
} = require('./tools/shared');
const {
  stableStringify, resolveContextBudget, truncateToolResult, compactMessages,
  DEFAULT_TOOL_RESULT_MAX_CHARS,
} = require('./contextManager');

function addUsage(acc, stats) {
  if (!stats) return acc;
  const sum = (a, b) => (a == null && b == null ? null : (a || 0) + (b || 0));
  return {
    input_tokens: sum(acc.input_tokens, stats.input_tokens),
    output_tokens: sum(acc.output_tokens, stats.output_tokens),
    cached_input_tokens: sum(acc.cached_input_tokens, stats.cached_input_tokens),
    cache_write_tokens: sum(acc.cache_write_tokens, stats.cache_write_tokens),
    reasoning_tokens: sum(acc.reasoning_tokens, stats.reasoning_tokens),
    total_tokens: sum(acc.total_tokens, stats.total_tokens),
    tps: stats.tps ?? acc.tps ?? null,
  };
}

const DEFAULT_LOCAL_THINKING_CHAR_CAP = 12_000;

// Detect degenerate reasoning loops (e.g. Gemma 4 / Qwen 3 repeating the same
// draft block with "Wait, ..." over and over) or runaway local thinking with
// zero content output. Runs on streaming thinking buffers before max_tokens or
// the round timeout is wasted.
function detectThinkingLoop(thinkingText, { maxChars = 0 } = {}) {
  const raw = String(thinkingText || '');
  if (raw.length < 1400) return null;

  // 1. Check for verbatim/whitespace-normalized repeated blocks (3rd occurrence).
  const norm = raw.replace(/\s+/g, ' ').trim();
  if (norm.length >= 900) {
    for (const winLen of [180, 120]) {
      if (norm.length < winLen * 3) continue;
      const needle = norm.slice(-winLen);
      let count = 0;
      let pos = 0;
      while ((pos = norm.indexOf(needle, pos)) !== -1) {
        count++;
        if (count >= 3) return { looped: true, reason: 'repeated_block' };
        pos += Math.floor(winLen / 2);
      }
    }
  }

  // 2. Cap runaway thinking on local models so they don't burn 100% of num_predict
  //    on internal monologue and return an empty final answer.
  if (maxChars > 0 && raw.length >= maxChars) {
    return { looped: true, reason: 'thinking_cap' };
  }

  return null;
}

function makeAbortError(message = 'The operation was aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function buildCompactionPrompt(middleMessages) {
  const transcript = middleMessages.map(m => {
    const body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    const label = m.role === 'tool' ? `tool(${m.name || 'tool'})` : m.role;
    return `[${label}]: ${body.slice(0, 1200)}`;
  }).join('\n');
  return [
    {
      role: 'system',
      content: 'Summarize the prior conversation turns concisely for an AI agent continuing this session. Preserve: (1) the user\'s active goal and constraints, (2) concrete decisions and verified facts, (3) files/artifacts read or modified, (4) unresolved errors or next steps. Be terse and factual.',
    },
    { role: 'user', content: transcript },
  ];
}

async function runAgentLoop({
  model,
  messages: initialMessages = [],
  tools = [],
  options = {},
  maxRounds = 10,
  roundTimeoutMs = MODEL_ROUND_TIMEOUT_MS,
  signal = null,
  abortMessage = 'The operation was aborted',
  contextBudget = null,
  enableCompaction = true,
  gracefulWrapUp = false,
  nudgeOnEmpty = false,
  enableLoopBreakers = true,
  grindingHaltThreshold = 6,
  maxToolResultChars = DEFAULT_TOOL_RESULT_MAX_CHARS,
  permissionTools = null,
  streamChat = providers.streamChat,
  executeTool,
  onContent = null,
  onThinking = null,
  onRoundThinking = null,
  onRoundPartial = null,
  onToolCall = null,
  onToolResult = null,
  onPermissionRequired = null,
  onCompacted = null,
  onStats = null,
} = {}) {
  const { provider } = providers.parseModel(model);
  const isLocalOllama = provider === 'ollama';
  const allowedToolNames = new Set(tools.map(t => t.function?.name).filter(Boolean));
  const budgetTokens = contextBudget || resolveContextBudget(model, options.num_ctx);

  let messages = [...initialMessages];
  // Full uncompacted turn log for lossless session persistence.
  const transcript = [...initialMessages];

  // Multi-layer doom-loop & permission circuit-breakers.
  let lastCallKey = null;
  let consecutiveRepeats = 0;
  const failedCalls = new Map();
  const resultCache = new Map();
  const permSet = permissionTools || new Set();
  let consecutiveFailures = 0;
  let finalAnswerNudged = false;

  let totalStats = {
    input_tokens: null,
    output_tokens: null,
    cached_input_tokens: null,
    cache_write_tokens: null,
    reasoning_tokens: null,
    total_tokens: null,
    tps: null,
  };
  let lastRoundStats = null;
  let lastFinishReason = 'stop';
  let lastThinking = '';
  let roundsRun = 0;
  let thinkingRecovered = false;
  const thinkingCharCap = isLocalOllama ? DEFAULT_LOCAL_THINKING_CHAR_CAP : 0;

  async function streamSingleRound(roundTools, { roundMessages = messages, roundOptions = options, detectLoops = true } = {}) {
    const acc = {
      content: '', thinking: '', reasoningMetadata: null, tool_calls: null,
      finishReason: 'stop', stats: null, thinkingLoop: null,
    };
    const roundAc = new AbortController();
    let timedOut = false;
    let loopTriggered = null;
    let nextLoopCheckAt = 1400;
    const timeout = roundTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try { roundAc.abort(); } catch {} /* best-effort abort */
        }, roundTimeoutMs)
      : null;

    const onAbort = () => { try { roundAc.abort(); } catch {} };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      for await (const ev of streamChat(model, {
        messages: roundMessages,
        tools: roundTools,
        options: roundOptions,
        signal: roundAc.signal,
      })) {
        if (ev.type === 'content') {
          if (ev.delta) {
            acc.content += ev.delta;
            onContent?.(ev.delta);
          }
        } else if (ev.type === 'thinking') {
          if (ev.delta) {
            acc.thinking += ev.delta;
            onThinking?.(ev.delta, ev.providerMetadata || null);
            if (detectLoops && !acc.content && acc.thinking.length >= nextLoopCheckAt) {
              nextLoopCheckAt = acc.thinking.length + 240;
              const hit = detectThinkingLoop(acc.thinking, { maxChars: thinkingCharCap });
              if (hit) {
                loopTriggered = hit;
                acc.thinkingLoop = hit;
                try { roundAc.abort(); } catch {}
                break;
              }
            }
          }
          if (ev.providerMetadata) {
            acc.reasoningMetadata = { ...(acc.reasoningMetadata || {}), ...ev.providerMetadata };
          }
        } else if (ev.type === 'tool_call') {
          (acc.tool_calls ||= []).push(ev.call);
        } else if (ev.type === 'done') {
          acc.finishReason = ev.reason || 'stop';
          acc.stats = ev.stats || null;
        }
      }
    } catch (err) {
      if (loopTriggered && !signal?.aborted) {
        return acc;
      }
      if (timedOut) {
        throw new Error(`Model request timed out for "${model}" after ${Math.round(roundTimeoutMs / 1000)}s`);
      }
      if (err.name === 'AbortError' || signal?.aborted) {
        const abortErr = err.name === 'AbortError' ? err : makeAbortError(abortMessage);
        const partial = [...transcript];
        if (acc.content || acc.thinking) {
          partial.push({
            role: 'assistant',
            content: isLocalOllama ? providers.sanitizeModelText(acc.content) : acc.content,
            timestamp: Date.now(),
            ...(acc.thinking ? { thinking: isLocalOllama ? providers.sanitizeModelText(acc.thinking) : acc.thinking } : {}),
          });
        }
        abortErr.partialTranscript = partial;
        throw abortErr;
      }
      throw err;
    } finally {
      if (timeout) clearTimeout(timeout);
      if (signal) {
        try { signal.removeEventListener('abort', onAbort); } catch {}
      }
    }

    return acc;
  }

  const summarizeMiddle = async (middle) => {
    let summary = '';
    for await (const ev of streamChat(model, {
      messages: buildCompactionPrompt(middle),
      tools: [],
      options: { temperature: 0.2, num_predict: 1024 },
      signal,
    })) {
      if (ev.type === 'content' && ev.delta) summary += ev.delta;
    }
    return summary.trim();
  };

  for (let round = 0; round < maxRounds; round++) {
    if (signal?.aborted) throw makeAbortError(abortMessage);

    if (enableCompaction && round > 0) {
      const comp = await compactMessages(messages, {
        budgetTokens,
        lastKnownInputTokens: lastRoundStats?.input_tokens ?? null,
        summarizeFn: summarizeMiddle,
      });
      if (comp.compacted) {
        messages = comp.messages;
        onCompacted?.({ stage: comp.stage, beforeTokens: comp.beforeTokens, afterTokens: comp.afterTokens });
      }
    }

    roundsRun++;
    const acc = await streamSingleRound(tools);
    lastFinishReason = acc.finishReason || 'stop';
    if (acc.stats) {
      lastRoundStats = acc.stats;
      totalStats = addUsage(totalStats, acc.stats);
      onStats?.(totalStats, acc.stats);
    }

    // Local Ollama/MLX-only workarounds: never run on cloud models.
    if (isLocalOllama) {
      acc.content = providers.sanitizeModelText(acc.content);
      acc.thinking = providers.sanitizeModelText(acc.thinking);
      if (providers.isBlankReasoning(acc.thinking)) acc.thinking = '';

      const syntacticToolCalls = (!acc.tool_calls?.length && acc.content && tools.length > 0)
        ? extractTextToolCalls(acc.content, tools)
        : [];
      if (syntacticToolCalls.length > 0) acc.tool_calls = syntacticToolCalls;
    }

    // Automatic recovery when reasoning looped ("Wait, ...") or exhausted
    // max_tokens before emitting any visible reply: re-run once cleanly with
    // reasoning disabled so the user still gets a crisp direct response.
    const emptyDueToThinking = !acc.content && !acc.tool_calls?.length && (
      acc.thinkingLoop || (acc.finishReason === 'length' && acc.thinking)
    );
    if (emptyDueToThinking && !thinkingRecovered && !signal?.aborted) {
      thinkingRecovered = true;
      const steer = 'Respond directly and concisely to the user\'s latest message now without internal deliberation or repeating drafts.';
      const recoveryMessages = messages.map((m, idx) => (
        idx === 0 && m.role === 'system'
          ? { ...m, content: `${m.content}\n\n${steer}` }
          : m
      ));
      if (!recoveryMessages.length || recoveryMessages[0].role !== 'system') {
        recoveryMessages.unshift({ role: 'system', content: steer });
      }
      const recovered = await streamSingleRound([], {
        roundMessages: recoveryMessages,
        roundOptions: { ...options, reasoning: false },
        detectLoops: false,
      });
      if (recovered.stats) {
        lastRoundStats = recovered.stats;
        totalStats = addUsage(totalStats, recovered.stats);
        onStats?.(totalStats, recovered.stats);
      }
      const recoveredText = isLocalOllama
        ? providers.sanitizeModelText(recovered.content)
        : recovered.content;
      if (recoveredText) {
        acc.content = recoveredText;
        acc.finishReason = recovered.finishReason || 'stop';
        lastFinishReason = acc.finishReason;
        // Trim runaway looping thought and note why thinking was cut short.
        if (acc.thinking && (acc.thinkingLoop || acc.thinking.length > 2000)) {
          const head = acc.thinking.length > 1800 ? acc.thinking.slice(0, 1800).trimEnd() : acc.thinking.trimEnd();
          const note = acc.thinkingLoop
            ? '[Reasoning loop interrupted — answered directly.]'
            : '[Reasoning reached token limit — answered directly.]';
          acc.thinking = `${head}\n\n${note}`;
        }
      }
    }

    if (acc.thinking) {
      lastThinking = acc.thinking;
      onRoundThinking?.(acc.thinking);
    }

    const assistantMsg = {
      role: 'assistant',
      content: acc.content || '',
      timestamp: Date.now(),
      ...(acc.thinking ? { thinking: acc.thinking } : {}),
      ...(acc.reasoningMetadata ? { reasoning_metadata: acc.reasoningMetadata } : {}),
      ...(acc.tool_calls?.length ? { tool_calls: acc.tool_calls } : {}),
      ...(acc.stats ? { stats: acc.stats } : {}),
    };
    messages.push(assistantMsg);
    transcript.push(assistantMsg);

    if (!acc.tool_calls?.length) {
      if (acc.content || !nudgeOnEmpty) {
        return {
          text: acc.content || '',
          thinking: lastThinking,
          messages: transcript,
          stats: totalStats,
          lastRoundStats,
          finishReason: lastFinishReason,
          rounds: roundsRun,
          halted: false,
        };
      }
      if (!finalAnswerNudged) {
        finalAnswerNudged = true;
        const nudge = {
          role: 'user',
          content: 'You produced no output. Write your FINAL ANSWER now as plain text — summarize what you did, the concrete deliverable, and your handoff. Do not call any tools.',
          timestamp: Date.now(),
        };
        messages.push(nudge);
        transcript.push(nudge);
        continue;
      }
      return {
        text: '(no response)',
        thinking: lastThinking,
        messages: transcript,
        stats: totalStats,
        lastRoundStats,
        finishReason: lastFinishReason,
        rounds: roundsRun,
        halted: false,
      };
    }

    onRoundPartial?.();

    for (const tc of acc.tool_calls) {
      if (signal?.aborted) throw makeAbortError(abortMessage);

      const toolName = tc.function?.name;
      const rawArgs = tc.function?.arguments ?? {};
      let args;
      let parseError = null;
      if (typeof rawArgs === 'string') {
        try {
          args = JSON.parse(rawArgs);
        } catch (err) {
          if (isLocalOllama) {
            try { args = JSON.parse(rawArgs.replace(/'/g, '"')); }
            catch { parseError = `Invalid JSON tool arguments: ${err.message}`; args = {}; }
          } else {
            parseError = `Invalid JSON tool arguments: ${err.message}`;
            args = {};
          }
        }
      } else {
        args = rawArgs;
      }

      const callKey = `${toolName}|${stableStringify(args)}`;
      if (callKey === lastCallKey) {
        consecutiveRepeats++;
      } else {
        lastCallKey = callKey;
        consecutiveRepeats = 1;
      }

      onToolCall?.(tc, args);

      let result;
      if (parseError) {
        result = { error: parseError };
      } else if (enableLoopBreakers && consecutiveRepeats >= 3) {
        result = {
          error: `Duplicate call detected: "${toolName}" has been called with identical arguments ${consecutiveRepeats} times in a row. The previous call likely succeeded (check the prior result). Stop retrying this operation and move on to the next task.`,
        };
      } else if (enableLoopBreakers && resultCache.get(callKey)?.sameCount >= 2) {
        result = {
          error: `HALTED: "${toolName}" has returned the IDENTICAL result 3 times for these exact arguments this turn. You already have this information — stop gathering and produce your answer or do your role's actual work now.`,
          halted: true,
        };
      } else if (enableLoopBreakers && failedCalls.get(callKey) >= 2) {
        result = {
          error: `HALTED: "${toolName}" already failed ${failedCalls.get(callKey)} times with these exact arguments and was not retried. Retrying will not change the outcome. Use a different approach (different tool, different path/arguments) or report the blocker.`,
          halted: true,
        };
      } else if (enableLoopBreakers && permSet.has(toolName)) {
        result = {
          error: `HALTED: "${toolName}" already failed with a permissions/auth error and was not retried. The required access is still not enabled. Report what the user needs to enable and proceed without this tool.`,
          permission_required: true,
          halted: true,
        };
      } else {
        result = await executeTool(toolName, args, { allowedToolNames, signal, toolCall: tc });
        if (enableLoopBreakers) {
          const failure = failureText(result);
          if (failure) failedCalls.set(callKey, (failedCalls.get(callKey) || 0) + 1);
          try {
            const json = JSON.stringify(result);
            const prev = resultCache.get(callKey);
            resultCache.set(callKey, prev && prev.json === json
              ? { json, sameCount: prev.sameCount + 1 }
              : { json, sameCount: 0 });
          } catch { /* unserializable result — skip loop bookkeeping */ }
          if (isPermissionError(result)) {
            permSet.add(toolName);
            result = { error: permissionGuidance(toolName, failure), permission_required: true, tool: toolName, original_error: failure };
            onPermissionRequired?.(toolName, failure);
          }
        }
      }

      onToolResult?.(tc, result);

      const boundedContent = truncateToolResult(result, maxToolResultChars);
      const toolMsg = {
        role: 'tool',
        content: boundedContent,
        tool_call_id: tc.id,
        name: toolName,
        timestamp: Date.now(),
      };
      messages.push(toolMsg);
      transcript.push(toolMsg);

      if (enableLoopBreakers && Number.isFinite(grindingHaltThreshold)) {
        consecutiveFailures = (result?.error || failureText(result)) ? consecutiveFailures + 1 : 0;
        if (consecutiveFailures >= grindingHaltThreshold) {
          return {
            text: '(worker turn halted: 6 consecutive tool calls failed or were blocked — the same approach keeps failing. Do not re-delegate the identical instruction; change the approach or mark the step blocked.)',
            thinking: lastThinking,
            messages: transcript,
            stats: totalStats,
            lastRoundStats,
            finishReason: 'halted',
            rounds: roundsRun,
            halted: true,
          };
        }
      }
    }
  }

  // Optional graceful synthesis turn: give the model one tool-disabled turn to
  // summarize progress instead of abruptly cutting off mid-task.
  if (gracefulWrapUp && !signal?.aborted) {
    try {
      const wrapPrompt = {
        role: 'user',
        content: 'You have reached the tool-call step limit for this turn. Summarize what you accomplished, what remains, and any blockers concisely in plain text. Do not call any tools.',
        timestamp: Date.now(),
      };
      messages.push(wrapPrompt);
      const finalRound = await streamSingleRound([]);
      if (finalRound.stats) {
        lastRoundStats = finalRound.stats;
        totalStats = addUsage(totalStats, finalRound.stats);
        onStats?.(totalStats, finalRound.stats);
      }
      const finalText = isLocalOllama ? providers.sanitizeModelText(finalRound.content) : finalRound.content;
      if (finalText) {
        const finalMsg = { role: 'assistant', content: finalText, timestamp: Date.now() };
        transcript.push(finalMsg);
        return {
          text: finalText,
          thinking: lastThinking,
          messages: transcript,
          stats: totalStats,
          lastRoundStats,
          finishReason: 'max_rounds',
          rounds: roundsRun + 1,
          halted: false,
        };
      }
    } catch { /* fall through to max_rounds return */ }
  }

  return {
    text: '',
    thinking: lastThinking,
    messages: transcript,
    stats: totalStats,
    lastRoundStats,
    finishReason: 'max_rounds',
    rounds: roundsRun,
    halted: false,
  };
}

module.exports = { runAgentLoop, addUsage, detectThinkingLoop };
