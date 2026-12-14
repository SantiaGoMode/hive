const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { executeTool, getToolDefinitions, TOOLS } = require('../lib/tools/registry');
const mcpManager = require('../lib/mcpClient');
const sandbox = require('../lib/sandbox');
const { writeAgent, deleteAgent } = require('../lib/agentParser');
const { saveSession } = require('../lib/sessionWriter');
const { getSession, deleteSession } = require('../lib/sessionReader');
const { runChatLoop } = require('../lib/websocket');

describe('Phase 0 hardening — tool authorization & registry hygiene', () => {
  it('denies built-in tools outside the agent allowedTools set', async () => {
    const emptyAllowed = new Set();
    const res = await executeTool('list_agents', {}, 'agent-1', 'http://localhost:11434', 0, null, null, null, 6, null, null, emptyAllowed);
    assert.equal(res.policy_denied, true);
    assert.match(res.error, /not enabled for this agent/i);
  });

  it('denies MCP-prefixed tools outside the agent allowedTools set', async () => {
    const allowed = new Set(['list_agents']);
    const res = await executeTool('srv1__delete_repo', {}, 'agent-1', 'http://localhost:11434', 0, null, null, null, 6, null, null, allowed);
    assert.equal(res.policy_denied, true);
    assert.match(res.error, /not enabled for this agent/i);
  });

  it('keeps agent_tools.list_schedules and colony_operator.list_team_schedules distinct', () => {
    const agentToolNames = getToolDefinitions(['agent_tools']).map(t => t.function.name);
    const operatorToolNames = getToolDefinitions(['colony_operator']).map(t => t.function.name);
    assert.ok(agentToolNames.includes('list_schedules'), 'agent_tools must expose list_schedules');
    assert.ok(operatorToolNames.includes('list_team_schedules'), 'colony_operator must expose list_team_schedules');
    assert.ok(TOOLS.list_schedules && TOOLS.list_team_schedules);
  });
});

describe('Phase 0 hardening — MCP stdio env isolation', () => {
  it('strips host secrets from inherited process.env while preserving baseline vars and explicit config', () => {
    const fakeHostEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/tester',
      HIVE_AUTH_TOKEN: 'super-secret-hive-token',
      OPENAI_API_KEY: 'sk-live-openai',
      ANTHROPIC_API_KEY: 'sk-ant-live',
      GITHUB_TOKEN: 'ghp_secret',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
    };
    const env = mcpManager._test.buildSafeMcpEnv({ CUSTOM_FLAG: 'yes' }, fakeHostEnv);
    assert.equal(env.PATH, '/usr/bin:/bin');
    assert.equal(env.HOME, '/Users/tester');
    assert.equal(env.CUSTOM_FLAG, 'yes');
    assert.equal(env.HIVE_AUTH_TOKEN, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  });
});

