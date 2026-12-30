// ── Provider dispatcher ───────────────────────────────────────────────────────
// Local-first with frontier clouds as first-class citizens: wraps Vercel AI SDK
// natively for Ollama, Anthropic, OpenAI, and Google Gemini so Hive gets native
// prompt caching, extended thinking/reasoning, and Responses API support without
// a proxy downgrading everything to lowest-common-denominator Chat Completions.

const { streamText, jsonSchema } = require('ai');
const os = require('node:os');
const { createOpenAI } = require('@ai-sdk/openai');
const { createAnthropic } = require('@ai-sdk/anthropic');
const { createGoogleGenerativeAI } = require('@ai-sdk/google');
const { createOllama } = require('ai-sdk-ollama');
const { getOllamaUrl } = require('../ollamaUrl');
const { resolveSecret } = require('../secrets');
const { getSetting } = require('../config');
const {
  parseModel, splitSystem, toModelMessages, mapUsage,
} = require('./adapters');

// app_settings key + env var fallback per cloud provider.
const KEY_SETTING = { anthropic: 'anthropic_api_key', openai: 'openai_api_key', gemini: 'gemini_api_key' };
const ENV_VAR     = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
const LABEL       = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini' };

const DEFAULT_THINKING_BUDGET = 4096;

function ollamaBaseUrl() {
  return getOllamaUrl();
}

// Resolve a raw API key for a cloud provider: env first, then DB setting.
// DB settings may be literal values or references such as env:OPENAI_API_KEY.
function keyFor(provider) {
  const env = ENV_VAR[provider] ? process.env[ENV_VAR[provider]] : null;
  if (env && env.trim()) return env.trim();
  const settingKey = KEY_SETTING[provider];
  const v = settingKey ? getSetting(settingKey) : null;
  const resolved = resolveSecret(v).trim();
  if (resolved) return resolved;
  return null;
}

function hasKey(provider) {
  if (provider === 'ollama') return true;
  return !!keyFor(provider);
}

// ai-sdk-ollama never forwards streamText's abortSignal to the underlying
// ollama client, so an abort would leave the HTTP request running to
// completion server-side. Injecting the signal at the fetch layer guarantees
// abort actually tears down the socket.
function abortableFetch(signal) {
  return (input, init = {}) => {
    const merged = init.signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([init.signal, signal])
      : signal;
    return fetch(input, { ...init, signal: merged });
  };
}

// OpenAI reasoning models (o-series, gpt-5, codex) reject custom `temperature`
// and accept `reasoningEffort` / `reasoningSummary` via the Responses API.
function isOpenAIReasoningModel(modelId) {
  return /^(o\d|gpt-5|codex)/i.test(String(modelId || '').trim());
}

// Build an AI SDK model instance natively for each provider.
function getModel(provider, modelId, settings = {}) {
  const { metadata: _metadata, signal, ...modelSettings } = settings;
  switch (provider) {
    case 'anthropic': {
      const apiKey = keyFor('anthropic');
      if (!apiKey) throw new Error(`${LABEL.anthropic} API key not set. Add it in Settings → Model Providers.`);
      return createAnthropic({ apiKey })(modelId);
    }
    case 'openai': {
      const apiKey = keyFor('openai');
      if (!apiKey) throw new Error(`${LABEL.openai} API key not set. Add it in Settings → Model Providers.`);
      // @ai-sdk/openai v3 defaults to the Responses API.
      return createOpenAI({ apiKey })(modelId);
    }
    case 'gemini': {
      const apiKey = keyFor('gemini');
      if (!apiKey) throw new Error(`${LABEL.gemini} API key not set. Add it in Settings → Model Providers.`);
      return createGoogleGenerativeAI({ apiKey })(modelId);
    }
    case 'ollama':
    default: {
      return createOllama({
        baseURL: ollamaBaseUrl(),
        ...(signal ? { fetch: abortableFetch(signal) } : {}),
      })(modelId, modelSettings);
    }
  }
}

