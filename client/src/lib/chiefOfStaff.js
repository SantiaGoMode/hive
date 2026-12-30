export const CHIEF_ID = 'chief-of-staff';
export const CHIEF_PLACEHOLDER = {
  id: CHIEF_ID, name: 'Chief of Staff', persona_role: 'Team lead', avatar_color: '#d97706',
};

export const WORKER_TOOL_NAMES = new Set(['delegate_task', 'spawn_specialist', 'run_parallel']);

export function isWorkerTool(name) {
  return WORKER_TOOL_NAMES.has(name);
}

// Prefer verified local tool support. Older Ollama servers may omit capabilities.
// Cloud suggestions with no configured key are never usable defaults.
export function chiefModels(models) {
  const local = (models?.ollama || []).filter(m => m.chat !== false && m.tools !== false);
  const cloud = ['anthropic', 'openai', 'gemini'].flatMap(provider =>
    (models?.[provider] || []).filter(m => m.source === 'live' && m.tools !== false));
  return [...local.filter(m => m.tools), ...local.filter(m => !m.tools), ...cloud];
}

export function formatJobPhase(phase, currentTool) {
  if (phase === 'tool' && currentTool) return `Running ${currentTool}…`;
  if (phase === 'writing') return 'Writing…';
  if (phase === 'thinking') return 'Thinking…';
  if (phase === 'done') return 'Done';
  if (phase === 'error') return 'Failed';
  if (phase === 'stopped') return 'Stopped';
  return 'Starting…';
}

export function summarizeToolArg(args) {
  if (!args || typeof args !== 'object') return '';
  const candidate = args.query ?? args.q ?? args.url ?? args.path ?? args.command ?? args.cmd ?? args.name;
  if (typeof candidate !== 'string' || !candidate.trim()) return '';
  const clean = candidate.trim().replace(/\s+/g, ' ');
  return clean.length > 48 ? `${clean.slice(0, 48).trimEnd()}…` : clean;
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, Number(ms) || 0) / 1000;
  if (totalSec < 10) return `${totalSec.toFixed(1)}s`;
  if (totalSec < 60) return `${Math.round(totalSec)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  return `${mins}m ${secs}s`;
}

export function shortModelLabel(modelId = '') {
  const s = String(modelId || '').trim();
  const slash = s.indexOf('/');
  return slash > 0 ? s.slice(slash + 1) : s;
}
