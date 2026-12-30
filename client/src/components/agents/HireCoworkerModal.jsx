import { useState, useEffect, useMemo } from 'react';
import { Search, UserPlus, Sparkles, Check, ArrowRight, Plus } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { ModelSelect } from '../ui/ModelSelect';
import { AgentAvatar } from './AgentAvatar';
import { api } from '../../lib/api';
import { COWORKER_TEMPLATES } from '../../lib/coworkerTemplates';
import { pickStarterModel } from '../../lib/starterAgent';
import { useAgentStore } from '../../stores/agentStore';
import { toast } from '../../stores/toastStore';
import { cn } from '../../lib/utils';

export function HireCoworkerModal({ open, onClose, onHired, onCustom }) {
  const { agents, createAgent } = useAgentStore();
  const [models, setModels] = useState({});
  const [selectedModel, setSelectedModel] = useState('');
  const [hiringId, setHiringId] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open) return;
    setQuery('');
    api.getAllModels()
      .then(allModels => {
        setModels(allModels || {});
        const best = pickStarterModel(allModels);
        setSelectedModel(prev => prev || best || '');
      })
      .catch(() => setModels({}));
  }, [open]);

  const existingByName = useMemo(() => {
    const map = new Map();
    for (const a of agents) {
      map.set(String(a.name || '').trim().toLowerCase(), a);
    }
    return map;
  }, [agents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COWORKER_TEMPLATES;
    return COWORKER_TEMPLATES.filter(t =>
      `${t.name} ${t.persona_role} ${t.category} ${t.personality} ${t.description} ${(t.skills || []).join(' ')}`
        .toLowerCase()
        .includes(q),
    );
  }, [query]);

  const handleHire = async (tpl) => {
    const existing = existingByName.get(tpl.name.toLowerCase());
    if (existing) {
      onHired?.(existing);
      onClose();
      return;
    }

    setHiringId(tpl.id);
    try {
      const created = await createAgent({
        name: tpl.name,
        persona_role: tpl.persona_role,
        description: tpl.description,
        personality: tpl.personality,
        avatar_color: tpl.avatar_color,
        model: selectedModel || '',
        tools: tpl.tools,
        skills: tpl.skills,
        temperature: tpl.temperature,
        max_tokens: tpl.max_tokens,
        context_length: tpl.context_length,
        system_prompt: tpl.system_prompt,
      });
      toast.success(`Hired ${created.name}`);
      onHired?.(created);
      onClose();
    } catch (e) {
      toast.error(e.message || 'Could not hire coworker');
    } finally {
      setHiringId(null);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Hire a Coworker" size="lg">
      <div className="flex flex-col gap-4">
        <p className="text-xs text-gray-400 leading-relaxed -mt-1">
          Choose a ready-made role with working style, prompt, and tools pre-configured — or craft your own from scratch.
        </p>

        {/* Controls row: search + model selector */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search roles, names, or specialties…"
              className="w-full bg-[var(--hive-surface)] border border-[var(--hive-border-strong)] rounded-lg pl-8 pr-3 py-2 text-xs text-gray-100 placeholder-gray-500 focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <ModelSelect
            value={selectedModel}
            onChange={setSelectedModel}
            groupedModels={models}
            label="Model for new hire"
            placeholder="Assign model…"
          />
        </div>

        {/* Curated 8-role grid */}
        {filtered.length === 0 ? (
          <div className="text-center py-10 text-xs text-gray-500">
            No matching coworker templates.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[380px] overflow-y-auto pr-1">
            {filtered.map(tpl => {
              const existing = existingByName.get(tpl.name.toLowerCase());
              const hiring = hiringId === tpl.id;
              return (
                <div
                  key={tpl.id}
                  className={cn(
                    'rounded-xl border p-3.5 flex flex-col gap-2.5 transition-colors',
                    existing
                      ? 'bg-[var(--hive-surface)]/60 border-[var(--hive-border)]'
                      : 'bg-[var(--hive-surface)] border-[var(--hive-border)] hover:border-[var(--hive-border-strong)]',
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <AgentAvatar name={tpl.name} color={tpl.avatar_color} size={34} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-gray-100 truncate">{tpl.name}</p>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--hive-elevated)] text-gray-400 flex-shrink-0">
                          {tpl.category}
                        </span>
                      </div>
                      <p className="text-xs font-medium truncate" style={{ color: tpl.avatar_color }}>
                        {tpl.persona_role}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs text-gray-400 line-clamp-2 leading-relaxed">
                    {tpl.personality}
                  </p>

                  <div className="flex items-center justify-between gap-2 mt-auto pt-1">
                    <div className="flex flex-wrap gap-1 min-w-0">
                      {tpl.tools.map(t => (
                        <span
                          key={t}
                          className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[var(--hive-bg)] border border-[var(--hive-border)] text-gray-400"
                        >
                          {t}
                        </span>
                      ))}
                    </div>

                    <Button
                      size="sm"
                      variant={existing ? 'secondary' : 'primary'}
                      disabled={!!hiringId}
                      onClick={() => handleHire(tpl)}
                      className="flex-shrink-0"
                    >
                      {existing ? (
                        <><Check size={12} /> Chat <ArrowRight size={12} /></>
                      ) : hiring ? (
                        'Hiring…'
                      ) : (
                        <><UserPlus size={12} /> Hire</>
                      )}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footer: custom coworker option */}
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--hive-border)]">
          <div className="flex items-center gap-1.5 text-xs text-gray-500">
            <Sparkles size={12} className="text-blue-400" />
            <span>Need a specialized prompt or custom toolset?</span>
          </div>
          {onCustom && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => { onClose(); onCustom(selectedModel); }}
            >
              <Plus size={13} /> Custom coworker
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
