// Core transport-agnostic team mission launcher. Shared by the cron scheduler,
// Discord operator/bridge, and internal automation so core scheduling never
// depends on transport-specific modules like discord/*.
const db = require('../db');
const { stopColonyRun } = require('./colonyRunner');
const colonyRunService = require('./colonyRunService');
const colonyJobs = require('./colonyJobs');
const { getBus, hasBus } = require('./colonyBus');
const colonyModels = require('./colonyModels');
const colonyTeams = require('./colonyTeams');
const workItems = require('./colonyWorkItems');
const protocol = require('./colonyProtocol');
const { listAgents } = require('./agentParser');
const { activeRuns } = require('../routes/colony/shared');

function activeRunForTeam(teamId) {
  return db.prepare(
    "SELECT id, goal, created_at FROM colonies WHERE team_id=? AND status='running' ORDER BY created_at DESC LIMIT 1",
  ).get(teamId) || null;
}

// Resolve a launch model for unattended team schedules without requiring Discord:
// 1. Most recent successful/active run's model for this team
// 2. Any configured non-ephemeral agent's model (e.g. Operator or first staff agent)
function resolveTeamLaunchModel(teamId) {
  const lastRun = db.prepare(
    "SELECT model FROM colonies WHERE team_id=? AND COALESCE(model, '') <> '' ORDER BY created_at DESC LIMIT 1",
  ).get(teamId);
  if (lastRun?.model) return lastRun.model;

  const agents = listAgents();
  const preferred = agents.find(a => a.model && /operator/i.test(a.persona_role || a.name || ''))
    || agents.find(a => a.model);
  return preferred?.model || null;
}

function launchTeamMission(teamId, direction, { model, source = 'manual', matchReason = 'Mission launch' } = {}) {
  const team = colonyTeams.getTeam(teamId);
  if (!team) throw new Error('Colony team not found');
  const trimmed = String(direction || '').trim();
  if (!trimmed) throw new Error('The mission needs a direction');
  if (!model) throw new Error('No model available to run the mission');
  if (activeRunForTeam(team.id)) throw new Error('The team is already running a mission — send a direction instead');

  const gate = colonyModels.gatePlan({ operator: model }, team.cloud_enabled);
  if (!gate.ok) throw new Error(gate.error);

  const item = workItems.createWorkItem({
    teamId: team.id,
    source,
    direction: trimmed,
    status: 'queued',
    matchReason,
  });

  const colonyId = colonyRunService.createRun({
    goal: trimmed, model, recipeId: team.recipe_id,
    repoPath: team.repo_path || null,
    boardCard: null,
    cloudEnabled: team.cloud_enabled,
    githubReview: team.github_review,
    githubPublish: team.github_publish,
    modelPlan: null,
    reasoningMode: 'auto',
    teamId: team.id,
  }, { workItemId: item.id, direction: trimmed });

  return { runId: colonyId, item };
}

function queueTeamWork(teamId, direction, title = '', source = 'manual', matchReason = 'queued') {
  const team = colonyTeams.getTeam(teamId);
  if (!team) throw new Error('Colony team not found');
  const item = workItems.createWorkItem({
    teamId: team.id,
    source,
    title,
    direction: String(direction || '').trim(),
    status: 'queued',
    matchReason,
  });
  const open = workItems.listWorkItems(team.id, { statuses: ['queued'] });
  return { item, position: Math.max(1, open.findIndex(i => i.id === item.id) + 1) };
}

function sendDirection(colonyId, content, targetRole = null) {
  const colony = db.prepare('SELECT id, status FROM colonies WHERE id=?').get(colonyId);
  if (!colony) throw new Error('Run not found');
  if (colony.status !== 'running') throw new Error('Directions can only be sent to a running colony.');
  const trimmed = String(content || '').trim();
  if (!trimmed) throw new Error('Direction content is required');
  const info = db.prepare('INSERT INTO colony_directions (colony_id, content, target_role) VALUES (?, ?, ?)')
    .run(colony.id, trimmed, targetRole);
  protocol.writeBlackboard(colony.id, 'user', 'message', trimmed, {
    direction_id: info.lastInsertRowid, queued_for_operator: true, target_role: targetRole,
  });
  if (hasBus(colony.id)) {
    getBus(colony.id).emit('event', {
      type: 'direction_queued',
      direction: { id: info.lastInsertRowid, content: trimmed, target_role: targetRole },
    });
  }
  return { id: info.lastInsertRowid, status: 'queued' };
}

function stopTeamRun(teamId) {
  const active = activeRunForTeam(teamId);
  if (!active) return { stopped: false, message: 'No live run' };
  const stopped = stopColonyRun(active.id);
  const stoppedJob = colonyJobs.stop(active.id);
  const ac = activeRuns.get(active.id);
  if (ac) {
    try { ac.abort(); } catch { /* abort is best-effort */ }
    activeRuns.delete(active.id);
  }
  return { stopped: !!(stopped || stoppedJob || ac), runId: active.id };
}

module.exports = {
  activeRunForTeam,
  resolveTeamLaunchModel,
  launchTeamMission,
  queueTeamWork,
  sendDirection,
  stopTeamRun,
};