// Compute provider-native call options: prompt caching, reasoning/thinking,
// safe temperature suppression for reasoning models, and output token headroom.
// Pure and exported so unit tests can assert exact SDK payloads per provider.
function buildProviderCallConfig(provider, modelId, options = {}) {
  const providerOptions = {};
  let temperature = options.temperature;
  let maxOutputTokens = options.num_predict;

  if (provider === 'anthropic') {
    const anthropic = {};
    if (options.promptCache !== false) {
      anthropic.cacheControl = { type: 'ephemeral' };
    }
    if (options.reasoning) {
      const budgetTokens = Number(options.reasoningBudget) > 0
        ? Number(options.reasoningBudget)
        : DEFAULT_THINKING_BUDGET;
      anthropic.thinking = { type: 'enabled', budgetTokens };
      // Anthropic forbids custom temperature when extended thinking is enabled
      // and requires max_tokens > thinking.budget_tokens.
      temperature = undefined;
      maxOutputTokens = Math.max(Number(maxOutputTokens) || 8192, budgetTokens + 2048);
    }
    if (Object.keys(anthropic).length) providerOptions.anthropic = anthropic;
  } else if (provider === 'openai') {
    const reasoningModel = isOpenAIReasoningModel(modelId);
    if (reasoningModel) {
      temperature = undefined;
      if (options.reasoning || options.reasoningEffort) {
        providerOptions.openai = {
          reasoningEffort: options.reasoningEffort || 'medium',
          reasoningSummary: 'auto',
        };
      }
    }
  } else if (provider === 'gemini') {
    if (options.reasoning) {
      const thinkingConfig = { includeThoughts: true };
      if (Number(options.reasoningBudget) > 0) {
        thinkingConfig.thinkingBudget = Number(options.reasoningBudget);
      }
      providerOptions.google = { thinkingConfig };
    }
  } else if (provider === 'ollama') {
    const ollama = {};
    if (options.num_ctx != null) ollama.num_ctx = options.num_ctx;
    if (Object.keys(ollama).length) providerOptions.ollama = ollama;
  }

  return {
    ...(temperature != null ? { temperature } : {}),
    ...(maxOutputTokens != null ? { maxOutputTokens } : {}),
    ...(Object.keys(providerOptions).length ? { providerOptions } : {}),
  };
}

// Strip OpenAI "harmony" control tokens that some Ollama/MLX builds leak as raw
// text instead of parsing into reasoning/content channels (e.g. gemma4-mlx).
// Callers should scope this to Ollama models so cloud code/docs output isn't altered.
function sanitizeModelText(str) {
  if (!str) return str;
  return String(str)
    .replace(/<\|channel\|?>\s*(?:analysis|final|commentary|thought)?\s*(?:<\|message\|?>)?/gi, '')
    .replace(/<\|[a-z0-9_]+\|>/gi, '')
    .replace(/<\|[a-z0-9_]+>/gi, '')
    .replace(/<\|[a-z0-9_]+\|/gi, '');
}

function isBlankReasoning(str) {
  const t = sanitizeModelText(str || '').trim();
  return !t || /^(analysis|final|thought|commentary|assistant|channel|message)$/i.test(t);
}

// Name-based fallback for old Ollama versions that don't report capabilities.
function supportsOllamaReasoning(modelId) {
  return /qwen3|qwq|deepseek-r1|phi4-reasoning|gemma4|gpt-oss|magistral|cogito/i.test(modelId || '');
}

// Capability-first reasoning check: trust the cached /api/show probe when it
// answers; fall back to the name heuristic when capabilities are unknown.
async function ollamaModelCanThink(modelId) {
  try {
    const { getCapabilities } = require('./ollamaCapabilities');
    const caps = await getCapabilities(modelId, ollamaBaseUrl());
    if (Array.isArray(caps) && caps.length > 0) return caps.includes('thinking');
  } catch { /* probe unavailable — fall back to the heuristic */ }
  return supportsOllamaReasoning(modelId);
}

