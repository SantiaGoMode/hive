export const OLLAMA_RECOMMENDATIONS = [
  // ── Agents (tool-native multi-step models across families) ──────────────────
  { name: 'gemma4:e4b', title: 'Gemma 4 E4B', family: 'Agents', sizeLabel: 'E4B', estimatedRamGb: 5, capabilities: ['tools', 'thinking', 'vision'], description: 'Compact Google Gemma 4 with native tool calling, reasoning, and vision (128K context).' },
  { name: 'gemma4:12b', title: 'Gemma 4 12B', family: 'Agents', sizeLabel: '12B', estimatedRamGb: 9, capabilities: ['tools', 'thinking', 'vision'], description: 'Well-balanced Gemma 4 workstation model for reliable tool calling, coding, and vision (256K context).' },
  { name: 'gemma4:26b', title: 'Gemma 4 26B MoE', family: 'Agents', sizeLabel: '26B MoE', estimatedRamGb: 18, capabilities: ['tools', 'thinking', 'vision'], description: 'Fast Mixture-of-Experts Gemma 4 (4B active) with native tools, reasoning, and 256K context.' },
  { name: 'gemma4:31b', title: 'Gemma 4 31B', family: 'Agents', sizeLabel: '31B', estimatedRamGb: 22, capabilities: ['tools', 'thinking', 'vision'], description: 'Dense flagship Gemma 4 for heavy reasoning, multi-step tool chains, and vision.' },
  { name: 'gpt-oss:20b', title: 'GPT-OSS 20B', family: 'Agents', sizeLabel: '20B MoE', estimatedRamGb: 14, capabilities: ['tools', 'thinking'], description: 'OpenAI open-weight MoE model built for strong tool calling and reasoning on consumer hardware.' },
  { name: 'gpt-oss:120b', title: 'GPT-OSS 120B', family: 'Agents', sizeLabel: '120B MoE', estimatedRamGb: 68, capabilities: ['tools', 'thinking'], description: 'Flagship OpenAI open-weight MoE agent model for high-memory workstations.' },
  { name: 'mistral-small3.2', title: 'Mistral Small 3.2 24B', family: 'Agents', sizeLabel: '24B', estimatedRamGb: 16, capabilities: ['tools', 'vision'], description: 'Tuned for reliable function calling, instruction following, and low repetition.' },
  { name: 'mistral-nemo:12b', title: 'Mistral Nemo 12B', family: 'Agents', sizeLabel: '12B', estimatedRamGb: 8, capabilities: ['tools'], description: 'Compact 128K-context Mistral model with solid function calling.' },
  { name: 'llama3.3', title: 'Llama 3.3 70B', family: 'Agents', sizeLabel: '70B', estimatedRamGb: 44, capabilities: ['tools'], description: 'Meta 70B model with strong multi-step tool calling and multilingual instruction following.' },
  { name: 'llama4:scout', title: 'Llama 4 Scout', family: 'Agents', sizeLabel: '109B MoE', estimatedRamGb: 67, capabilities: ['tools', 'vision'], description: 'Meta natively multimodal MoE (17B active) with long context, vision, and tool calling.' },
  { name: 'qwen3:8b', title: 'Qwen 3 8B', family: 'Agents', sizeLabel: '8B', estimatedRamGb: 6, capabilities: ['tools', 'thinking'], description: 'Fast Qwen 3 model for everyday agentic and reasoning workflows.' },
  { name: 'qwen3:14b', title: 'Qwen 3 14B', family: 'Agents', sizeLabel: '14B', estimatedRamGb: 10, capabilities: ['tools', 'thinking'], description: 'Strong mid-size Qwen 3 for tool-heavy multi-step coworkers.' },
  { name: 'qwen3:30b', title: 'Qwen 3 30B MoE', family: 'Agents', sizeLabel: '30B MoE', estimatedRamGb: 19, capabilities: ['tools', 'thinking'], description: 'Fast Qwen 3 Mixture-of-Experts (3B active) with strong tool calling.' },
  { name: 'qwen3:32b', title: 'Qwen 3 32B', family: 'Agents', sizeLabel: '32B', estimatedRamGb: 22, capabilities: ['tools', 'thinking'], description: 'Dense high-capacity Qwen 3 for complex multi-step agent tasks.' },
  { name: 'qwen3.5', title: 'Qwen 3.5', family: 'Agents', sizeLabel: 'Latest', estimatedRamGb: 18, capabilities: ['tools', 'thinking', 'vision'], description: 'Multimodal Qwen 3.5 family for agent workflows with vision and reasoning.' },
  { name: 'glm-4.7-flash', title: 'GLM-4.7 Flash', family: 'Agents', sizeLabel: '30B MoE', estimatedRamGb: 19, capabilities: ['tools', 'thinking'], description: '30B-A3B MoE with 198K context, native tool calling, and fast local throughput.' },
  { name: 'granite4:3b', title: 'Granite 4 3B', family: 'Agents', sizeLabel: '3B', estimatedRamGb: 3, capabilities: ['tools'], description: 'Compact IBM Granite 4 model tuned for structured enterprise tool calling.' },
  { name: 'granite4:32b-a9b-h', title: 'Granite 4 32B MoE', family: 'Agents', sizeLabel: '32B MoE', estimatedRamGb: 20, capabilities: ['tools'], description: 'Hybrid MoE IBM Granite 4 (9B active) built for reliable enterprise agent workflows.' },
  { name: 'qwen2.5:7b', title: 'Qwen 2.5 7B', family: 'Agents', sizeLabel: '7B', estimatedRamGb: 5, capabilities: ['tools'], description: 'Proven lightweight Qwen 2.5 model for tool use on smaller machines.' },

  // ── Coding (agentic software engineering & code generation) ─────────────────
  { name: 'devstral', title: 'Devstral 24B', family: 'Coding', sizeLabel: '24B', estimatedRamGb: 15, capabilities: ['tools'], description: 'Mistral + All Hands AI software engineering agent model tuned for codebase edits and tool loops.' },
  { name: 'devstral-small-2', title: 'Devstral Small 2 24B', family: 'Coding', sizeLabel: '24B', estimatedRamGb: 16, capabilities: ['tools', 'vision'], description: 'Next-gen Devstral coding agent with multi-file editing, tool use, and screenshot vision.' },
  { name: 'qwen3-coder:30b', title: 'Qwen3 Coder 30B', family: 'Coding', sizeLabel: '30B MoE', estimatedRamGb: 20, capabilities: ['tools'], description: 'Fast MoE agentic coding model built for repo navigation, diffs, and tool execution.' },
  { name: 'qwen2.5-coder:7b', title: 'Qwen 2.5 Coder 7B', family: 'Coding', sizeLabel: '7B', estimatedRamGb: 5, capabilities: ['tools'], description: 'Strong lightweight coding model with modest memory needs.' },
  { name: 'qwen2.5-coder:14b', title: 'Qwen 2.5 Coder 14B', family: 'Coding', sizeLabel: '14B', estimatedRamGb: 9, capabilities: ['tools'], description: 'Reliable mid-size coding model for local development workflows.' },
  { name: 'qwen2.5-coder:32b', title: 'Qwen 2.5 Coder 32B', family: 'Coding', sizeLabel: '32B', estimatedRamGb: 22, capabilities: ['tools'], description: 'High-capacity dense coding model for complex refactors and reviews.' },
  { name: 'codestral:22b', title: 'Codestral 22B', family: 'Coding', sizeLabel: '22B', estimatedRamGb: 15, capabilities: [], description: 'Mistral code generation and fill-in-the-middle specialist.' },
  { name: 'deepseek-coder-v2:16b', title: 'DeepSeek Coder V2 16B', family: 'Coding', sizeLabel: '16B MoE', estimatedRamGb: 12, capabilities: [], description: 'MoE code model with strong multilingual coding performance.' },

  // ── Reasoning ───────────────────────────────────────────────────────────────
  { name: 'magistral', title: 'Magistral 24B', family: 'Reasoning', sizeLabel: '24B', estimatedRamGb: 15, capabilities: ['thinking'], description: 'Mistral specialized reasoning model built for structured step-by-step analysis.' },
  { name: 'deepseek-r1:8b', title: 'DeepSeek R1 8B', family: 'Reasoning', sizeLabel: '8B', estimatedRamGb: 6, capabilities: ['thinking'], description: 'Compact reasoning model with modest memory requirements.' },
  { name: 'deepseek-r1:14b', title: 'DeepSeek R1 14B', family: 'Reasoning', sizeLabel: '14B', estimatedRamGb: 10, capabilities: ['thinking'], description: 'Mid-size DeepSeek R1 for analytical and math reasoning.' },
  { name: 'deepseek-r1:32b', title: 'DeepSeek R1 32B', family: 'Reasoning', sizeLabel: '32B', estimatedRamGb: 22, capabilities: ['thinking'], description: 'High-capacity local reasoning model for tough logic and strategy tasks.' },
  { name: 'phi4', title: 'Phi 4 14B', family: 'Reasoning', sizeLabel: '14B', estimatedRamGb: 10, capabilities: [], description: 'Microsoft 14B reasoning-oriented model with strong analytical accuracy.' },

  // ── General Chat ────────────────────────────────────────────────────────────
  { name: 'gemma3:12b', title: 'Gemma 3 12B', family: 'General', sizeLabel: '12B', estimatedRamGb: 8, capabilities: ['vision'], description: 'Strong general writing and vision model (no native tool calling).' },
  { name: 'gemma3:27b', title: 'Gemma 3 27B', family: 'General', sizeLabel: '27B', estimatedRamGb: 18, capabilities: ['vision'], description: 'High-quality general writing and multimodal model for high-memory machines.' },
  { name: 'llama3.1:8b', title: 'Llama 3.1 8B', family: 'General', sizeLabel: '8B', estimatedRamGb: 6, capabilities: ['tools'], description: 'Broadly compatible everyday 8B chat model (light tool support).' },
  { name: 'command-r:35b', title: 'Command R 35B', family: 'General', sizeLabel: '35B', estimatedRamGb: 24, capabilities: ['tools'], description: 'Cohere model geared toward RAG, citations, and long document synthesis.' },

  // ── Small / Fast ────────────────────────────────────────────────────────────
  { name: 'gemma4:e2b', title: 'Gemma 4 E2B', family: 'Small', sizeLabel: 'E2B', estimatedRamGb: 3, capabilities: ['tools', 'thinking', 'vision'], description: 'Ultra-compact Gemma 4 edge model with tools, thinking, and vision (128K context).' },
  { name: 'llama3.2:3b', title: 'Llama 3.2 3B', family: 'Small', sizeLabel: '3B', estimatedRamGb: 3, capabilities: ['tools'], description: 'Fast everyday assistant for smaller systems.' },
  { name: 'gemma3:4b', title: 'Gemma 3 4B', family: 'Small', sizeLabel: '4B', estimatedRamGb: 4, capabilities: ['vision'], description: 'Compact general + vision model with strong speed.' },
  { name: 'phi4-mini', title: 'Phi 4 Mini', family: 'Small', sizeLabel: '3.8B', estimatedRamGb: 4, capabilities: ['tools'], description: 'Small Microsoft model for responsive local chat and light tools.' },
];

