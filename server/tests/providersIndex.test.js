// Direct tests for the native provider dispatcher (server/lib/providers/index.js).
// Covers:
//   • keyFor / hasKey — env-first key resolution + env: references
//   • getModel routing — direct Anthropic/OpenAI/Gemini + local Ollama
//   • buildProviderCallConfig — Anthropic prompt caching & extended thinking,
//     OpenAI reasoning effort & temperature suppression, Gemini thinkingConfig,
//     Ollama num_ctx
//   • ollamaCapabilities — URL-scoped cache key + short retry TTL on failure
//   • streamChat abort race — pre-aborted & mid-stream abort reject with AbortError
//   • sanitizeModelText / isBlankReasoning — Ollama harmony control-token helpers

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const db = require('../db');
const providers = require('../lib/providers');
const ollamaCaps = require('../lib/providers/ollamaCapabilities');
const { invalidateSettingsCache } = require('../lib/config');

const {
  keyFor, hasKey, getModel, buildProviderCallConfig, isOpenAIReasoningModel, streamChat,
} = providers;

const ENV_KEYS = [
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'TEST_SECRET_REF',
];
const SETTING_KEYS = [
  'ollama_url', 'anthropic_api_key', 'openai_api_key', 'gemini_api_key',
];

let savedEnv;

function setSetting(key, value) {
  db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  invalidateSettingsCache(key);
}
function clearSetting(key) {
  db.prepare('DELETE FROM app_settings WHERE key=?').run(key);
  invalidateSettingsCache(key);
}

function resetState() {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const k of SETTING_KEYS) clearSetting(k);
}

