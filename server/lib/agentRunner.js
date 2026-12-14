// The non-streaming agent tool-loop (runAgentOnce), powered by the unified
// AgentLoop engine (server/lib/agentLoop.js).
const { logSwallowed } = require('./logSwallowed');
const { readMemory, MAX_SUB_ROUNDS } = require('./tools/shared');
const { getToolDefinitions, executeTool } = require('./tools/registry');
const { buildSystemPrompt } = require('./systemPrompt');
const { runAgentLoop } = require('./agentLoop');

async function runAgentOnce(targetAgent, userMessages, ollamaUrl, depth, ws = null, hivePath = null, toolsOverride = null, maxRounds = MAX_SUB_ROUNDS, signal = null, colonyContext = null) {
  const agentName = targetAgent.name || targetAgent.id;
  const modelOptions = {
    ...(targetAgent.temperature != null ? { temperature: targetAgent.temperature } : {}),
    ...(targetAgent.max_tokens != null ? { num_predict: targetAgent.max_tokens } : {}),
    ...(targetAgent.context_length != null ? { num_ctx: targetAgent.context_length } : {}),
  };

  const memory = readMemory(targetAgent.workspace);
  const systemContent = buildSystemPrompt(targetAgent, {
    mode: 'agent',
    agentId: targetAgent.id,
    memory,
  });

  // toolsOverride (non-empty array) lets callers (pipeline steps, schedules) supply
  // a specific tool list that takes precedence over the agent's own configuration.
  let effectiveTools = (toolsOverride?.length > 0) ? toolsOverride : (targetAgent.tools || []);
  if (targetAgent.skills?.length && !effectiveTools.includes('skills')) {
    effectiveTools = [...effectiveTools, 'skills'];
  }
  const targetTools = effectiveTools.length > 0 ? getToolDefinitions(effectiveTools) : [];

  const permissionTools = (colonyContext && colonyContext.permissionTools) || new Set();
  if (colonyContext && !colonyContext.permissionTools) colonyContext.permissionTools = permissionTools;

  const options = {
    ...modelOptions,
    ...(colonyContext?.reasoningByAgentId?.has?.(targetAgent.id)
      ? { reasoning: colonyContext.reasoningByAgentId.get(targetAgent.id) }
      : (targetAgent.reasoning ? { reasoning: true } : {})),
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
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'token', subAgent: agentName, delta, kind: 'content' }));
        }
      },
      onThinking: (delta) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'token', subAgent: agentName, delta, kind: 'thinking' }));
        }
      },
      onRoundThinking: (thinking) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'thinking', subAgent: agentName, content: thinking }));
        }
        if (typeof colonyContext?.onThinking === 'function') {
          try { colonyContext.onThinking(thinking); } catch (e) { logSwallowed('agentRunner:onThinking', e); }
        }
      },
      onToolCall: (tc, args) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'sub_tool_call', subAgent: agentName, name: tc.function?.name, args }));
        }
      },
      onToolResult: (tc, result) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'sub_tool_result', subAgent: agentName, name: tc.function?.name, result }));
        }
      },
      onPermissionRequired: (toolName, message) => {
        if (ws && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'permission_required', subAgent: agentName, name: toolName, message }));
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
