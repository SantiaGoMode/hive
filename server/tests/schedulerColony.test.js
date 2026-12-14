// scheduler.runSchedule colony-team branch — decoupled from Discord transport
// via server/lib/colonyLaunch.js.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const scheduler = require('../lib/scheduler');
const colonyLaunch = require('../lib/colonyLaunch');

const TEAM_ID = `team-sched-run-${Date.now()}`;
const SCH_ID = `sch-run-test-${Date.now()}`;
const orig = {};

function makeRow(extra = {}) {
  return { id: SCH_ID, agent_id: '', pipeline_id: null, team_id: TEAM_ID, label: 'Daily digest', cron_expr: '0 9 * * *', prompt: 'run the daily digest', enabled: 1, tools: '[]', ...extra };
}
function insertRow(extra = {}) {
  db.prepare('INSERT OR REPLACE INTO scheduled_runs (id, agent_id, pipeline_id, team_id, label, cron_expr, prompt, enabled, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(SCH_ID, '', null, TEAM_ID, 'Daily digest', '0 9 * * *', 'run the daily digest', 1, '[]');
  return makeRow(extra);
}
function readRow() {
  return db.prepare('SELECT last_output, last_error, run_count FROM scheduled_runs WHERE id=?').get(SCH_ID);
}

describe('scheduler colony-team branch', () => {
  before(() => {
    for (const fn of ['activeRunForTeam', 'launchTeamMission', 'queueTeamWork', 'resolveTeamLaunchModel']) {
      orig[fn] = colonyLaunch[fn];
    }
    colonyLaunch.resolveTeamLaunchModel = () => 'test-model';
  });
  after(() => {
    for (const fn of ['activeRunForTeam', 'launchTeamMission', 'queueTeamWork', 'resolveTeamLaunchModel']) {
      colonyLaunch[fn] = orig[fn];
    }
    db.prepare('DELETE FROM scheduled_runs WHERE id=?').run(SCH_ID);
  });
  beforeEach(() => { insertRow(); });

  it('launches a mission when the team is idle', async () => {
    let launched = null;
    colonyLaunch.activeRunForTeam = () => null;
    colonyLaunch.launchTeamMission = (teamId, prompt, opts) => { launched = { teamId, prompt, opts }; return { runId: 'run-xyz', item: { id: 'wi-1' } }; };
    await scheduler.runSchedule(makeRow());
    assert.equal(launched.teamId, TEAM_ID);
    assert.equal(launched.prompt, 'run the daily digest');
    assert.equal(launched.opts.model, 'test-model');
    assert.equal(launched.opts.source, 'schedule');
    const row = readRow();
    assert.match(row.last_output, /run-xyz/);
    assert.equal(row.last_error, null);
    assert.equal(row.run_count, 1);
  });

  it('queues work when the team is already running', async () => {
    colonyLaunch.activeRunForTeam = () => ({ id: 'run-live' });
    let launchCalled = false;
    colonyLaunch.launchTeamMission = () => { launchCalled = true; };
    colonyLaunch.queueTeamWork = () => ({ item: { id: 'wi-queued' } });
    await scheduler.runSchedule(makeRow());
    assert.equal(launchCalled, false);
    const row = readRow();
    assert.match(row.last_output, /queued work item wi-queued/);
    assert.equal(row.last_error, null);
  });

  it('records an error when no model is available', async () => {
    colonyLaunch.resolveTeamLaunchModel = () => null;
    colonyLaunch.activeRunForTeam = () => null;
    await scheduler.runSchedule(makeRow());
    const row = readRow();
    assert.match(row.last_error, /No model available/i);
    colonyLaunch.resolveTeamLaunchModel = () => 'test-model';
  });

  it('records the error message when launch throws', async () => {
    colonyLaunch.activeRunForTeam = () => null;
    colonyLaunch.launchTeamMission = () => { throw new Error('gate refused the model'); };
    await scheduler.runSchedule(makeRow());
    const row = readRow();
    assert.match(row.last_error, /gate refused the model/);
  });
});
