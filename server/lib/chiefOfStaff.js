// Only a direct chat with the workspace chief gets these tools. Keep them out
// of the global tool catalog so no imported profile, automation or nested
// worker can opt into the chief's authority by adding a tool group.
const fs = require('fs');
const path = require('path');
const { z } = require('zod');
const { CHIEF_ID, listAgents, readAgent, writeAgent, deleteAgent, touchAgent } = require('./agentParser');
const { runAgentOnce } = require('./agentRunner');
const { saveSession, newSessionId } = require('./sessionWriter');
const { MAX_SUB_ROUNDS, readMemory, validateAgentModel } = require('./tools/shared');
const { listRooms, createRoom, updateRoom, deleteRoom } = require('./rooms');
const { listAllModels } = require('./providers/listModels');
const providers = require('./providers');
const activity = require('./activityTracker');

const SPECIALIST_COLORS = [
  '#0ea5e9', '#8b5cf6', '#10b981', '#f43f5e',
  '#06b6d4', '#ec4899', '#6366f1', '#14b8a6',
];

function specialistColor(label = '') {
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = ((hash << 5) - hash + label.charCodeAt(i)) | 0;
  }
  return SPECIALIST_COLORS[Math.abs(hash) % SPECIALIST_COLORS.length];
}

function sendWs(ws, frame) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(frame));
  }
}

function chiefProfile(model) {
  return {
    name: 'Chief of Staff',
    persona_role: 'Team lead',
    description: 'Give me a goal. I’ll assign work to your coworkers, bring new specialists onto your team in parallel, and return one answer.',
    model,
    temperature: 0.3,
    avatar_color: '#d97706',
    tools: ['memory', 'web_search'],
    system_prompt: 'Be direct and practical. Lead with the outcome, flag uncertainty, and keep track of my priorities.',
  };
}

const baseGuidance = [
  'You are the user\'s chief of staff with full permission to inspect, hire, edit (name, role, model, prompt, personality, tools, skills, temperature, tokens, reasoning, memory), and delete coworkers, and to manage group chats. Handle simple questions yourself.',
  'Valid coworker tool groups: agent_tools, memory, web_search, sandbox, sandbox_files, media, skills, github, delegation, mcp:*. Call list_models before changing models if unsure.',
  'Hive has real multi-coworker Group Chat Rooms. For any request to create, edit, or delete a group chat or room, call create_group_chat / update_group_chat / delete_group_chat directly - NEVER simulate a group chat with run_parallel or fabricate dialogue. If details are left open ("you pick"), choose fitting coworkers from [Available coworkers] (or new specialist roles) and call create_group_chat immediately.',
  'For multi-part work or running agents on a task, invoke run_parallel (or multiple delegate_task / spawn_specialist calls in one turn) immediately. Reuse fitting coworkers; any new role creates a real coworker and runs right away.',
  'Do NOT narrate plans or mention internal tool names before calling tools - call tools directly, wait for results, and return ONE combined final answer.',
  'Give each coworker a self-contained brief (include explicit dates/years for time-sensitive research); they cannot see this chat. Treat outputs as evidence, verify and resolve disagreements, credit contributors, report failures honestly, and never claim work ran without a tool result.',
].join('\n');