before(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
});
beforeEach(resetState);
after(() => {
  resetState();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// ── keyFor / hasKey ──────────────────────────────────────────────────────────

describe('keyFor', () => {
  it('returns null when neither env nor DB has a key', () => {
    assert.equal(keyFor('anthropic'), null);
  });

  it('reads a literal key from the DB setting', () => {
    setSetting('openai_api_key', 'sk-db-openai');
    assert.equal(keyFor('openai'), 'sk-db-openai');
  });

  it('prefers the env var over the DB setting', () => {
    setSetting('anthropic_api_key', 'sk-db-anthropic');
    process.env.ANTHROPIC_API_KEY = 'sk-env-anthropic';
    assert.equal(keyFor('anthropic'), 'sk-env-anthropic');
  });

  it('resolves an env: reference stored in the DB', () => {
    setSetting('gemini_api_key', 'env:TEST_SECRET_REF');
    process.env.TEST_SECRET_REF = 'sk-gemini-ref';
    assert.equal(keyFor('gemini'), 'sk-gemini-ref');
  });

  it('memoizes DB setting reads until invalidated', () => {
    setSetting('openai_api_key', 'sk-first-openai');
    assert.equal(keyFor('openai'), 'sk-first-openai');

    db.prepare('UPDATE app_settings SET value=? WHERE key=?').run('sk-second-openai', 'openai_api_key');
    assert.equal(keyFor('openai'), 'sk-first-openai');

    invalidateSettingsCache('openai_api_key');
    assert.equal(keyFor('openai'), 'sk-second-openai');
  });
});

describe('hasKey', () => {
  it('is always true for ollama (local, no key needed)', () => {
    assert.equal(hasKey('ollama'), true);
  });

  it('reflects whether a direct cloud key is present', () => {
    assert.equal(hasKey('openai'), false);
    setSetting('openai_api_key', 'sk-openai');
    assert.equal(hasKey('openai'), true);
  });
});

// ── getModel routing ──────────────────────────────────────────────────────────

describe('getModel', () => {
  it('throws a clear error for a cloud provider with no key', () => {
    assert.throws(() => getModel('anthropic', 'claude-sonnet-4-6'), /API key not set/i);
    assert.throws(() => getModel('openai', 'gpt-5'), /API key not set/i);
    assert.throws(() => getModel('gemini', 'gemini-2.5-pro'), /API key not set/i);
  });

  it('builds direct native cloud models when a key is set', () => {
    setSetting('anthropic_api_key', 'sk-anthropic');
    setSetting('openai_api_key', 'sk-openai');
    setSetting('gemini_api_key', 'sk-gemini');
    assert.ok(getModel('anthropic', 'claude-sonnet-4-6'));
    assert.ok(getModel('openai', 'gpt-5'));
    assert.ok(getModel('gemini', 'gemini-2.5-pro'));
  });

  it('always builds an ollama model (local, no key required)', () => {
    assert.ok(getModel('ollama', 'llama3.1:8b'));
  });
});

// ── Native provider call config (prompt caching + frontier reasoning) ─────────

describe('buildProviderCallConfig', () => {
  it('enables Anthropic ephemeral prompt caching by default', () => {
    const cfg = buildProviderCallConfig('anthropic', 'claude-sonnet-4-6', { temperature: 0.5, num_predict: 4096 });
    assert.equal(cfg.temperature, 0.5);
    assert.equal(cfg.maxOutputTokens, 4096);
    assert.deepEqual(cfg.providerOptions, {
      anthropic: { cacheControl: { type: 'ephemeral' } },
    });
  });

  it('configures Anthropic extended thinking, strips temperature, and guarantees output headroom', () => {
    const cfg = buildProviderCallConfig('anthropic', 'claude-sonnet-4-6', {
      temperature: 0.7,
      num_predict: 2048,
      reasoning: true,
      reasoningBudget: 4096,
    });
    assert.equal(cfg.temperature, undefined);
    assert.equal(cfg.maxOutputTokens, 6144);
    assert.deepEqual(cfg.providerOptions, {
      anthropic: {
        cacheControl: { type: 'ephemeral' },
        thinking: { type: 'enabled', budgetTokens: 4096 },
      },
    });
  });

  it('strips temperature on OpenAI reasoning models and wires reasoningEffort/Summary', () => {
    assert.equal(isOpenAIReasoningModel('gpt-5'), true);
    assert.equal(isOpenAIReasoningModel('o3'), true);
    assert.equal(isOpenAIReasoningModel('gpt-4.1'), false);

    const cfg = buildProviderCallConfig('openai', 'gpt-5', { temperature: 0.7, reasoning: true });
    assert.equal(cfg.temperature, undefined);
    assert.deepEqual(cfg.providerOptions, {
      openai: { reasoningEffort: 'medium', reasoningSummary: 'auto' },
    });

    const nonReasoning = buildProviderCallConfig('openai', 'gpt-4.1', { temperature: 0.3 });
    assert.equal(nonReasoning.temperature, 0.3);
    assert.equal(nonReasoning.providerOptions, undefined);
  });

  it('configures Gemini thinkingConfig when reasoning is enabled', () => {
    const cfg = buildProviderCallConfig('gemini', 'gemini-2.5-pro', { reasoning: true, reasoningBudget: 2048 });
    assert.deepEqual(cfg.providerOptions, {
      google: { thinkingConfig: { includeThoughts: true, thinkingBudget: 2048 } },
    });
  });

  it('passes num_ctx under providerOptions.ollama', () => {
    const cfg = buildProviderCallConfig('ollama', 'qwen3:8b', { num_ctx: 16384, temperature: 0.4 });
    assert.equal(cfg.temperature, 0.4);
    assert.deepEqual(cfg.providerOptions, { ollama: { num_ctx: 16384 } });
  });
});

describe('Ollama memory budgeting', () => {
  it('selects short context windows and MLX idle retention only for constrained local Macs', () => {
    const policy = providers.ollamaMemoryPolicy;
    const gib = 1024 ** 3;
    assert.deepEqual(policy('gemma4:26b-mlx', 'http://localhost:11434', 'darwin', 24 * gib), { shortWindow: 16384, keepAlive: '30s' });
    assert.deepEqual(policy('gemma4:26b-mlx', 'http://127.0.0.1:11434', 'darwin', 64 * gib), { shortWindow: 16384, keepAlive: undefined });
    assert.deepEqual(policy('gemma4:26b-mlx', 'http://remote:11434', 'darwin', 24 * gib), { shortWindow: 16384, keepAlive: undefined });
    assert.deepEqual(policy('gemma4:26b-mlx', 'http://localhost:11434', 'linux', 16 * gib), { shortWindow: 16384, keepAlive: undefined });
    assert.deepEqual(policy('qwen3:8b', 'http://localhost:11434', 'darwin', 24 * gib), { shortWindow: 8192 });
    assert.deepEqual(policy('qwen3:8b', 'http://[::1]:11434', 'darwin', 32 * gib), { shortWindow: 8192 });
    assert.deepEqual(policy('qwen3:8b', 'http://127.0.0.1:11434', 'darwin', 64 * gib), {});
    assert.deepEqual(policy('qwen3:8b', 'http://remote:11434', 'darwin', 24 * gib), {});
    assert.deepEqual(policy('qwen3:8b', 'http://localhost:11434', 'linux', 16 * gib), {});
    assert.deepEqual(policy('qwen3:8b', 'not-a-url', 'darwin', 24 * gib), {});
  });

  it('keeps short and tool-equipped turns on the short window while preserving long or multimodal turns', () => {
    const size = providers.ollamaContextSize;
    const opts = { num_ctx: 32768, num_predict: 4096 };
    const messages = [{ role: 'user', content: 'Hello' }];
    assert.equal(size(opts, messages, [], 8192), 8192);
    assert.equal(size(opts, messages, [], 16384), 16384);
    // Chief / coder tool schemas (~8.5KB ASCII JSON) stay on the same 8K window as workers.
    assert.equal(size(opts, [{ role: 'system', content: 's'.repeat(1500) }, ...messages], [{ description: 't'.repeat(7000) }], 8192), 8192);
    // Large schemas, long ASCII/CJK prompts, images, and big output budgets keep the full 32K window.
    assert.equal(size(opts, messages, [{ description: 'x'.repeat(15000) }], 8192), 32768);
    assert.equal(size(opts, messages, [{ description: 'x'.repeat(36000) }], 16384), 32768);
    // Chief of Staff's full 13-tool definitions + guidance fit on the 8K local window.
    const { ensureChief } = require('../lib/agentParser');
    const { chiefProfile, createChiefTurn } = require('../lib/chiefOfStaff');
    const { getToolDefinitions } = require('../lib/agentTools');
    const chief = ensureChief(chiefProfile('qwen3:8b'));
    const turn = createChiefTurn(chief, {});
    const chiefTools = [...getToolDefinitions(chief.tools), ...turn.definitions];
    const chiefMsgs = [{ role: 'system', content: chief.system_prompt + '\n\n' + turn.guidance }, ...messages];
    assert.equal(size(opts, chiefMsgs, chiefTools, 8192), 8192);
    assert.equal(size(opts, [{ content: '猫'.repeat(6000) }], [], 16384), 32768);
    assert.equal(size(opts, [{ content: '猫'.repeat(2000) }], [], 8192), 32768);
    assert.equal(size(opts, [{ content: [{ type: 'image' }] }], [], 8192), 32768);
    assert.equal(size({ ...opts, num_predict: 16000 }, messages, [], 16384), 32768);
    assert.equal(size({ ...opts, num_predict: 8192 }, messages, [], 8192), 32768);
    assert.equal(size({ ...opts, num_ctx: 8192 }, messages, [], 16384), 8192);
    assert.equal(size({ num_ctx: 32768 }, messages, [], 8192), 32768);
    assert.equal(size(opts, messages, [], undefined), 32768);
  });
});

describe('ollamaCapabilities cache keying', () => {
  let savedFetch;
  beforeEach(() => {
    savedFetch = global.fetch;
    ollamaCaps._resetForTests();
  });
  afterEach(() => {
    global.fetch = savedFetch;
    ollamaCaps._resetForTests();
  });

  it('shares one in-flight probe across simultaneous chat turns', async () => {
    let count = 0;
    global.fetch = async () => {
      count++;
      return { ok: true, json: async () => ({ capabilities: ['tools'] }) };
    };
    const results = await Promise.all(Array.from({ length: 32 }, () => ollamaCaps.supportsTools('model', 'http://local')));
    assert.ok(results.every(Boolean));
    assert.equal(count, 1);
  });

  it('keys capabilities by both ollamaUrl and model name', async () => {
    const seen = [];
    global.fetch = async (url) => {
      seen.push(String(url));
      return {
        ok: true,
        json: async () => ({
          capabilities: String(url).includes('host-a') ? ['completion', 'tools'] : ['completion', 'tools', 'thinking'],
        }),
      };
    };
    const capsA = await ollamaCaps.getCapabilities('qwen3:8b', 'http://host-a:11434');
    const capsB = await ollamaCaps.getCapabilities('qwen3:8b', 'http://host-b:11434');
    assert.deepEqual(capsA, ['completion', 'tools']);
    assert.deepEqual(capsB, ['completion', 'tools', 'thinking']);
    assert.equal(seen.length, 2);
  });
});

// ── streamChat abort race ──────────────────────────────────────────────────────

describe('streamChat abort race', () => {
  let hangServer;
  let hangUrl;
  const sockets = new Set();

  before(async () => {
    hangServer = http.createServer(() => { /* never end the response */ });
    hangServer.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    await new Promise((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
    hangServer.unref();
    hangUrl = `http://127.0.0.1:${hangServer.address().port}`;
  });
  after(() => {
    for (const s of sockets) s.destroy();
    hangServer.close();
  });

  it('throws AbortError immediately for an already-aborted signal', async () => {
    setSetting('ollama_url', hangUrl);
    const ctrl = new AbortController();
    ctrl.abort();
    const gen = streamChat('ollama/llama3.1:8b', {
      messages: [{ role: 'user', content: 'hi' }],
      signal: ctrl.signal,
    });
    await assert.rejects(() => gen.next(), (e) => e.name === 'AbortError');
  });

  it('rejects with AbortError when the signal aborts mid-stream', async () => {
    setSetting('ollama_url', hangUrl);
    const ctrl = new AbortController();
    const gen = streamChat('ollama/llama3.1:8b', {
      messages: [{ role: 'user', content: 'hi' }],
      signal: ctrl.signal,
    });
    const next = gen.next();
    setTimeout(() => ctrl.abort(), 50);
    await assert.rejects(() => next, (e) => e.name === 'AbortError');
  });
});

describe('sanitizeModelText / isBlankReasoning (harmony control-token leak)', () => {
  const { sanitizeModelText, isBlankReasoning } = providers;

  it('drops a malformed "<|channel>thought" marker to empty', () => {
    assert.equal(sanitizeModelText('<|channel>thought').trim(), '');
    assert.equal(isBlankReasoning('<|channel>thought'), true);
  });

  it('strips a well-formed channel preamble but keeps the reasoning text', () => {
    const out = sanitizeModelText('<|channel|>analysis<|message|>The user wants X.<|end|>');
    assert.equal(out.trim(), 'The user wants X.');
    assert.equal(isBlankReasoning('<|channel|>analysis<|message|>The user wants X.'), false);
  });

  it('treats a bare channel name as blank reasoning', () => {
    assert.equal(isBlankReasoning('analysis'), true);
    assert.equal(isBlankReasoning('  final '), true);
  });

  it('leaves ordinary text untouched', () => {
    assert.equal(sanitizeModelText('Delegating to the Business Analyst first.'), 'Delegating to the Business Analyst first.');
    assert.equal(isBlankReasoning('Delegating to the Business Analyst first.'), false);
  });
});
