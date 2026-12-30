// Single source of truth for the shared identity + memory scaffold that both the
// WebSocket chat loop (server/lib/websocket.js, runChatLoop) and the non-streaming
// agent tool-loop (server/lib/agentRunner.js, runAgentOnce) prepend to every system
// prompt (#30). Before this helper the two sites hand-assembled overlapping
// identity/memory text that could drift apart.
//
// The two call sites differ intentionally and the helper preserves those
// differences byte-for-byte via `mode`:
//   - mode 'chat'  (WebSocket): identity anchor includes a "hello" self-intro line
//     and a FORMATTING block; memory is labelled "[Your memory from previous
//     sessions]". The chat site appends its own shared-blackboard + tool sections
//     AFTER this scaffold.
//   - mode 'agent' (colony/pipeline/sub-agent): a leaner identity anchor with no
//     hello/formatting lines; memory is labelled "[Memory from previous sessions]".
//     The agent site uses this scaffold as the complete system prompt.
//
// This helper only owns the genuinely-shared identity + user-prompt + memory block.
// Anything context-specific (chat formatting extras live in the anchor here; shared
// blackboard and tool-catalogue guidance stay in websocket.js) is deliberately left
// to the caller so both sites keep producing exactly the prompt they produce today.

const { renderSkillsManifest } = require('./skillsBlock');

const DEFAULT_USER_PROMPT = 'Be helpful, direct, and concise.';

// Per-agent skills from the catalog (agents.skills), rendered for every
// surface that goes through this scaffold: chat, pipelines, schedules,
// sub-agents. Staff-profile skills are injected separately by staffDirectory.
// Only a lean manifest (names + descriptions) goes in — the agent pulls each
// skill's full body on demand with load_skill, so unused skills never cost
// context. agentRunner grants the skills loader whenever agent.skills is set.
function skillsSection(agent) {
  const block = renderSkillsManifest(agent?.skills);
  return block ? `\n\n---\n[Skills]\n${block}\n---` : '';
}

function personalitySection(agent, userPrompt = '') {
  const p = String(agent?.personality || '').trim();
  if (!p) return '';
  if (userPrompt.includes(p)) return '';
  return `\n\n---\n[Personality & Voice]\n${p}\n---`;
}

function formatCurrentDate(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const iso = `${year}-${month}-${day}`;
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(d);
    return `${formatted} (${iso})`;
  } catch {
    return iso;
  }
}

// Build the identity + memory system-prompt scaffold for `agent`.
//   agent       — parsed agent object ({ name, id, system_prompt, workspace, ... }).
//   mode        — 'chat' (WebSocket richer anchor) or 'agent' (leaner colony anchor).
//   agentId     — fallback name/id when agent.name is missing (chat passes the socket's
//                 agentId; agent mode falls back to agent.id like the original code).
//   memory      — pre-read memory string (call sites already read it via their own
//                 readMemory dependency, so we accept it rather than re-reading here).
//   currentDate — optional formatted date string (from formatCurrentDate()) injected on
//                 live turns so agents never default to stale training-cutoff years.
function buildSystemPrompt(agent, { mode = 'chat', agentId = null, memory = '', currentDate = null } = {}) {
  const agentName = agent?.name || agentId || agent?.id;
  const roleClause = agent?.persona_role ? `, ${agent.persona_role}` : '';
  const userPrompt = agent?.system_prompt?.trim() || '';
  const dateLine = currentDate
    ? `Today's date is ${currentDate}. Always use this as the current date for "today", "tomorrow", "this week", and time-sensitive web searches.\n`
    : '';

  let identityAnchor;
  let memoryBlock;

  if (mode === 'chat') {
    identityAnchor =
      `You are ${agentName}${roleClause}, an AI coworker in Hive.\n` +
      `Stay in character as ${agentName}; do not identify yourself as an underlying model or vendor.\n` +
      dateLine +
      `Match the user's tone and depth: keep casual or brief messages natural and conversational, ` +
      `and use markdown (headers, lists, bold key terms, code blocks) when it genuinely helps structure multi-part, analytical, or technical replies.\n\n`;

    memoryBlock = memory
      ? `\n\n---\n[Your memory from previous sessions]\n${memory}\n---`
      : '';

    return identityAnchor + (userPrompt || DEFAULT_USER_PROMPT) + personalitySection(agent, userPrompt) + skillsSection(agent) + memoryBlock;
  }

  // mode === 'agent'
  identityAnchor =
    `You are ${agentName}${roleClause}, an AI coworker running in Hive.\n` +
    `Do not identify yourself as any underlying model or company.\n` +
    dateLine +
    `\n`;

  memoryBlock = memory
    ? `\n\n---\n[Memory from previous sessions]\n${memory}\n---`
    : '';

  return identityAnchor + (userPrompt || DEFAULT_USER_PROMPT) + personalitySection(agent, userPrompt) + skillsSection(agent) + memoryBlock;
}

module.exports = { buildSystemPrompt, formatCurrentDate, DEFAULT_USER_PROMPT };
