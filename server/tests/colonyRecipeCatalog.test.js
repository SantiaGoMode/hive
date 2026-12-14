// Focused core recipe catalog (4 starter teams + custom_auto): recipe listing,
// strict/fan-in vs lightweight flows, staff seeding, drift repair, role metadata
// plumbing, operator prompts, and persona/skill integrity.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const db = require('../db');
const protocol = require('../lib/colonyProtocol');
const colonyModels = require('../lib/colonyModels');
const staff = require('../lib/staffDirectory');
const {
  listColonyRecipes, getColonyRecipe, isCodingRoleKey, buildRecipeWorkerConfigs, recipeOrchestratorPrompt,
} = require('../lib/colonyRecipes');
const { workerIsCoding, workerRepoAccess, workerNetwork } = require('../lib/colony/seeding');
const { mcpCategoriesForWorker } = require('../lib/colony/mcp');
const { RECIPES, validateRecipeDefinitions } = require('../lib/recipeRegistry');
const { SKILL_SEEDS, SKILL_SEEDS_V2, SKILL_SEEDS_V3 } = require('../lib/skillSeeds');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/colony', require('../routes/colony'));
  return app;
}
const app = buildApp();

const EXPECTED_ROLE_COUNTS = {
  development_team: 6,
  research_brief: 4,
  code_review: 5,
  business_strategy: 5,
};

const STRICT_RECIPES = ['development_team', 'research_brief', 'code_review'];
const LIGHTWEIGHT_RECIPES = ['business_strategy'];

const cleanupHandoffColonies = [];
after(() => {
  for (const id of cleanupHandoffColonies) {
    try { db.prepare('DELETE FROM colony_handoffs WHERE colony_id=?').run(id); } catch {}
  }
});

describe('canonical recipe registry', () => {
  it('validates every core starter recipe at module load', () => {
    assert.equal(validateRecipeDefinitions(RECIPES), RECIPES);
    assert.deepEqual(
      Object.keys(RECIPES).sort(),
      ['business_strategy', 'code_review', 'custom_auto', 'development_team', 'research_brief'],
    );
  });

  it('rejects malformed metadata before runtime seeding can consume it', () => {
    assert.throws(
      () => validateRecipeDefinitions({ broken: { id: 'other' } }),
      /key mismatch/,
    );
    assert.throws(
      () => validateRecipeDefinitions({
        broken: {
          id: 'broken', name: 'Broken', summary: 'Broken recipe', placeholder: 'Run it',
          execution_policy: { mode: 'unknown' }, roles: [{}],
        },
      }),
      /invalid execution policy/,
    );
  });
});

