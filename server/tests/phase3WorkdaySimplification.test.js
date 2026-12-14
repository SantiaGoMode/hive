const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { RECIPES } = require('../lib/recipeRegistry');
const staff = require('../lib/staffDirectory');
const { writeAgent, readAgent, deleteAgent } = require('../lib/agentParser');
const { buildSystemPrompt } = require('../lib/systemPrompt');
const colonyJobs = require('../lib/colonyJobs');
const colonyLaunch = require('../lib/colonyLaunch');

describe('Phase 3 — focused catalog & retired profile pruning', () => {
  it('prunes unedited profiles from retired recipes while keeping customized and custom profiles', () => {
    assert.equal(RECIPES.sales_enablement, undefined);
    assert.equal(RECIPES.vendor_procurement, undefined);

    // Insert one unedited retired profile and one user-customized retired profile
    db.prepare(`
      INSERT OR REPLACE INTO staff_profiles
        (id, recipe_id, role_key, display_name, role, system_prompt, personality, skills, tools, avatar_color, seeded_prompt, seeded_tools)
      VALUES
        ('retired-unedited', 'sales_enablement', 'objection_handler', 'Retired Bot', 'Handler', 'SEED', '', '[]', '[]', '#000', 'SEED', '[]'),
        ('retired-custom', 'sales_enablement', 'pitch_strategist', 'Custom Bot', 'Strategist', 'MY CUSTOM PROMPT', '', '[]', '[]', '#000', 'SEED', '[]')
    `).run();

    try {
      staff.seedStaffProfiles();
      assert.equal(db.prepare("SELECT id FROM staff_profiles WHERE id='retired-unedited'").get(), undefined, 'unedited retired profile should be pruned');
      assert.ok(db.prepare("SELECT id FROM staff_profiles WHERE id='retired-custom'").get(), 'user-customized profile must be preserved');
    } finally {
      db.prepare("DELETE FROM staff_profiles WHERE id IN ('retired-unedited', 'retired-custom')").run();
    }
  });
});

describe('Phase 3 — Workday-for-Agents first-class personality & syncing', () => {
  it('stores personality on agents, injects it into buildSystemPrompt, and syncs it from staff profiles', () => {
    const agent = writeAgent(null, {
      name: 'Sam Rivera',
      persona_role: 'Staff Engineer',
      personality: 'Pragmatic, concise, and obsessed with reproducible tests.',
      system_prompt: 'Build reliable features.',
      model: 'anthropic/claude-sonnet-4-6',
    });
    try {
      const reloaded = readAgent(agent.id);
      assert.equal(reloaded.personality, 'Pragmatic, concise, and obsessed with reproducible tests.');

      const chatPrompt = buildSystemPrompt(reloaded, { mode: 'chat', memory: '' });
      assert.ok(chatPrompt.includes('[Personality & Voice]'));
      assert.ok(chatPrompt.includes('obsessed with reproducible tests'));

      const profile = staff.getProfileByRole('code_review', 'review_lead');
      const created = staff.createAgentFromProfile(profile.id, { model: 'anthropic/claude-sonnet-4-6' });
      assert.ok(created.agent.personality.length > 10, 'staff profile personality must sync onto linked agent');
      assert.ok(created.agent.skills.includes('Code Review'), 'staff profile skills must sync onto linked agent');
      deleteAgent(created.agent.id);
    } finally {
      deleteAgent(agent.id);
    }
  });
});

describe('Phase 3 — durable colonyJobs reaper & transport-agnostic colonyLaunch', () => {
  it('starts and stops the periodic colonyJobs lease reaper cleanly', () => {
    colonyJobs.start();
    colonyJobs.stopReaper();
    assert.equal(typeof colonyJobs.start, 'function');
    assert.equal(typeof colonyJobs.stopReaper, 'function');
  });

  it('resolveTeamLaunchModel finds a configured agent model without Discord', () => {
    const agent = writeAgent(null, {
      name: 'Mission Operator',
      persona_role: 'Operator',
      model: 'anthropic/claude-sonnet-4-6',
    });
    try {
      const model = colonyLaunch.resolveTeamLaunchModel('non-existent-team');
      assert.ok(typeof model === 'string' && model.length > 0);
    } finally {
      deleteAgent(agent.id);
    }
  });
});
