import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAgentStore } from '../stores/agentStore';
import { useActivityStore } from '../stores/activityStore';
import { toast } from '../stores/toastStore';
import { api } from '../lib/api';
import { CHIEF_ID, chiefModels } from '../lib/chiefOfStaff';

export function useChiefChat() {
  const navigate = useNavigate();
  const chief = useAgentStore(s => s.agents.find(a => a.id === CHIEF_ID));
  const ensureChief = useAgentStore(s => s.ensureChief);
  const [opening, setOpening] = useState(false);

  async function openChief(initialPrompt, model) {
    if (opening) return;
    setOpening(true);
    try {
      if (!chief) {
        const selected = model || chiefModels(await api.getAllModels())[0]?.id;
        if (!selected) {
          toast.error('Choose a model with tool calling to use Chief of Staff.');
          navigate('/models');
          return;
        }
        await ensureChief(selected);
      }
      // If the chief is actively working, navigate straight to the live view
      // so ChatWindow re-attaches instead of loading an older saved session.
      const isChiefActive = Boolean(useActivityStore.getState().chats[CHIEF_ID]);
      // The pinned entry returns to the current conversation. Home prompts
      // start a fresh thread, just like direct coworker and room prompts.
      const latest = !initialPrompt && chief && !isChiefActive
        ? (await api.getSessions(CHIEF_ID).catch(() => []))[0]
        : null;
      navigate('/chat/' + CHIEF_ID, {
        state: latest ? { sessionId: latest.id } : isChiefActive ? { resume: Date.now() } : { initialPrompt },
      });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setOpening(false);
    }
  }

  return { chief, opening, openChief };
}
