// Thin Discord bridge facade over core colonyLaunch.js so Discord operator
// tools and commands keep their existing import path and default match reasons.
const core = require('../colonyLaunch');

function launchTeamMission(teamId, direction, opts = {}) {
  return core.launchTeamMission(teamId, direction, {
    matchReason: 'Discord thread instruction',
    ...opts,
  });
}

function queueTeamWork(teamId, direction, title = '') {
  return core.queueTeamWork(teamId, direction, title, 'manual', 'queued from Discord');
}

module.exports = {
  activeRunForTeam: core.activeRunForTeam,
  launchTeamMission,
  queueTeamWork,
  sendDirection: core.sendDirection,
  stopTeamRun: core.stopTeamRun,
};