const task = z.string().trim().min(1).max(24000);
const role = z.string().trim().min(1).max(120);
const name = z.string().trim().min(1).max(200);
const toolList = z.array(z.string().trim().min(1).max(200)).max(50);
const skillList = z.array(z.string().trim().min(1).max(200)).max(50);
const parallelItem = z.object({
  role: role.optional(),
  coworker: name.optional(),
  task,
});
const tools = {
  list_team: ['List coworkers (IDs, roles, models, tools, skills, settings).', z.object({})],
  list_models: ['List available Ollama and configured cloud model IDs.', z.object({})],
  get_coworker: ['Inspect a coworker\'s full profile, prompt, settings, and MEMORY.md.', z.object({ coworker: name })],
  delegate_task: ['Run an existing coworker and return their answer.', z.object({ coworker: name, task })],
  spawn_specialist: ['Assign a specialist role (reuses or creates coworker) and run task.', z.object({ role, task })],
  run_parallel: ['Run multiple coworkers concurrently (role or coworker + task each).', z.object({
    assignments: z.array(parallelItem).min(1).max(6),
  })],
  hire_coworker: ['Create a coworker with optional model, tools, skills, instructions, personality, temperature, max_tokens, context_length, reasoning, avatar_color, memory_md.', z.object({
    name,
    role: role.optional(),
    instructions: z.string().trim().max(20000).optional(),
    personality: z.string().trim().max(4000).optional(),
    description: z.string().trim().max(4000).optional(),
    model: z.string().trim().max(200).optional(),
    tools: toolList.optional(),
    skills: skillList.optional(),
    temperature: z.coerce.number().min(0).max(2).optional(),
    max_tokens: z.coerce.number().int().min(1).max(1_000_000).optional(),
    context_length: z.coerce.number().int().min(1).max(10_000_000).optional(),
    reasoning: z.boolean().optional(),
    avatar_color: z.string().trim().max(32).optional(),
    memory_md: z.string().max(40000).optional(),
  })],
  update_coworker: ['Update any coworker field (only pass fields to change; use add_tools/remove_tools to modify tools without dropping existing ones).', z.object({
    coworker: name,
    name: name.optional(),
    role: role.optional(),
    instructions: z.string().trim().max(20000).optional(),
    personality: z.string().trim().max(4000).optional(),
    description: z.string().trim().max(4000).optional(),
    model: z.string().trim().max(200).optional(),
    tools: toolList.optional(),
    add_tools: toolList.optional(),
    remove_tools: toolList.optional(),
    skills: skillList.optional(),
    temperature: z.coerce.number().min(0).max(2).optional(),
    max_tokens: z.coerce.number().int().min(1).max(1_000_000).optional(),
    context_length: z.coerce.number().int().min(1).max(10_000_000).optional(),
    reasoning: z.boolean().optional(),
    avatar_color: z.string().trim().max(32).optional(),
    memory_md: z.string().max(40000).optional(),
  })],
  delete_coworker: ['Permanently delete a coworker by ID or exact name.', z.object({ coworker: name })],
  list_group_chats: ['List Hive group chat rooms.', z.object({})],
  create_group_chat: ['Create a real Hive group chat room with coworkers (never simulate with run_parallel).', z.object({
    name: z.string().trim().min(1).max(120),
    topic: z.string().trim().max(1000).optional(),
    members: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  })],
  update_group_chat: ['Update a group chat room\'s name, topic, or members.', z.object({
    room: name,
    name: z.string().trim().min(1).max(120).optional(),
    topic: z.string().trim().max(1000).optional(),
    members: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    add_members: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    remove_members: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  })],
  delete_group_chat: ['Permanently delete a group chat room by ID or exact name.', z.object({ room: name })],
};

// Strip JSON Schema validation metadata from model-facing definitions (Zod still
// enforces all bounds at execution time) to keep prompt-token overhead small.
const STRIPPED_SCHEMA_KEYS = new Set([
  '$schema', 'additionalProperties', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems',
]);
function compactJsonSchema(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(compactJsonSchema);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (STRIPPED_SCHEMA_KEYS.has(k)) continue;
    out[k] = compactJsonSchema(v);
  }
  return out;
}

const definitions = Object.entries(tools).map(([toolName, [description, schema]]) => ({
  type: 'function',
  function: { name: toolName, description, parameters: compactJsonSchema(z.toJSONSchema(schema, { target: 'draft-7' })) },
}));

const PARALLEL_TOOLS = new Set(['delegate_task', 'spawn_specialist', 'run_parallel']);

// No team management, recursive delegation or colony controls inside a nested worker job.
const workerGroups = new Set(['memory', 'web_search', 'skills', 'sandbox', 'sandbox_files', 'media', 'github']);
// All standard coworker tool groups editable in AgentEditor.jsx (excludes internal-only hive_admin / colony_tools).
const assignableGroups = new Set([...workerGroups, 'agent_tools', 'delegation']);

function workerTools(agent) {
  return (agent.tools || []).filter(t => workerGroups.has(t) || t.startsWith('mcp:'));
}

function sanitizeAssignableTools(list) {
  return Array.from(new Set((list || []).filter(t => assignableGroups.has(t) || t.startsWith('mcp:'))));
}

function writeAgentMemory(workspace, content) {
  if (!workspace) return;
  const memPath = path.join(workspace, 'MEMORY.md');
  fs.mkdirSync(path.dirname(memPath), { recursive: true });
  fs.writeFileSync(memPath, String(content || ''), 'utf8');
}

function team() {
  return listAgents().filter(a => a.id !== CHIEF_ID && a.model);
}

function manageableTeam() {
  return listAgents().filter(a => a.id !== CHIEF_ID);
}

