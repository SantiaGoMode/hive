// The non-streaming agent tool-loop (runAgentOnce), powered by the unified
// AgentLoop engine (server/lib/agentLoop.js).
const { logSwallowed } = require('./logSwallowed');
const { readMemory, MAX_SUB_ROUNDS } = require('./tools/shared');
const { getToolDefinitions, executeTool } = require('./tools/registry');
const { buildSystemPrompt, formatCurrentDate } = require('./systemPrompt');
const { runAgentLoop } = require('./agentLoop');
const activity = require('./activityTracker');

async function runAgentOnce(targetAgent, userMessages, ollamaUrl, depth, ws = null, hivePath = null, toolsOverride = null, maxRounds = MAX_SUB_ROUNDS, signal = null, colonyContext = null) {
  const agentName = targetAgent.name || targetAgent.id;
  const jobId = targetAgent.jobId || null;
  const jobMeta = jobId ? { jobId, subAgentId: targetAgent.id } : {};
  let lastPhaseKey = null;
  const setJobPhase = (phase, currentTool = null) => {
    if (!jobId) return;
    const key = `${phase}:${currentTool || ''}`;
    if (key === lastPhaseKey) return;
    lastPhaseKey = key;
    activity.updateJob(jobId, { phase, currentTool });
  };
  const modelOptions = {
    ...(targetAgent.temperature != null ? { temperature: targetAgent.temperature } : {}),
    ...(targetAgent.max_tokens != null ? { num_predict: targetAgent.max_tokens } : {}),
    ...(targetAgent.context_length != null ? { num_ctx: targetAgent.context_length } : {}),
  };

  const memory = readMemory(targetAgent.workspace);
  // toolsOverride (non-empty array) lets callers (pipeline steps, schedules) supply
  // a specific tool list that takes precedence over the agent's own configuration.
  let effectiveTools = (toolsOverride?.length > 0) ? toolsOverride : (targetAgent.tools || []);
  if (targetAgent.skills?.length && !effectiveTools.includes('skills')) {
    effectiveTools = [...effectiveTools, 'skills'];
  }
  const targetTools = effectiveTools.length > 0 ? getToolDefinitions(effectiveTools) : [];

  const baseSystemContent = buildSystemPrompt(targetAgent, {
    mode: 'agent',
    agentId: targetAgent.id,
    memory,
    currentDate: formatCurrentDate(),
  });
  const webGuidance = effectiveTools.includes('web_search')
    ? '\n\nFor current events, venues, prices, or live data, call web_search using the current year/date, and call web_fetch on the most relevant result URLs when snippets do not contain the specific details you need.'
    : '';
  const systemContent = baseSystemContent + webGuidance;

  const permissionTools = (colonyContext && colonyContext.permissionTools) || new Set();
  if (colonyContext && !colonyContext.permissionTools) colonyContext.permissionTools = permissionTools;

  const options = {
    ...modelOptions,
    ...(colonyContext?.reasoningByAgentId?.has?.(targetAgent.id)
      ? { reasoning: colonyContext.reasoningByAgentId.get(targetAgent.id) }
      : (targetAgent.reasoning != null ? { reasoning: Boolean(targetAgent.reasoning) } : {})),
    metadata: {
      agent_id: targetAgent.id,
      agent_name: agentName,
      ...(colonyContext?.colonyId ? { colony_id: colonyContext.colonyId } : {}),
      ...(colonyContext?.roleByAgentId?.get?.(targetAgent.id)
        ? { role: colonyContext.roleByAgentId.get(targetAgent.id) }
        : {}),
      source: colonyContext?.source
        || (colonyContext ? 'colony' : (depth > 0 ? 'sub_agent' : 'agent')),
    },
  };

  let outcome;
  try {
    outcome = await runAgentLoop({
      model: targetAgent.model,
      messages: [{ role: 'system', content: systemContent }, ...userMessages],
      tools: targetTools,
      options,
      maxRounds,
      signal,
      abortMessage: 'Colony run was stopped',
      nudgeOnEmpty: true,
      gracefulWrapUp: false,
      enableLoopBreakers: true,
      grindingHaltThreshold: 6,
      permissionTools,
      executeTool: (toolName, args, { allowedToolNames, signal: toolSignal }) =>
        executeTool(toolName, args, targetAgent.id, ollamaUrl, depth + 1, targetAgent.workspace, hivePath, ws, maxRounds, toolSignal, colonyContext, allowedToolNames),
      onContent: (delta) => {
        setJobPhase('writing', null);
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'token', subAgent: agentName, ...jobMeta, delta, kind: 'content' }));
        }
      },
      onThinking: (delta) => {
        setJobPhase('thinking', null);
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'token', subAgent: agentName, ...jobMeta, delta, kind: 'thinking' }));
        }
      },
      onRoundThinking: (thinking) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'thinking', subAgent: agentName, ...jobMeta, content: thinking }));
        }
        if (typeof colonyContext?.onThinking === 'function') {
          try { colonyContext.onThinking(thinking); } catch (e) { logSwallowed('agentRunner:onThinking', e); }
        }
      },
      onToolCall: (tc, args) => {
        setJobPhase('tool', tc.function?.name || null);
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({
            type: 'sub_tool_call',
            ...(tc.id ? { id: tc.id } : {}),
            subAgent: agentName,
            ...jobMeta,
            name: tc.function?.name,
            args,
          }));
        }
      },
      onToolResult: (tc, result) => {
        setJobPhase('thinking', null);
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({
            type: 'sub_tool_result',
            ...(tc.id ? { id: tc.id } : {}),
            subAgent: agentName,
            ...jobMeta,
            name: tc.function?.name,
            result,
          }));
        }
      },
      onPermissionRequired: (toolName, message) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'permission_required', subAgent: agentName, ...jobMeta, name: toolName, message }));
        }
      },
      onStats: (totalStats, roundStats) => {
        if (typeof colonyContext?.onStats === 'function') {
          try { colonyContext.onStats(totalStats, roundStats); } catch (e) { logSwallowed('agentRunner:onStats', e); }
        }
      },
    });
  } catch (err) {
    if (err.name === 'AbortError' || err.message === 'Colony run was stopped' || signal?.aborted) {
      throw err;
    }
    if (/timed out/i.test(err.message)) throw err;
    throw new Error(`Model request failed for "${targetAgent.model}": ${err.message}`);
  }

  if (outcome.finishReason === 'max_rounds' && !outcome.text) {
    return '(agent reached max tool rounds without a final answer)';
  }
  return outcome.text || '(no response)';
}

module.exports = { runAgentOnce };