// Convert Hive tool definitions (OpenAI-style function defs from getToolDefinitions)
// into AI SDK tools WITHOUT an execute fn — so the SDK surfaces the tool call
// instead of running it. Hive's own loop executes tools and feeds results back.
function toAiSdkTools(toolDefs) {
  if (!Array.isArray(toolDefs) || toolDefs.length === 0) return undefined;
  const tools = {};
  for (const def of toolDefs) {
    const fn = def?.function;
    if (!fn?.name) continue;
    tools[fn.name] = {
      description: fn.description || '',
      inputSchema: jsonSchema(fn.parameters || { type: 'object', properties: {} }),
    };
  }
  return Object.keys(tools).length ? tools : undefined;
}

// Conservative upper bound on prompt + tool-schema tokens so we never shrink
// a turn that needs the full window. ASCII messages average ~4 bytes/token
// (2.5 leaves headroom for code/punctuation), JSON tool schemas average ~4.5
// bytes/token (3 leaves ~1.5x headroom), and non-ASCII UTF-8 bytes count 1:1
// to stay safe under byte-fallback BPE tokenizers.
function conservativeJsonTokens(value, asciiBytesPerToken) {
  const raw = JSON.stringify(value);
  const totalBytes = Buffer.byteLength(raw);
  let nonAsciiBytes = 0;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x80) {
      if (code < 0x800) {
        nonAsciiBytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
        const next = raw.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          nonAsciiBytes += 4;
          i++;
        } else {
          nonAsciiBytes += 3;
        }
      } else {
        nonAsciiBytes += 3;
      }
    }
  }
  const asciiBytes = totalBytes - nonAsciiBytes;
  return Math.ceil(asciiBytes / asciiBytesPerToken) + nonAsciiBytes;
}

function conservativePromptTokens(messages, tools) {
  return conservativeJsonTokens(messages, 2.5) + (tools ? conservativeJsonTokens(tools, 3) : 0);
}

// A pair of 32K KV caches can push even two 7–8B runners out of unified
// memory. Keep chat, tool-equipped coworkers, and scheduled turns on the same
// window when they fit; preserve the full configured window for long prompts
// and image inputs.
function ollamaContextSize(options, messages, tools, shortWindow) {
  const { num_ctx: limit, num_predict: output } = options;
  if (!shortWindow) return limit;
  if (!(limit > shortWindow) || !(output > 0) || output >= shortWindow) return limit;
  if (messages.some(m => typeof m.content !== 'string')) return limit;
  const overhead = 512 + messages.length * 32;
  return conservativePromptTokens(messages, tools) + overhead + output <= shortWindow ? shortWindow : limit;
}