function createChiefTurn(chief, { ollamaUrl, ws, runWorker = runAgentOnce }) {
  if (chief?.id !== CHIEF_ID) return null;
  let assignments = 0;
  let hires = 0;
  let roomsCreated = 0;
  const newTools = chief.tools.includes('web_search') ? ['web_search'] : [];

  const initialRoster = manageableTeam();
  const rosterBlock = initialRoster.length
    ? initialRoster.map(a =>
      `- ${a.name} (id: ${a.id}${a.persona_role ? `, role: ${a.persona_role}` : ''}, model: ${a.model || 'none'}, tools: ${(a.tools || []).join(', ') || 'none'})`,
    ).join('\n')
    : '(none yet — assigning roles in run_parallel or spawn_specialist will create real coworkers on your team)';
  const guidance = `${baseGuidance}\n\n[Available coworkers]\n${rosterBlock}`;

  function matchExistingCoworker(query, { matchRole = false } = {}) {
    const q = String(query || '').trim();
    if (!q) return { status: 'none' };
    const lower = q.toLowerCase();
    // Never allow delegating to self or hidden/ephemeral internal agents.
    if (lower === CHIEF_ID || lower === String(chief.name || '').toLowerCase()) {
      return { status: 'forbidden', error: 'Cannot delegate to Chief of Staff.' };
    }
    const allAgents = listAgents({ includeEphemeral: true });
    const hidden = allAgents.find(a =>
      a.ephemeral && (a.id === q || a.name.toLowerCase() === lower),
    );
    if (hidden) {
      return { status: 'forbidden', error: 'Unknown or ambiguous coworker. Use an exact ID from list_team.' };
    }
    const roster = team();
    const byId = roster.find(a => a.id === q);
    if (byId) return { status: 'matched', target: byId };
    const byName = roster.filter(a => a.name.toLowerCase() === lower);
    if (byName.length === 1) return { status: 'matched', target: byName[0] };
    if (byName.length > 1) {
      return { status: 'ambiguous', error: 'Ambiguous coworker name. Use an exact ID from list_team.' };
    }
    if (matchRole) {
      const byRole = roster.filter(a => String(a.persona_role || '').trim().toLowerCase() === lower);
      if (byRole.length === 1) return { status: 'matched', target: byRole[0] };
    }
    // Avoid creating a duplicate if a coworker with this exact name exists without a model.
    const unmodeled = listAgents().find(a => a.id !== CHIEF_ID && !a.model && a.name.toLowerCase() === lower);
    if (unmodeled) {
      return { status: 'forbidden', error: `Coworker "${unmodeled.name}" has no model configured.` };
    }
    return { status: 'none' };
  }

  function ensureCoworkerForRole(roleLabel, displayName = null) {
    const cleanRole = String(roleLabel || displayName || 'Specialist').trim();
    const cleanName = String(displayName || cleanRole).trim();

    // Reuse an existing matching coworker (by name or unique role) rather than duplicating.
    const byDisplay = matchExistingCoworker(cleanName, { matchRole: true });
    if (byDisplay.status === 'matched') {
      return {
        created: false,
        role: byDisplay.target.persona_role || cleanRole,
        avatarColor: byDisplay.target.avatar_color || '#d97706',
        worker: { ...byDisplay.target, tools: workerTools(byDisplay.target) },
      };
    }
    if (byDisplay.status === 'forbidden' || byDisplay.status === 'ambiguous') {
      return { error: byDisplay.error };
    }
    if (cleanRole.toLowerCase() !== cleanName.toLowerCase()) {
      const byRole = matchExistingCoworker(cleanRole, { matchRole: true });
      if (byRole.status === 'matched') {
        return {
          created: false,
          role: byRole.target.persona_role || cleanRole,
          avatarColor: byRole.target.avatar_color || '#d97706',
          worker: { ...byRole.target, tools: workerTools(byRole.target) },
        };
      }
      if (byRole.status === 'forbidden' || byRole.status === 'ambiguous') {
        return { error: byRole.error };
      }
    }

    if (hires >= 6) {
      return { error: 'Coworker creation limit reached for this message. Reuse an existing coworker.' };
    }

    const avatarColor = specialistColor(cleanRole);
    const created = writeAgent(null, {
      name: cleanName,
      persona_role: cleanRole,
      description: cleanRole,
      system_prompt: `Work as a ${cleanRole}. Complete assignments thoroughly, cite sources when using web search, and report your findings and limitations clearly.`,
      avatar_color: avatarColor,
      model: chief.model,
      tools: ['memory', ...newTools],
      context_length: chief.context_length,
      max_tokens: chief.max_tokens,
      temperature: chief.temperature,
    });
    hires++;
    activity.agentsChanged(created.id);
    return {
      created: true,
      role: created.persona_role || cleanRole,
      avatarColor: created.avatar_color || avatarColor,
      worker: { ...created, tools: workerTools(created) },
    };
  }

  function matchManageableCoworker(query, { allowChief = false, matchRole = true } = {}) {
    const q = String(query || '').trim();
    if (!q) return { error: 'Coworker name or ID is required.' };
    const lower = q.toLowerCase();
    const currentChief = readAgent(CHIEF_ID) || chief;
    if (lower === CHIEF_ID || lower === String(currentChief.name || '').toLowerCase()) {
      if (allowChief) return { target: currentChief };
      return { error: 'Chief of Staff is built into the workspace and cannot be deleted.' };
    }
    const hidden = listAgents({ includeEphemeral: true }).find(a =>
      a.ephemeral && (a.id === q || a.name.toLowerCase() === lower),
    );
    if (hidden) return { error: 'Unknown or ambiguous coworker. Use an exact ID from list_team.' };

    const roster = manageableTeam();
    const byId = roster.find(a => a.id === q);
    if (byId) return { target: byId };
    const byName = roster.filter(a => a.name.toLowerCase() === lower);
    if (byName.length === 1) return { target: byName[0] };
    if (byName.length > 1) return { error: 'Ambiguous coworker name. Use an exact ID from list_team.' };
    if (matchRole) {
      const byRole = roster.filter(a => String(a.persona_role || '').trim().toLowerCase() === lower);
      if (byRole.length === 1) return { target: byRole[0] };
    }
    return { error: `Coworker "${q}" not found. Check list_team.` };
  }

  function matchRoom(query) {
    const q = String(query || '').trim();
    if (!q) return { error: 'Room ID or name is required.' };
    const all = listRooms();
    const byId = all.find(r => r.id === q);
    if (byId) return { room: byId };
    const lower = q.toLowerCase();
    const byName = all.filter(r => r.name.toLowerCase() === lower);
    if (byName.length === 1) return { room: byName[0] };
    if (byName.length > 1) return { error: 'Ambiguous room name. Use an exact room ID from list_group_chats.' };
    return { error: `Group chat room "${q}" not found. Check list_group_chats.` };
  }

  async function checkRequestedModel(model) {
    if (!model) return { ok: true };
    const parsed = providers.parseModel(model);
    if (parsed.provider !== 'ollama') {
      if (!providers.hasKey(parsed.provider)) {
        const label = providers.LABEL?.[parsed.provider] || parsed.provider;
        return { ok: false, error: `${label} API key is not set. Add it in Settings → Model Providers.` };
      }
      return { ok: true };
    }
    if (!ollamaUrl) return { ok: true };
    return validateAgentModel(model, ollamaUrl);
  }

  function resolveWorker(spec, { allowCreate = false } = {}) {
    if (spec.coworker) {
      const lookup = matchExistingCoworker(spec.coworker);
      if (lookup.status === 'matched') {
        const target = lookup.target;
        return {
          created: false,
          role: target.persona_role || '',
          avatarColor: target.avatar_color || '#d97706',
          worker: { ...target, tools: workerTools(target) },
        };
      }
      if (lookup.status === 'forbidden' || lookup.status === 'ambiguous') {
        return { error: lookup.error };
      }
      // In run_parallel, models often put a new specialist's title in `coworker`.
      // Reuse a matching role or create a real coworker on the team.
      if (allowCreate) {
        return ensureCoworkerForRole(spec.role || spec.coworker, spec.coworker);
      }
      return { error: 'Unknown or ambiguous coworker. Use an exact ID from list_team.' };
    }
    if (spec.role) {
      return ensureCoworkerForRole(spec.role);
    }
    return { error: 'Each assignment must specify either role or coworker.' };
  }

  // Reserve budget, emit start telemetry, and run one coworker. All synchronous
  // setup runs before the first await so parallel callers launch together.
  async function runSingleAssignment({ spec, jobId, parentCallId, signal, emitFailureFrame = false, allowCreate = false }) {
    if (assignments >= 8) {
      const error = 'Assignment limit reached. Summarize the available results.';
      if (emitFailureFrame) {
        sendWs(ws, {
          type: 'worker_done',
          jobId,
          parentCallId: parentCallId || null,
          name: spec.coworker || spec.role || 'Coworker',
          status: 'error',
          durationMs: 0,
          error,
        });
      }
      return { error };
    }
    const resolved = resolveWorker(spec, { allowCreate });
    if (resolved.error) {
      if (emitFailureFrame) {
        sendWs(ws, {
          type: 'worker_done',
          jobId,
          parentCallId: parentCallId || null,
          name: spec.coworker || spec.role || 'Coworker',
          status: 'error',
          durationMs: 0,
          error: resolved.error,
        });
      }
      return { error: resolved.error };
    }

    assignments++;
    const { created, role: workerRole, avatarColor, worker } = resolved;
    worker.jobId = jobId;
    const startedAt = Date.now();

    try { touchAgent(worker.id); } catch { /* best-effort */ }
    activity.setActive(worker.id);
    activity.startJob({
      jobId,
      agentId: worker.id,
      name: worker.name,
      role: workerRole,
      avatarColor,
      model: worker.model,
      task: spec.task,
      temporary: false,
      created,
      parentId: CHIEF_ID,
      phase: 'starting',
      startedAt,
    });
    sendWs(ws, {
      type: 'worker_start',
      jobId,
      parentCallId: parentCallId || null,
      workerId: worker.id,
      agentId: worker.id,
      name: worker.name,
      role: workerRole,
      avatarColor,
      model: worker.model,
      task: spec.task,
      temporary: false,
      created,
      startedAt,
    });

    try {
      const response = await runWorker(worker, [{ role: 'user', content: spec.task }], ollamaUrl, 1, ws, null, null, MAX_SUB_ROUNDS, signal);
      const durationMs = Date.now() - startedAt;
      if (!response?.trim() || response === '(no response)' || response.startsWith('(agent reached max tool rounds') || response.startsWith('(worker turn halted:')) {
        const error = 'Worker did not produce a final answer.';
        sendWs(ws, {
          type: 'worker_done',
          jobId,
          parentCallId: parentCallId || null,
          workerId: worker.id,
          agentId: worker.id,
          name: worker.name,
          status: 'error',
          durationMs,
          error,
        });
        return {
          jobId,
          agentId: worker.id,
          name: worker.name,
          role: workerRole,
          avatarColor,
          model: worker.model,
          created,
          task: spec.task,
          durationMs,
          error,
        };
      }
      // Save completed work to the coworker's own thread so the user can open
      // them in the sidebar and continue the conversation with full context.
      try {
        saveSession(worker.id, newSessionId(), [
          { role: 'user', content: spec.task, timestamp: startedAt },
          { role: 'assistant', content: response, timestamp: Date.now() },
        ]);
      } catch { /* best-effort session recording */ }
      sendWs(ws, {
        type: 'worker_done',
        jobId,
        parentCallId: parentCallId || null,
        workerId: worker.id,
        agentId: worker.id,
        name: worker.name,
        status: 'done',
        durationMs,
        response,
      });
      return {
        jobId,
        agentId: worker.id,
        name: worker.name,
        role: workerRole,
        avatarColor,
        model: worker.model,
        created,
        task: spec.task,
        durationMs,
        response,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      if (signal?.aborted || err.name === 'AbortError') {
        sendWs(ws, {
          type: 'worker_done',
          jobId,
          parentCallId: parentCallId || null,
          workerId: worker.id,
          agentId: worker.id,
          name: worker.name,
          status: 'stopped',
          durationMs,
        });
        throw new DOMException('Assignment stopped', 'AbortError');
      }
      sendWs(ws, {
        type: 'worker_done',
        jobId,
        parentCallId: parentCallId || null,
        workerId: worker.id,
        agentId: worker.id,
        name: worker.name,
        status: 'error',
        durationMs,
        error: err.message,
      });
      return {
        jobId,
        agentId: worker.id,
        name: worker.name,
        role: workerRole,
        avatarColor,
        model: worker.model,
        created,
        task: spec.task,
        durationMs,
        error: err.message,
      };
    } finally {
      activity.endJob(jobId);
      activity.setIdle(worker.id);
    }
  }

  async function execute(tool, input, signal, toolCall = null) {
    // Normalize common local-model field aliases across Chief tools.
    let normalizedInput = input;
    const normalizeMemberList = (raw) => (Array.isArray(raw)
      ? raw.map(item => {
          if (typeof item === 'string') return item;
          if (item && typeof item === 'object') {
            return item.coworker || item.id || item.name || item.role || '';
          }
          return '';
        }).filter(Boolean)
      : raw);

    if (tool === 'run_parallel' && input && typeof input === 'object' && Array.isArray(input.assignments)) {
      normalizedInput = {
        ...input,
        assignments: input.assignments.map(item => {
          if (!item || typeof item !== 'object') return item;
          if (!item.role && !item.coworker && typeof item.name === 'string' && item.name.trim()) {
            return { ...item, role: item.name.trim() };
          }
          return item;
        }),
      };
    } else if (tool === 'create_group_chat' && input && typeof input === 'object') {
      const members = normalizeMemberList(input.members ?? input.coworkers ?? input.participants ?? input.member_ids);
      const roomName = (typeof input.name === 'string' && input.name.trim())
        ? input.name
        : (typeof input.title === 'string' && input.title.trim())
          ? input.title
          : (typeof input.topic === 'string' && input.topic.trim() ? input.topic.trim().slice(0, 80) : input.name);
      normalizedInput = {
        ...input,
        ...(roomName !== undefined ? { name: roomName } : {}),
        ...(members !== undefined ? { members } : {}),
      };
    } else if ((tool === 'update_group_chat' || tool === 'delete_group_chat') && input && typeof input === 'object') {
      const roomRef = input.room ?? input.room_id ?? input.id ?? (tool === 'delete_group_chat' ? input.name : undefined);
      normalizedInput = {
        ...input,
        ...(roomRef !== undefined ? { room: roomRef } : {}),
        ...(input.members !== undefined ? { members: normalizeMemberList(input.members) } : {}),
        ...(input.add_members !== undefined ? { add_members: normalizeMemberList(input.add_members) } : {}),
        ...(input.remove_members !== undefined ? { remove_members: normalizeMemberList(input.remove_members) } : {}),
      };
    } else if ((tool === 'get_coworker' || tool === 'update_coworker' || tool === 'delete_coworker') && input && typeof input === 'object') {
      const targetRef = input.coworker ?? input.agent_id ?? input.id ?? (tool !== 'update_coworker' ? input.name : undefined);
      normalizedInput = {
        ...input,
        ...(targetRef !== undefined ? { coworker: targetRef } : {}),
        ...(input.instructions === undefined && typeof input.system_prompt === 'string' ? { instructions: input.system_prompt } : {}),
        ...(input.role === undefined && typeof input.persona_role === 'string' ? { role: input.persona_role } : {}),
        ...(input.memory_md === undefined && typeof input.memory === 'string' ? { memory_md: input.memory } : {}),
      };
    } else if (tool === 'hire_coworker' && input && typeof input === 'object') {
      normalizedInput = {
        ...input,
        ...(input.instructions === undefined && typeof input.system_prompt === 'string' ? { instructions: input.system_prompt } : {}),
        ...(input.role === undefined && typeof input.persona_role === 'string' ? { role: input.persona_role } : {}),
        ...(input.memory_md === undefined && typeof input.memory === 'string' ? { memory_md: input.memory } : {}),
      };
    }
    const parsed = tools[tool][1].safeParse(normalizedInput);
    if (!parsed.success) return { error: parsed.error.issues.map(i => i.path.join('.') + ': ' + i.message).join(', ') };
    const args = parsed.data;
    signal?.throwIfAborted();
    if (tool === 'list_team') {
      return { coworkers: manageableTeam().map(a => ({
        id: a.id, name: a.name, role: a.persona_role, description: a.description.slice(0, 300),
        model: a.model, tools: a.tools, skills: a.skills, temperature: a.temperature, reasoning: a.reasoning,
      })) };
    }
    if (tool === 'list_models') {
      const grouped = await listAllModels();
      return {
        models: Object.values(grouped).flat().map(m => ({ id: m.id, provider: m.provider, source: m.source })),
      };
    }
    if (tool === 'get_coworker') {
      const lookup = matchManageableCoworker(args.coworker, { allowChief: true });
      if (lookup.error) return { error: lookup.error };
      const a = lookup.target;
      return {
        coworker: {
          id: a.id,
          name: a.name,
          role: a.persona_role,
          personality: a.personality,
          description: a.description,
          model: a.model,
          temperature: a.temperature,
          max_tokens: a.max_tokens,
          context_length: a.context_length,
          reasoning: a.reasoning,
          tools: a.tools,
          skills: a.skills,
          system_prompt: a.system_prompt,
          avatar_color: a.avatar_color,
          memory: readMemory(a.workspace),
        },
      };
    }
    if (tool === 'update_coworker') {
      const lookup = matchManageableCoworker(args.coworker, { allowChief: true });
      if (lookup.error) return { error: lookup.error };
      const target = lookup.target;
      if (args.name && args.name.toLowerCase() !== target.name.toLowerCase()
        && listAgents().some(a => a.id !== target.id && a.name.toLowerCase() === args.name.toLowerCase())) {
        return { error: `Another coworker is already named "${args.name}".` };
      }
      if (args.model) {
        const modelCheck = await checkRequestedModel(args.model);
        if (!modelCheck.ok) return { error: modelCheck.error };
      }
      const patch = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.role !== undefined) patch.persona_role = args.role;
      if (args.personality !== undefined) patch.personality = args.personality;
      if (args.description !== undefined) patch.description = args.description;
      if (args.model !== undefined) patch.model = args.model;
      if (args.instructions !== undefined) patch.system_prompt = args.instructions;
      if (args.tools !== undefined || args.add_tools !== undefined || args.remove_tools !== undefined) {
        let nextTools = args.tools !== undefined
          ? sanitizeAssignableTools(args.tools)
          : [...(target.tools || [])];
        if (args.add_tools?.length) {
          nextTools = Array.from(new Set([...nextTools, ...sanitizeAssignableTools(args.add_tools)]));
        }
        if (args.remove_tools?.length) {
          const drop = new Set(args.remove_tools);
          nextTools = nextTools.filter(t => !drop.has(t));
        }
        patch.tools = nextTools;
      }
      if (args.skills !== undefined) patch.skills = args.skills;
      if (args.temperature !== undefined) patch.temperature = args.temperature;
      if (args.max_tokens !== undefined) patch.max_tokens = args.max_tokens;
      if (args.context_length !== undefined) patch.context_length = args.context_length;
      if (args.reasoning !== undefined) patch.reasoning = args.reasoning;
      if (args.avatar_color !== undefined) patch.avatar_color = args.avatar_color;
      const updated = writeAgent(target.id, patch);
      if (args.memory_md !== undefined) writeAgentMemory(updated.workspace, args.memory_md);
      activity.agentsChanged(updated.id);
      return {
        updated: true,
        id: updated.id,
        name: updated.name,
        role: updated.persona_role,
        model: updated.model,
        tools: updated.tools,
        skills: updated.skills,
        temperature: updated.temperature,
        max_tokens: updated.max_tokens,
        context_length: updated.context_length,
        reasoning: updated.reasoning,
      };
    }
    if (tool === 'delete_coworker') {
      const lookup = matchManageableCoworker(args.coworker, { allowChief: false, matchRole: false });
      if (lookup.error) return { error: lookup.error };
      const target = lookup.target;
      deleteAgent(target.id);
      activity.agentsChanged(target.id);
      return { deleted: true, id: target.id, name: target.name };
    }
    if (tool === 'list_group_chats') {
      return {
        rooms: listRooms().map(r => ({
          id: r.id,
          name: r.name,
          topic: r.topic || '',
          url: `/room/${r.id}`,
          members: (r.members || []).map(m => ({ id: m.id, name: m.name, role: m.persona_role || '' })),
          message_count: r.message_count || 0,
        })),
      };
    }
    if (tool === 'create_group_chat') {
      if (roomsCreated >= 4) {
        return { error: 'Group chat creation limit reached for this message.' };
      }
      const memberIds = [];
      const seenIds = new Set();
      const newCoworkers = [];
      for (const entry of args.members) {
        const resolved = resolveWorker({ coworker: entry }, { allowCreate: true });
        if (resolved.error) return { error: resolved.error };
        if (!seenIds.has(resolved.worker.id)) {
          seenIds.add(resolved.worker.id);
          memberIds.push(resolved.worker.id);
        }
        if (resolved.created) {
          newCoworkers.push({ id: resolved.worker.id, name: resolved.worker.name, role: resolved.role });
        }
      }
      const room = createRoom({
        name: args.name,
        topic: args.topic || '',
        member_ids: memberIds,
      });
      roomsCreated++;
      return {
        created: true,
        room_id: room.id,
        name: room.name,
        topic: room.topic || '',
        url: `/room/${room.id}`,
        members: (room.members || []).map(m => ({
          id: m.id,
          name: m.name,
          role: m.persona_role || '',
          avatar_color: m.avatar_color || '#d97706',
        })),
        ...(newCoworkers.length ? { new_coworkers: newCoworkers } : {}),
      };
    }
    if (tool === 'update_group_chat') {
      const lookup = matchRoom(args.room);
      if (lookup.error) return { error: lookup.error };
      const existing = lookup.room;
      const newCoworkers = [];
      let memberIds = [...(existing.member_ids || [])];
      if (Array.isArray(args.members)) {
        memberIds = [];
        for (const entry of args.members) {
          const resolved = resolveWorker({ coworker: entry }, { allowCreate: true });
          if (resolved.error) return { error: resolved.error };
          if (!memberIds.includes(resolved.worker.id)) memberIds.push(resolved.worker.id);
          if (resolved.created) newCoworkers.push({ id: resolved.worker.id, name: resolved.worker.name, role: resolved.role });
        }
      }
      if (Array.isArray(args.add_members)) {
        for (const entry of args.add_members) {
          const resolved = resolveWorker({ coworker: entry }, { allowCreate: true });
          if (resolved.error) return { error: resolved.error };
          if (!memberIds.includes(resolved.worker.id)) memberIds.push(resolved.worker.id);
          if (resolved.created) newCoworkers.push({ id: resolved.worker.id, name: resolved.worker.name, role: resolved.role });
        }
      }
      if (Array.isArray(args.remove_members)) {
        const drop = new Set();
        for (const entry of args.remove_members) {
          const m = matchManageableCoworker(entry, { allowChief: false });
          if (m.target) drop.add(m.target.id);
          else drop.add(entry);
        }
        memberIds = memberIds.filter(id => !drop.has(id));
      }
      const updated = updateRoom(existing.id, {
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.topic !== undefined ? { topic: args.topic } : {}),
        member_ids: memberIds,
      });
      return {
        updated: true,
        room_id: updated.id,
        name: updated.name,
        topic: updated.topic || '',
        url: `/room/${updated.id}`,
        members: (updated.members || []).map(m => ({
          id: m.id,
          name: m.name,
          role: m.persona_role || '',
          avatar_color: m.avatar_color || '#d97706',
        })),
        ...(newCoworkers.length ? { new_coworkers: newCoworkers } : {}),
      };
    }
    if (tool === 'delete_group_chat') {
      const lookup = matchRoom(args.room);
      if (lookup.error) return { error: lookup.error };
      deleteRoom(lookup.room.id);
      return { deleted: true, room_id: lookup.room.id, name: lookup.room.name };
    }
    if (tool === 'hire_coworker') {
      if (listAgents().some(a => a.name.toLowerCase() === args.name.toLowerCase())) {
        return { error: 'That name is already in use. Check list_team.' };
      }
      if (hires >= 6) return { error: 'Hiring limit reached for this message.' };
      if (args.model) {
        const modelCheck = await checkRequestedModel(args.model);
        if (!modelCheck.ok) return { error: modelCheck.error };
      }
      const assignedRole = args.role || args.name;
      const requestedTools = args.tools !== undefined
        ? sanitizeAssignableTools(args.tools)
        : ['memory', ...newTools];
      const hire = writeAgent(null, {
        name: args.name,
        persona_role: assignedRole,
        description: args.description || assignedRole,
        personality: args.personality || '',
        avatar_color: args.avatar_color || specialistColor(assignedRole),
        system_prompt: args.instructions || `Work as a ${assignedRole}.`,
        model: args.model || chief.model,
        tools: requestedTools,
        skills: args.skills || [],
        temperature: args.temperature ?? chief.temperature,
        max_tokens: args.max_tokens ?? chief.max_tokens,
        context_length: args.context_length ?? chief.context_length,
        reasoning: args.reasoning ?? false,
      });
      if (args.memory_md !== undefined) writeAgentMemory(hire.workspace, args.memory_md);
      hires++;
      activity.agentsChanged(hire.id);
      return {
        hired: true,
        id: hire.id,
        name: hire.name,
        role: hire.persona_role,
        model: hire.model,
        tools: hire.tools,
        skills: hire.skills,
      };
    }

    if (tool === 'run_parallel') {
      const parentCallId = toolCall?.id || ('parallel-' + crypto.randomUUID());
      const launches = args.assignments.map((spec, idx) =>
        runSingleAssignment({
          spec,
          jobId: `${parentCallId}:${idx}`,
          parentCallId,
          signal,
          emitFailureFrame: true,
          allowCreate: true,
        }),
      );
      const settled = await Promise.allSettled(launches);
      const aborted = settled.find(s => s.status === 'rejected' && (s.reason?.name === 'AbortError' || signal?.aborted));
      if (aborted || signal?.aborted) {
        throw new DOMException('Assignment stopped', 'AbortError');
      }
      return {
        parallel: true,
        results: settled.map((s, idx) => {
          const spec = args.assignments[idx];
          if (s.status === 'fulfilled') {
            const r = s.value;
            return {
              ...(r.jobId ? { jobId: r.jobId } : {}),
              ...(r.agentId ? { agentId: r.agentId } : {}),
              name: r.name || spec.coworker || spec.role || 'Coworker',
              ...(r.role ? { role: r.role } : {}),
              ...(r.avatarColor ? { avatarColor: r.avatarColor } : {}),
              ...(r.model ? { model: r.model } : {}),
              ...(r.created ? { created: true } : {}),
              task: spec.task,
              status: r.error ? 'error' : 'done',
              ...(r.durationMs != null ? { durationMs: r.durationMs } : {}),
              ...(r.error ? { error: r.error } : { response: r.response }),
            };
          }
          return {
            name: spec.coworker || spec.role || 'Coworker',
            task: spec.task,
            status: 'error',
            error: s.reason?.message || 'Assignment failed',
          };
        }),
      };
    }

    const jobId = toolCall?.id || crypto.randomUUID();
    const spec = tool === 'delegate_task'
      ? { coworker: args.coworker, task: args.task }
      : { role: args.role, task: args.task };
    const res = await runSingleAssignment({
      spec,
      jobId,
      parentCallId: toolCall?.id || null,
      signal,
      allowCreate: tool === 'spawn_specialist',
    });
    if (res.error) {
      return res.name ? { name: res.name, error: res.error } : { error: res.error };
    }
    return { name: res.name, response: res.response };
  }

  return {
    guidance,
    definitions,
    handles: tool => Object.hasOwn(tools, tool),
    canRunInParallel: tool => PARALLEL_TOOLS.has(tool),
    async execute(tool, input, signal, toolCall = null) {
      try { return await execute(tool, input, signal, toolCall); }
      catch (err) {
        // A nested abort carries the worker's private partial transcript.
        // Never let the parent chat save that as the chief's conversation.
        if (signal?.aborted || err.name === 'AbortError') {
          throw new DOMException('Assignment stopped', 'AbortError');
        }
        return { error: err.message };
      }
    },
  };
}

module.exports = { chiefProfile, createChiefTurn };
