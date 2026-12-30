import { describe, expect, it } from 'vitest';
import { filterRecommendations, localModelBudgetGb, recommendedOllamaModels, stretchModelBudgetGb } from './ollamaRecommendations';

const gb = (n) => n * 1024 ** 3;

describe('ollama local model recommendations', () => {
  it('uses a conservative memory budget from total system RAM', () => {
    expect(localModelBudgetGb({ total: gb(16) })).toBe(12);
    expect(stretchModelBudgetGb({ total: gb(16) })).toBe(14);
    expect(localModelBudgetGb({ total: gb(32) })).toBe(24);
    expect(stretchModelBudgetGb({ total: gb(32) })).toBe(29);
  });

  it('shows over-budget models with fit "over" instead of hiding them', () => {
    const recs = recommendedOllamaModels({ total: gb(16) });
    const names = recs.map(m => m.name);
    expect(names).toContain('gemma4:12b');
    expect(names).toContain('llama3.2:3b');
    expect(names).toContain('qwen3:8b');
    // Big models are no longer silently dropped — they're labeled.
    expect(recs.find(m => m.name === 'gemma4:26b').fit).toBe('over');
    expect(recs.find(m => m.name === 'llama3.3').fit).toBe('over');
    // Over-budget sorts after comfortable/stretch.
    const fitOrder = recs.filter(m => !m.installed).map(m => m.fit);
    expect(fitOrder.indexOf('over')).toBeGreaterThan(fitOrder.lastIndexOf('comfortable'));
  });

  it('includes diverse agent-ready families beyond Qwen (Gemma 4, GPT-OSS, Mistral, Llama, GLM, Granite)', () => {
    const recs = recommendedOllamaModels({ total: gb(64) });
    const agents = filterRecommendations(recs, { family: 'Agents' }).map(m => m.name);
    expect(agents).toContain('gemma4:12b');
    expect(agents).toContain('gemma4:26b');
    expect(agents).toContain('gpt-oss:20b');
    expect(agents).toContain('mistral-small3.2');
    expect(agents).toContain('llama3.3');
    expect(agents).toContain('llama4:scout');
    expect(agents).toContain('glm-4.7-flash');
    expect(agents).toContain('granite4:32b-a9b-h');
    expect(agents).toContain('qwen3:14b');
  });

  it('filters by family, query, and sorts by size', () => {
    const recs = recommendedOllamaModels({ total: gb(38) });
    const coding = filterRecommendations(recs, { family: 'Coding' });
    expect(coding.every(m => m.family === 'Coding')).toBe(true);
    expect(coding.map(m => m.name)).toContain('devstral');
    expect(coding.map(m => m.name)).toContain('qwen3-coder:30b');
    const q = filterRecommendations(recs, { query: 'gemma4' });
    expect(q.map(m => m.name)).toContain('gemma4:26b');
    const desc = filterRecommendations(recs, { sort: 'size-desc' });
    expect(desc[0].estimatedRamGb).toBeGreaterThanOrEqual(desc[desc.length - 1].estimatedRamGb);
  });

  it('marks already installed models', () => {
    const recs = recommendedOllamaModels({ total: gb(32) }, [{ name: 'gemma4:26b' }]);
    expect(recs.find(m => m.name === 'gemma4:26b').installed).toBe(true);
  });
});
