// ── Context engineering & compaction ──────────────────────────────────────────
// Modern agent harness primitives:
//   • Provider-aware context budgeting (stops capping frontier clouds at 8K)
//   • Head+tail tool-output truncation (preserves stack traces & exit summaries)
//   • Capped memory/blackboard injection
//   • Two-stage context compaction (zero-cost micro-compaction + LLM summary)
//   • Canonical stableStringify for deterministic doom-loop keys

const { parseModel } = require('./providers/adapters');

const LEGACY_CONTEXT_DEFAULT = 8192;
const DEFAULT_TOOL_RESULT_MAX_CHARS = 12_000;
const DEFAULT_MEMORY_MAX_CHARS = 8_000;

const PROVIDER_DEFAULT_BUDGETS = {
  anthropic: 200_000,
  openai: 200_000,
  gemini: 256_000,
  ollama: 16_384,
};

// Deterministic JSON stringify with sorted object keys so `{b:1,a:2}` and
// `{a:2,b:1}` produce identical loop-detection keys.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',') + '}';
}

// Resolve effective context window budget in tokens for a model.
// Cloud models ignore the legacy 8192 Ollama default unless the user explicitly
// configured a larger window.
function resolveContextBudget(modelString, configuredLength = null) {
  const { provider } = parseModel(modelString || '');
  const configured = Number(configuredLength);
  if (provider === 'ollama') {
    return Number.isFinite(configured) && configured > 0 ? configured : PROVIDER_DEFAULT_BUDGETS.ollama;
  }
  const cloudDefault = PROVIDER_DEFAULT_BUDGETS[provider] || 128_000;
  if (Number.isFinite(configured) && configured > LEGACY_CONTEXT_DEFAULT) {
    return configured;
  }
  return cloudDefault;
}

// Head + tail truncation for tool outputs. Keeping 30% head + 70% tail preserves
// both command headers/context and the actual stack traces, test failures, and
// exit summaries that appear at the end of logs.
function truncateToolResult(result, maxChars = DEFAULT_TOOL_RESULT_MAX_CHARS) {
  const raw = typeof result === 'string' ? result : JSON.stringify(result);
  if (!raw || raw.length <= maxChars) return raw || '';
  const headChars = Math.max(200, Math.floor(maxChars * 0.3));
  const tailChars = Math.max(400, maxChars - headChars - 120);
  const dropped = raw.length - headChars - tailChars;
  return `${raw.slice(0, headChars)}\n\n[... truncated ${dropped} chars (${raw.length} total) to fit context budget ...]\n\n${raw.slice(-tailChars)}`;
}

// Cap injected MEMORY.md / SHARED.md text (preserving the most recent tail).
function capInjectedText(text, maxChars = DEFAULT_MEMORY_MAX_CHARS, label = 'memory') {
  const raw = String(text || '');
  if (!raw || raw.length <= maxChars) return raw;
  const kept = raw.slice(-maxChars);
  const firstNl = kept.indexOf('\n');
  const cleanTail = firstNl > 0 && firstNl < 400 ? kept.slice(firstNl + 1) : kept;
  const dropped = raw.length - cleanTail.length;
  return `[... older ${label} truncated (${dropped} chars omitted) ...]\n${cleanTail}`;
}

function messageCharCount(msg) {
  if (!msg) return 0;
  let chars = 0;
  if (typeof msg.content === 'string') {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (!part) continue;
      if (typeof part.text === 'string') chars += part.text.length;
      else if (part.type === 'image' || part.type === 'image_url') chars += 2000; // rough token proxy for image
      else chars += JSON.stringify(part).length;
    }
  } else if (msg.content != null) {
    chars += String(msg.content).length;
  }
  if (typeof msg.thinking === 'string') chars += msg.thinking.length;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    chars += JSON.stringify(msg.tool_calls).length;
  }
  return chars;
}

function estimateTokens(messages = []) {
  let totalChars = 0;
  for (const m of messages) totalChars += messageCharCount(m) + 16;
  return Math.ceil(totalChars / 3.8);
}

// Stage 1 (zero-cost): replace bulky tool results older than the last `keepRecent`
// messages with a compact placeholder so recent context stays verbatim.
function microCompactMessages(messages = [], { keepRecent = 6, minToolChars = 600 } = {}) {
  const cutoff = Math.max(0, messages.length - keepRecent);
  let changed = false;
  const out = messages.map((m, idx) => {
    if (idx >= cutoff || m.role !== 'tool') return m;
    const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    if (content.length < minToolChars) return m;
    if (content.startsWith('[compacted prior tool result')) return m;
    changed = true;
    return {
      ...m,
      content: `[compacted prior tool result for "${m.name || 'tool'}" (${content.length} chars) — re-run tool if needed]`,
    };
  });
  return { messages: out, changed };
}