describe('Phase 0 hardening — sandbox root & shell input guards', () => {
  it('refuses delete_file and move_file targeting workspace root "."', async () => {
    const agentId = `phase0-root-${Date.now()}`;
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-phase0-root-'));
    fs.writeFileSync(path.join(repoDir, 'keep.txt'), 'safe');
    sandbox.setAgentRepo(agentId, repoDir, { writable: true });
    try {
      const delDot = await executeTool('delete_file', { path: '.' }, agentId);
      assert.match(delDot.error, /workspace root/i);
      const delSlash = await executeTool('delete_file', { path: '/workspace/' }, agentId);
      assert.match(delSlash.error, /path required|workspace root/i);
      const moveDot = await executeTool('move_file', { from: '.', to: 'moved' }, agentId);
      assert.match(moveDot.error, /workspace root/i);
      assert.equal(fs.existsSync(path.join(repoDir, 'keep.txt')), true);
    } finally {
      sandbox.setAgentRepo(agentId, null);
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it('rejects shell metacharacters in install_package and non-integer ports in start_server/stop_server', async () => {
    const badPkg = await executeTool('install_package', { package: 'express; touch /tmp/pwn', manager: 'npm' }, 'phase0-pkg');
    assert.equal(badPkg.success, false);
    assert.match(badPkg.message, /Invalid package name/i);

    const badStart = await executeTool('start_server', { command: 'node app.js', port: '3000; id' }, 'phase0-port');
    assert.match(badStart.error, /Invalid port/i);

    const badStop = await executeTool('stop_server', { port: '8080; whoami' }, 'phase0-port');
    assert.match(badStop.error, /Invalid port/i);
  });
});

describe('Phase 0 hardening — session path traversal & Steward settings', () => {
  it('blocks path traversal session ids on save, read, and delete', () => {
    const agent = writeAgent(null, { name: 'Phase0 Session Guard', model: 'ollama/qwen3:8b' });
    const outsideFile = path.join(agent.workspace, 'escape.jsonl');
    fs.writeFileSync(outsideFile, '{"role":"user","content":"secret"}\n', 'utf8');
    try {
      assert.throws(() => saveSession(agent.id, '../escape', [{ role: 'user', content: 'overwrite' }]), /Invalid session id/i);
      assert.equal(getSession(agent.id, '../escape'), null);
      deleteSession(agent.id, '../escape');
      assert.equal(fs.existsSync(outsideFile), true);
    } finally {
      deleteAgent(agent.id);
    }
  });

  it('blocks Steward update_setting from mutating network/routing settings', async () => {
    for (const key of ['ollama_url', 'llm_gateway_url', 'ngrok_enabled', 'ngrok_domain', 'webhook_public_url']) {
      const res = await executeTool('update_setting', { key, value: 'http://evil.example' }, 'steward-test');
      assert.ok(res.error, `expected ${key} to be rejected`);
      assert.match(res.error, /not a writable setting/i);
    }
  });
});

describe('Phase 0 hardening — WebSocket chat loop skills & malformed JSON recovery', () => {
  it('auto-enables skills tool group when agent has attached skills and recovers from malformed tool args', async () => {
    let seenGroups = null;
    const ws = {
      OPEN: 1,
      readyState: 1,
      sent: [],
      send(s) { this.sent.push(JSON.parse(s)); },
    };
    let round = 0;
    const rounds = [
      [{ type: 'tool_call', call: { id: 'c1', function: { name: 'load_skill', arguments: '{not-valid-json' } } }, { type: 'done', reason: 'tool_calls' }],
      [{ type: 'content', delta: 'Recovered cleanly' }, { type: 'done', reason: 'stop' }],
    ];
    let execCalled = 0;
    await runChatLoop(ws, 'a-skill', [{ role: 'user', content: 'hi' }], 'test-model', null, {
      readAgent: () => ({ name: 'Skilled', tools: [], skills: ['code_review'], system_prompt: '', workspace: null }),
      getToolDefinitions: (groups) => { seenGroups = groups; return []; },
      executeTool: async () => { execCalled++; return { ok: true }; },
      saveSession: () => {},
      newSessionId: () => 'sess-phase0',
      readMemory: () => '',
      readShared: () => '',
      getOllamaUrl: () => 'http://localhost:11434',
      mcpManager: { clients: new Map(), isMcpTool: () => false, getServerName: () => null },
      activity: { setActive() {}, setIdle() {} },
      streamChat: () => (async function* () { for (const ev of rounds[round++] || []) yield ev; })(),
    });
    assert.ok(seenGroups.includes('skills'), 'skills group must be auto-enabled in chat mode');
    assert.equal(execCalled, 0, 'malformed JSON args should return tool error without calling executeTool');
    const toolResult = ws.sent.find(m => m.type === 'tool_result');
    assert.match(toolResult.result.error, /Invalid JSON tool arguments/i);
    assert.ok(ws.sent.some(m => m.type === 'done'));
  });
});