// An idle MLX runner can leave most of a small Mac's unified memory tied up
// in swapped-out weights. Keep multi-round calls warm, but free it between
// bursts. On Macs with <= 32 GB unified memory, also keep short turns for local
// Ollama runners on an 8K window so concurrent models stay resident without
// unload/reload thrashing. Remote servers own their own memory policy.
function ollamaMemoryPolicy(modelId, url, platform = process.platform, ram = os.totalmem()) {
  const mlx = /\bmlx\b/i.test(modelId || '');
  let local = false;
  try {
    local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch { /* malformed URL — treat as non-local */ }
  const constrained = platform === 'darwin' && ram <= 32 * 1024 ** 3 && local;
  if (mlx) return { shortWindow: 16384, keepAlive: constrained ? '30s' : undefined };
  return constrained ? { shortWindow: 8192 } : {};
}

// Stream one model round. Async generator yielding normalized events:
//   { type:'content',  delta }
//   { type:'thinking', delta, providerMetadata? }
//   { type:'tool_call', call: { id, function: { name, arguments }, providerOptions? } }
//   { type:'done', reason, stats }
async function* streamChat(modelString, { messages, tools, options = {}, signal } = {}) {
  const { provider, modelId } = parseModel(modelString);
  const modelSettings = {};
  if (provider === 'ollama') {
    const { shortWindow, keepAlive } = ollamaMemoryPolicy(modelId, ollamaBaseUrl());
    if (shortWindow) {
      options = { ...options, num_ctx: ollamaContextSize(options, messages || [], tools, shortWindow) };
    }
    if (keepAlive) modelSettings.keep_alive = keepAlive;
    if (options.reasoning != null && await ollamaModelCanThink(modelId)) {
      modelSettings.think = !!options.reasoning;
    }
    // ai-sdk-ollama reads Ollama-native options from modelSettings.options
    // (not providerOptions.ollama). Wire num_ctx + gentle repeat_penalty so
    // local reasoning models respect context length and resist verbatim loops.
    const ollamaOpts = {};
    if (options.num_ctx != null) ollamaOpts.num_ctx = options.num_ctx;
    ollamaOpts.repeat_penalty = options.repeat_penalty ?? 1.1;
    modelSettings.options = ollamaOpts;
  }
  const model = getModel(provider, modelId, { ...modelSettings, metadata: options.metadata, signal });
  const { system, rest } = splitSystem(messages || []);
  const callConfig = buildProviderCallConfig(provider, modelId, options);

  const result = streamText({
    model,
    system,
    messages: toModelMessages(rest),
    tools: toAiSdkTools(tools),
    abortSignal: signal,
    ...callConfig,
    // Single model round; Hive runs its own tool loop (tools have no execute).
  });

  const abortError = () => {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    return e;
  };
  if (signal?.aborted) throw abortError();

  let onAbort = null;
  const aborted = signal
    ? new Promise((_, reject) => {
        onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : null;
  if (aborted) aborted.catch(() => {}); // avoid unhandled rejection warnings

  const iterator = result.fullStream[Symbol.asyncIterator]();
  const streamStartMs = Date.now();
  let firstTokenMs = null;
  try {
    while (true) {
      const step = aborted
        ? await Promise.race([iterator.next(), aborted])
        : await iterator.next();
      if (step.done) break;
      const part = step.value;
      switch (part.type) {
        case 'text':
        case 'text-delta':
          if (part.text) {
            if (firstTokenMs == null) firstTokenMs = Date.now();
            yield { type: 'content', delta: part.text };
          }
          break;
        case 'reasoning':
        case 'reasoning-delta':
          if (part.text || part.providerMetadata) {
            if (part.text && firstTokenMs == null) firstTokenMs = Date.now();
            yield {
              type: 'thinking',
              delta: part.text || '',
              ...(part.providerMetadata ? { providerMetadata: part.providerMetadata } : {}),
            };
          }
          break;
        case 'tool-call':
          yield {
            type: 'tool_call',
            call: {
              id: part.toolCallId,
              function: { name: part.toolName, arguments: part.input },
              ...(part.providerMetadata ? { providerOptions: part.providerMetadata } : {}),
            },
          };
          break;
        case 'finish': {
          const stats = mapUsage(part.totalUsage);
          if (stats && stats.tps == null && stats.output_tokens > 0) {
            const elapsedSec = Math.max(0.05, (Date.now() - (firstTokenMs ?? streamStartMs)) / 1000);
            stats.tps = Math.round((stats.output_tokens / elapsedSec) * 10) / 10;
          }
          yield { type: 'done', reason: part.finishReason || 'stop', stats };
          break;
        }
        case 'error':
          throw (part.error instanceof Error ? part.error : new Error(String(part.error?.message || part.error)));
      }
    }
  } finally {
    if (signal && onAbort) {
      try { signal.removeEventListener('abort', onAbort); } catch {} /* listener may already be removed */
    }
    if (signal?.aborted) {
      Promise.resolve(iterator.return?.()).catch(() => {});
    }
  }
}

// One-shot, tool-free text generation across providers.
async function generateText(modelString, messages, { signal, temperature, num_ctx, metadata, reasoning } = {}) {
  let out = '';
  for await (const part of streamChat(modelString, {
    messages,
    options: { temperature, num_ctx, metadata, reasoning },
    signal,
  })) {
    if (part.type === 'content') out += part.delta;
  }
  return out.trim();
}

module.exports = {
  ollamaMemoryPolicy,
  ollamaContextSize,
  parseModel,
  keyFor,
  hasKey,
  getModel,
  buildProviderCallConfig,
  isOpenAIReasoningModel,
  toAiSdkTools,
  streamChat,
  generateText,
  getSetting,
  ollamaBaseUrl,
  KEY_SETTING,
  ENV_VAR,
  LABEL,
  supportsOllamaReasoning,
  sanitizeModelText,
  isBlankReasoning,
};