function deterministicFallbackSummary(middleMessages) {
  const lines = [];
  for (const m of middleMessages) {
    if (m.role === 'user') {
      const txt = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
      lines.push(`- User: ${txt.slice(0, 200).replace(/\s+/g, ' ').trim()}`);
    } else if (m.role === 'assistant') {
      const txt = typeof m.content === 'string' ? m.content : '';
      const tools = Array.isArray(m.tool_calls) ? m.tool_calls.map(t => t.function?.name || t.name).filter(Boolean) : [];
      if (tools.length) lines.push(`- Assistant called tools: ${tools.join(', ')}`);
      if (txt.trim()) lines.push(`- Assistant: ${txt.slice(0, 200).replace(/\s+/g, ' ').trim()}`);
    }
  }
  const body = lines.slice(-20).join('\n') || '(prior turns compacted)';
  return `<compaction_summary>\nPrior conversation turns were compacted to stay within context budget:\n${body}\n</compaction_summary>`;
}

// Ensure the retained recent slice never starts with an orphaned `role: 'tool'`
// message whose matching assistant tool_call was compacted away.
function safeSplitIndex(nonSystem, keepRecent) {
  let idx = Math.max(0, nonSystem.length - keepRecent);
  while (idx > 0 && nonSystem[idx]?.role === 'tool') idx--;
  return idx;
}

// Two-stage context compaction:
//   Stage 1 (micro): prune old bulky tool results at >= 65% budget (free).
//   Stage 2 (auto):  summarize middle turns into <compaction_summary> at >= 80%.
async function compactMessages(messages = [], {
  budgetTokens = 128_000,
  lastKnownInputTokens = null,
  keepRecent = 6,
  summarizeFn = null,
  microThreshold = 0.65,
  autoThreshold = 0.80,
} = {}) {
  const beforeTokens = Math.max(estimateTokens(messages), Number(lastKnownInputTokens) || 0);
  if (beforeTokens < budgetTokens * microThreshold) {
    return { messages, compacted: false, stage: 'none', beforeTokens, afterTokens: beforeTokens };
  }

  // Stage 1: zero-cost micro-compaction of stale tool results.
  const micro = microCompactMessages(messages, { keepRecent });
  const afterMicroTokens = estimateTokens(micro.messages);
  if (afterMicroTokens < budgetTokens * autoThreshold) {
    return {
      messages: micro.messages,
      compacted: micro.changed,
      stage: micro.changed ? 'micro' : 'none',
      beforeTokens,
      afterTokens: afterMicroTokens,
    };
  }

  // Stage 2: summarize middle turns while keeping system prompts + recent tail intact.
  const systemMsgs = [];
  const nonSystem = [];
  for (const m of micro.messages) {
    if (m.role === 'system' && nonSystem.length === 0) systemMsgs.push(m);
    else nonSystem.push(m);
  }

  const splitAt = safeSplitIndex(nonSystem, keepRecent);
  if (splitAt <= 1) {
    return {
      messages: micro.messages,
      compacted: micro.changed,
      stage: micro.changed ? 'micro' : 'none',
      beforeTokens,
      afterTokens: afterMicroTokens,
    };
  }

  const middle = nonSystem.slice(0, splitAt);
  const recent = nonSystem.slice(splitAt);

  let summaryText = null;
  if (typeof summarizeFn === 'function') {
    try {
      const generated = await summarizeFn(middle);
      if (generated && String(generated).trim()) {
        summaryText = `<compaction_summary>\n${String(generated).trim()}\n</compaction_summary>`;
      }
    } catch { /* fall back to deterministic summary */ }
  }
  if (!summaryText) summaryText = deterministicFallbackSummary(middle);

  const compacted = [
    ...systemMsgs,
    { role: 'user', content: summaryText },
    ...recent,
  ];
  return {
    messages: compacted,
    compacted: true,
    stage: 'auto',
    beforeTokens,
    afterTokens: estimateTokens(compacted),
  };
}

module.exports = {
  LEGACY_CONTEXT_DEFAULT,
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  DEFAULT_MEMORY_MAX_CHARS,
  PROVIDER_DEFAULT_BUDGETS,
  stableStringify,
  resolveContextBudget,
  truncateToolResult,
  capInjectedText,
  estimateTokens,
  microCompactMessages,
  compactMessages,
};