describe('focused recipe catalog — listing & flows', () => {
  it('serves the 4 core teams plus custom_auto from /api/colony/recipes with expected role counts', async () => {
    const res = await request(app).get('/api/colony/recipes').expect(200);
    const byId = new Map(res.body.map(r => [r.id, r]));
    for (const [id, count] of Object.entries(EXPECTED_ROLE_COUNTS)) {
      const r = byId.get(id);
      assert.ok(r, `recipe ${id} missing from /api/colony/recipes`);
      assert.equal(r.roles.length, count, `${id} expected ${count} roles`);
    }
    assert.ok(byId.has('custom_auto'));
  });

  it('keeps the /api/colony/recipes response shape free of internal role metadata', async () => {
    const res = await request(app).get('/api/colony/recipes').expect(200);
    for (const recipe of res.body) {
      for (const role of recipe.roles) {
        assert.equal(role.capabilities, undefined);
        assert.equal(role.repo_access, undefined);
        assert.equal(role.network, undefined);
      }
    }
  });

  it('every strict-flow role key exists in its recipe, and the flow covers all roles', () => {
    for (const rid of STRICT_RECIPES) {
      const recipe = getColonyRecipe(rid);
      const flow = protocol.getFlow(rid);
      assert.ok(Array.isArray(flow) && flow.length > 0, `${rid} missing strict flow`);
      const roleKeys = new Set(recipe.roles.map(r => r.key));
      const touched = new Set();
      for (const edge of flow) {
        assert.ok(roleKeys.has(edge.from), `${rid} flow references unknown role ${edge.from}`);
        assert.ok(roleKeys.has(edge.to), `${rid} flow references unknown role ${edge.to}`);
        touched.add(edge.from);
        touched.add(edge.to);
      }
      assert.equal(touched.size, roleKeys.size, `${rid} flow must touch all roles`);
    }
  });

  it('exposes /api/colony/recipes/:rid/flow for strict recipes and 404s lightweight recipes', async () => {
    for (const rid of STRICT_RECIPES) {
      const res = await request(app).get(`/api/colony/recipes/${rid}/flow`).expect(200);
      assert.ok(Array.isArray(res.body.flow) && res.body.flow.length > 0);
      assert.ok(Array.isArray(res.body.cards) && res.body.cards.length > 0);
    }
    for (const rid of LIGHTWEIGHT_RECIPES) {
      await request(app).get(`/api/colony/recipes/${rid}/flow`).expect(404);
      const completion = protocol.flowCompletion('no-such-colony', rid);
      assert.equal(completion.ok, true);
      assert.equal(completion.protocol, false);
    }
  });

  it('enforces handoff ordering on linear strict flows and fan-in completion on code_review', () => {
    const cid = `handoff-order-${Date.now()}`;
    cleanupHandoffColonies.push(cid);
    const bad = protocol.checkPreconditions(cid, 'research_brief', 'synthesizer', 'media_producer');
    assert.equal(bad.ok, false);
    assert.match(bad.reason, /source_critic/);

    const reviewEarly = protocol.checkPreconditions(cid, 'code_review', 'implementation_reviewer', 'review_synthesizer');
    assert.equal(reviewEarly.ok, true, 'code_review fan-in allows independent reviewers');
    const reviewEmpty = protocol.flowCompletion(cid, 'code_review');
    assert.equal(reviewEmpty.ok, false);

    protocol.recordHandoff(cid, {
      fromRole: 'implementation_reviewer',
      toRole: 'review_synthesizer',
      payload: { contract: 'Implementation Findings & Severities' },
      status: 'accepted',
    });
    const reviewPartial = protocol.flowCompletion(cid, 'code_review');
    assert.equal(reviewPartial.ok, true);
    assert.equal(reviewPartial.terminal_reached, false);
    assert.equal(reviewPartial.missing_edges.length, 3);
  });
});

describe('focused recipe catalog — staff seeding & drift repair', () => {
  it('seeds a staff profile for every role of every active recipe', () => {
    staff.seedStaffProfiles();
    for (const rid of Object.keys(EXPECTED_ROLE_COUNTS)) {
      const recipe = getColonyRecipe(rid);
      for (const role of recipe.roles) {
        const profile = staff.getProfileByRole(rid, role.key);
        assert.ok(profile, `missing staff profile for ${rid}/${role.key}`);
        assert.equal(profile.display_name, role.agent_name);
        assert.deepEqual(profile.tools, role.tools);
      }
    }
  });

  it('unedited profiles auto-sync when the recipe prompt changes (drift repair)', () => {
    const profile = staff.getProfileByRole('code_review', 'review_lead');
    assert.ok(profile);
    db.prepare("UPDATE staff_profiles SET system_prompt='OLD PROMPT', seeded_prompt='OLD PROMPT' WHERE id=?").run(profile.id);
    staff.seedStaffProfiles();
    const resynced = staff.getProfileByRole('code_review', 'review_lead');
    assert.match(resynced.system_prompt, /You are the Review Lead/);
    assert.equal(resynced.prompt_customized, false);
  });

  it('customized profiles are preserved by the drift sync', () => {
    const profile = staff.getProfileByRole('code_review', 'implementation_reviewer');
    db.prepare("UPDATE staff_profiles SET system_prompt='USER CUSTOM PROMPT' WHERE id=?").run(profile.id);
    staff.seedStaffProfiles();
    const after2 = staff.getProfileByRole('code_review', 'implementation_reviewer');
    assert.equal(after2.system_prompt, 'USER CUSTOM PROMPT');
    assert.equal(after2.prompt_customized, true);
    staff.resetProfileToRecipe(profile.id, ['system_prompt']);
  });
});

