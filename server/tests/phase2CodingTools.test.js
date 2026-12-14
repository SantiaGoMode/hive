const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sandbox = require('../lib/sandbox');
const { executeTool, capabilityError } = require('../lib/tools/registry');
const { gitCreateBranchWorktree, gitRemoveReviewWorktree } = require('../lib/colony/git');
const { readRepoGuidelines, REPO_GUIDELINE_FILES } = require('../lib/codingGuidelines');
const { createColony } = require('../lib/colony/persistence');
const { seedRecipeWorkers, createOrchestrator } = require('../lib/colony/seeding');
const { getColonyRecipe } = require('../lib/colonyRecipes');
const db = require('../db');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

describe('Phase 2 — modern coding tools (edit_file, windowed read_file, grep, glob, dotfiles)', () => {
  it('supports targeted edit_file with uniqueness checks, replace_all, and diff output', async () => {
    const agentId = `phase2-edit-${Date.now()}`;
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-phase2-edit-'));
    sandbox.setAgentRepo(agentId, repo, { writable: true });
    try {
      fs.writeFileSync(path.join(repo, 'app.js'), 'const a = 1;\nconst b = 1;\nconsole.log(a + b);\n', 'utf8');

      // Ambiguous match without replace_all fails with clear guidance
      const ambiguous = await executeTool('edit_file', { path: 'app.js', old_string: '= 1;', new_string: '= 2;' }, agentId);
      assert.match(ambiguous.error, /Found 2 occurrences/i);

      // Unique match succeeds and returns compact diff
      const ok = await executeTool('edit_file', { path: 'app.js', old_string: 'const a = 1;', new_string: 'const a = 42;' }, agentId);
      assert.equal(ok.success, true);
      assert.equal(ok.replacements, 1);
      assert.match(ok.diff, /- const a = 1;/);
      assert.match(ok.diff, /\+ const a = 42;/);
      assert.equal(fs.readFileSync(path.join(repo, 'app.js'), 'utf8'), 'const a = 42;\nconst b = 1;\nconsole.log(a + b);\n');

      // replace_all replaces every occurrence
      const all = await executeTool('edit_file', { path: 'app.js', old_string: 'const ', new_string: 'let ', replace_all: true }, agentId);
      assert.equal(all.success, true);
      assert.equal(all.replacements, 2);

      // Read-only mount blocks edit_file
      sandbox.setAgentRepo(agentId, repo, { writable: false });
      const ro = await executeTool('edit_file', { path: 'app.js', old_string: 'let a', new_string: 'var a' }, agentId);
      assert.match(ro.error, /read-only repository/i);
    } finally {
      sandbox.setAgentRepo(agentId, null);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('supports windowed line-numbered read_file and reads past 16KB', async () => {
    const agentId = `phase2-read-${Date.now()}`;
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-phase2-read-'));
    sandbox.setAgentRepo(agentId, repo, { writable: true });
    try {
      const lines = Array.from({ length: 500 }, (_, i) => `line_${i + 1}: ${'x'.repeat(45)}`);
      fs.writeFileSync(path.join(repo, 'big.txt'), lines.join('\n'), 'utf8');

      const win = await executeTool('read_file', { path: 'big.txt', start_line: 490, end_line: 495 }, agentId);
      assert.equal(win.start_line, 490);
      assert.equal(win.end_line, 495);
      assert.equal(win.total_lines, 500);
      assert.ok(win.content.includes('490: line_490:'));
      assert.ok(win.content.includes('495: line_495:'));
    } finally {
      sandbox.setAgentRepo(agentId, null);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('supports grep, glob, and dotfile visibility while skipping .git and node_modules', async () => {
    const agentId = `phase2-search-${Date.now()}`;
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-phase2-search-'));
    sandbox.setAgentRepo(agentId, repo, { writable: true });
    try {
      fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
      fs.mkdirSync(path.join(repo, '.git'), { recursive: true });

      fs.writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'name: CI\nrun: npm test\n');
      fs.writeFileSync(path.join(repo, '.env.example'), 'API_KEY=\n');
      fs.writeFileSync(path.join(repo, 'src', 'auth.js'), 'function verifyToken() { return true; }\n');
      fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'function verifyToken() {}\n');
      fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');

      const g = await executeTool('grep', { pattern: 'verifyToken', glob: '*.js' }, agentId);
      assert.equal(g.total_matches, 1);
      assert.equal(g.matches[0].file, 'src/auth.js');
      assert.equal(g.matches[0].line, 1);

      const gl = await executeTool('glob', { pattern: '.github/workflows/*.yml' }, agentId);
      assert.deepEqual(gl.files, ['.github/workflows/ci.yml']);

      const listed = await executeTool('list_files', {}, agentId);
      assert.ok(listed.files.includes('.env.example'), 'list_files must surface dotfiles like .env.example');
      assert.ok(!listed.files.some(f => f.includes('node_modules') || f.startsWith('.git/')));
    } finally {
      sandbox.setAgentRepo(agentId, null);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('allows read-only shell inspection under repo_read=true, repo_write=false while blocking edits', () => {
    const roCtx = { capabilities: { repo_read: true, repo_write: false, artifact_write: true } };
    assert.equal(capabilityError('shell', roCtx), null);
    assert.ok(capabilityError('edit_file', roCtx));
    assert.ok(capabilityError('write_file', roCtx));
  });

  it('recognizes CLAUDE.md in readRepoGuidelines', () => {
    assert.ok(REPO_GUIDELINE_FILES.includes('CLAUDE.md'));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-claude-md-'));
    try {
      fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'Always run vitest before committing.\n', 'utf8');
      const block = readRepoGuidelines(repo);
      assert.ok(block.includes('[Project CLAUDE.md'));
      assert.ok(block.includes('Always run vitest'));
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('Phase 2 — writable colony git worktrees & crash-recovery worker reuse', () => {
  it('creates an isolated branch worktree without stashing or switching the live checkout', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-worktree-src-'));
    let wt = null;
    try {
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.email', 'test@example.com');
      git(repo, 'config', 'user.name', 'Hive Test');
      fs.writeFileSync(path.join(repo, 'index.js'), 'console.log("v1");\n', 'utf8');
      git(repo, 'add', 'index.js');
      git(repo, 'commit', '-m', 'init');

      // Leave uncommitted local work on main
      fs.writeFileSync(path.join(repo, 'wip.txt'), 'user uncommitted edits\n', 'utf8');

      wt = gitCreateBranchWorktree(repo, 'colony-test-branch');
      assert.equal(git(repo, 'branch', '--show-current'), 'main', 'source repo must stay on main');
      assert.equal(fs.readFileSync(path.join(repo, 'wip.txt'), 'utf8'), 'user uncommitted edits\n', 'source wip untouched');
      assert.equal(git(wt.path, 'branch', '--show-current'), 'colony-test-branch');

      // Commit inside the isolated worktree
      fs.writeFileSync(path.join(wt.path, 'index.js'), 'console.log("v2");\n', 'utf8');
      git(wt.path, 'add', 'index.js');
      git(wt.path, 'commit', '-m', 'colony work');

      // Removing the temporary worktree preserves the branch & commit in the source repo
      gitRemoveReviewWorktree(repo, wt);
      wt = null;
      assert.equal(git(repo, 'branch', '--show-current'), 'main');
      assert.equal(git(repo, 'show', 'colony-test-branch:index.js'), 'console.log("v2");');
    } finally {
      if (wt) gitRemoveReviewWorktree(repo, wt);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('reuses existing worker and orchestrator IDs when a colony run is recovered', () => {
    const colonyId = createColony('Recover test', 'ollama/qwen3:8b', 'code_review');
    const recipe = getColonyRecipe('code_review');
    const row = db.prepare('SELECT * FROM colonies WHERE id=?').get(colonyId);
    const modelPlan = { operator: 'ollama/qwen3:8b' };
    for (const r of recipe.roles) modelPlan[r.key] = 'ollama/qwen3:8b';

    const workers1 = [];
    seedRecipeWorkers({
      colonyId, row, recipe, modelPlan, teamRow: null, memorySection: '',
      reasoningDecision: { by_role: {} }, workerReasoningDefault: false,
      reasoningByAgentId: new Map(), recipeWorkers: workers1, addEntry: () => {},
    });
    const orch1 = createOrchestrator({
      colonyId, row, recipe, recipeWorkers: workers1, operatorModel: 'ollama/qwen3:8b',
      memorySection: '', reasoningByAgentId: new Map(), addEntry: () => {}, onEvent: () => {},
    });

    // Reload colony row (now carrying persisted agent_ids & orchestrator_id) and re-seed as recovery
    const recoveredRow = db.prepare('SELECT * FROM colonies WHERE id=?').get(colonyId);
    const workers2 = [];
    seedRecipeWorkers({
      colonyId, row: recoveredRow, recipe, modelPlan, teamRow: null, memorySection: '',
      reasoningDecision: { by_role: {} }, workerReasoningDefault: false,
      reasoningByAgentId: new Map(), recipeWorkers: workers2, addEntry: () => {},
    });
    const orch2 = createOrchestrator({
      colonyId, row: recoveredRow, recipe, recipeWorkers: workers2, operatorModel: 'ollama/qwen3:8b',
      memorySection: '', reasoningByAgentId: new Map(), addEntry: () => {}, onEvent: () => {},
    });

    assert.deepEqual(workers2.map(w => w.id), workers1.map(w => w.id), 'recovered run must reuse worker IDs so colony_agent_histories stay attached');
    assert.equal(orch2.id, orch1.id, 'recovered run must reuse orchestrator ID');
  });
});