export function bytesToGb(bytes = 0) {
  return bytes / (1024 ** 3);
}

export function localModelBudgetGb(memory) {
  const totalGb = bytesToGb(memory?.total || 0);
  if (!totalGb) return 12;
  return Math.max(4, Math.floor(totalGb * 0.78));
}

export function stretchModelBudgetGb(memory) {
  const totalGb = bytesToGb(memory?.total || 0);
  if (!totalGb) return 16;
  return Math.max(6, Math.floor(totalGb * 0.92));
}

// Every curated model with a fit classification — nothing is silently hidden.
// fit: 'comfortable' | 'stretch' | 'over'.
export function recommendedOllamaModels(memory, installedModels = []) {
  const comfortableGb = localModelBudgetGb(memory);
  const stretchGb = stretchModelBudgetGb(memory);
  const installed = new Set((installedModels || []).map(m => String(m.name || m).replace(/^ollama\//, '')));
  const familyOrder = ['Agents', 'Coding', 'Reasoning', 'General', 'Small'];
  const familyRank = (f) => {
    const idx = familyOrder.indexOf(f);
    return idx === -1 ? familyOrder.length : idx;
  };
  return OLLAMA_RECOMMENDATIONS
    .map(model => {
      const fit = model.estimatedRamGb <= comfortableGb ? 'comfortable'
        : model.estimatedRamGb <= stretchGb ? 'stretch'
        : 'over';
      return {
        ...model,
        fit,
        installed: installed.has(model.name),
        fitReason: `Estimated ${model.estimatedRamGb} GB RAM; comfortable budget ${comfortableGb} GB, stretch budget ${stretchGb} GB`,
      };
    })
    .sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? 1 : -1;
      const fitRank = { comfortable: 0, stretch: 1, over: 2 };
      if (a.fit !== b.fit) return fitRank[a.fit] - fitRank[b.fit];
      if (a.family !== b.family) return familyRank(a.family) - familyRank(b.family);
      return a.estimatedRamGb - b.estimatedRamGb;
    });
}

export const RECOMMENDATION_FAMILIES = ['All', ...new Set(OLLAMA_RECOMMENDATIONS.map(m => m.family))];

// Search + family filter + sort for the recommendations grid.
// sort: 'fit' (default) | 'size-asc' | 'size-desc' | 'name'
export function filterRecommendations(recs, { query = '', family = 'All', sort = 'fit' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  let out = (recs || []).filter(m =>
    (family === 'All' || m.family === family)
    && (!q || `${m.name} ${m.title} ${m.description} ${(m.capabilities || []).join(' ')}`.toLowerCase().includes(q)));
  if (sort === 'size-asc') out = [...out].sort((a, b) => a.estimatedRamGb - b.estimatedRamGb);
  else if (sort === 'size-desc') out = [...out].sort((a, b) => b.estimatedRamGb - a.estimatedRamGb);
  else if (sort === 'name') out = [...out].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