describe('focused recipe catalog — role metadata plumbing & prompts', () => {
  it('capability metadata drives coding-model choice and role helpers', () => {
    const grouped = {
      ollama: [
        { id: 'llama3.1:70b', provider: 'ollama', name: 'llama3.1:70b', source: 'live', tools: true },
        { id: 'qwen2.5-coder:14b', provider: 'ollama', name: 'qwen2.5-coder:14b', source: 'live', tools: true },
      ],
    };
    const crPlan = colonyModels.proposeModelPlan(getColonyRecipe('code_review'), grouped, { cloudEnabled: false });
    assert.equal(crPlan.implementation_reviewer, 'qwen2.5-coder:14b');
    assert.equal(crPlan.review_synthesizer, 'llama3.1:70b');

    const bizPlan = colonyModels.proposeModelPlan(getColonyRecipe('business_strategy'), grouped, { cloudEnabled: false });
    for (const role of getColonyRecipe('business_strategy').roles) {
      assert.equal(bizPlan[role.key], 'llama3.1:70b');
    }

    assert.equal(isCodingRoleKey('code_review', 'implementation_reviewer'), true);
    assert.equal(isCodingRoleKey('code_review', 'review_synthesizer'), false);
    assert.equal(isCodingRoleKey('development_team', 'software_developer'), true);
  });

  it('worker configs carry metadata controlling repo access, network, MCP, and operator prompts', () => {
    const crWorkers = buildRecipeWorkerConfigs(getColonyRecipe('code_review'), 'Review PR #1', 'test-model');
    const testRev = crWorkers.find(w => w.role_key === 'test_reviewer');
    const synth = crWorkers.find(w => w.role_key === 'review_synthesizer');
    assert.equal(workerIsCoding(testRev), true);
    assert.equal(workerRepoAccess(testRev), 'read');
    assert.equal(workerNetwork(testRev), 'bridge');
    assert.deepEqual(mcpCategoriesForWorker(testRev), ['code']);
    assert.equal(workerRepoAccess(synth), null);

    const bizWorkers = buildRecipeWorkerConfigs(getColonyRecipe('business_strategy'), 'Evaluate pricing', 'test-model');
    const analyst = bizWorkers.find(w => w.role_key === 'market_analyst');
    assert.deepEqual(mcpCategoriesForWorker(analyst), ['research']);

    const crPrompt = recipeOrchestratorPrompt('Review PR', 'test-model', getColonyRecipe('code_review'), crWorkers);
    assert.ok(crPrompt && crPrompt.includes('review_synthesizer'));
    const bizPrompt = recipeOrchestratorPrompt('Strategy', 'test-model', getColonyRecipe('business_strategy'), bizWorkers);
    assert.ok(bizPrompt && bizPrompt.includes('Expected artifacts'));
    assert.equal(recipeOrchestratorPrompt('Custom', 'test-model', getColonyRecipe('custom_auto'), []), null);
  });
});

describe('focused recipe catalog — personas & skills catalog', () => {
  it('every seeded role declares a personality and valid skill assignments', () => {
    const catalogNames = new Set(db.prepare('SELECT name FROM skills').all().map(r => r.name));
    for (const summary of listColonyRecipes()) {
      const recipe = getColonyRecipe(summary.id);
      for (const role of recipe.roles || []) {
        const profile = staff.getProfileByRole(recipe.id, role.key);
        assert.ok(profile.personality && profile.personality.trim().length > 10, `${recipe.id}/${role.key} missing personality`);
        assert.ok(Array.isArray(profile.skills) && profile.skills.length > 0, `${recipe.id}/${role.key} missing skills`);
        for (const s of profile.skills) {
          assert.ok(catalogNames.has(s), `${recipe.id}/${role.key} skill "${s}" missing from skills catalog`);
        }
      }
    }
  });

  it('skill names are unique across catalog batches and seeded into the DB', () => {
    const all = [...SKILL_SEEDS, ...SKILL_SEEDS_V2, ...SKILL_SEEDS_V3].map(s => s.name);
    assert.equal(new Set(all).size, all.length);
  });

  it('backfills stale empty personas once and preserves deliberate clears', () => {
    const fresh = staff.getProfileByRole('business_strategy', 'financial_modeler');
    assert.match(fresh.personality, /assumptions/i);

    db.prepare("UPDATE staff_profiles SET personality='', skills=json_array(role) WHERE recipe_id='business_strategy' AND role_key='financial_modeler'").run();
    db.prepare("DELETE FROM app_settings WHERE key='staff_personas_seeded_v2'").run();
    staff.seedStaffProfiles();
    const backfilled = staff.getProfileByRole('business_strategy', 'financial_modeler');
    assert.match(backfilled.personality, /assumptions/i);

    db.prepare("UPDATE staff_profiles SET personality='' WHERE recipe_id='business_strategy' AND role_key='financial_modeler'").run();
    staff.seedStaffProfiles();
    const cleared = staff.getProfileByRole('business_strategy', 'financial_modeler');
    assert.equal(cleared.personality, '');

    db.prepare("DELETE FROM app_settings WHERE key='staff_personas_seeded_v2'").run();
    staff.seedStaffProfiles();
  });
});
