import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { toast } from '../stores/toastStore';

const empty = { text: null, saved: null, loading: false, saving: false };

// Null means untouched. An empty string can be an intentional edit.
export function useMemoryDraft(agentId) {
  const [state, setState] = useState(empty);
  // Only the latest operation for this coworker may update the editor.
  const pending = useRef(null);

  useEffect(() => {
    setState(empty);
    return () => { pending.current = null; };
  }, [agentId]);

  const load = useCallback(async (discardText) => {
    if (!agentId || pending.current?.writing) return;
    const operation = { writing: false };
    pending.current = operation;
    setState(prev => ({ ...prev, loading: true }));
    try {
      const response = await api.getAgentMemory(agentId);
      if (pending.current !== operation) return;
      const saved = typeof response === 'string' ? response : response.content ?? '';
      setState(prev => ({
        ...prev,
        saved,
        text: prev.text === prev.saved || prev.text === discardText ? saved : prev.text,
        loading: false,
      }));
    } catch (error) {
      if (pending.current !== operation) return;
      setState(prev => ({ ...prev, loading: false }));
      toast.error(error.message || 'Could not load memory');
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }, [agentId]);

  async function write(clear) {
    if (!agentId || pending.current?.writing) return;
    // Retire any older read. The user can keep typing while the write runs.
    const operation = { writing: true };
    pending.current = operation;
    const submitted = state.text;
    setState(prev => ({ ...prev, loading: false, saving: true }));
    try {
      if (clear) await api.clearAgentMemory(agentId);
      else await api.updateAgentMemory(agentId, submitted);
      if (pending.current !== operation) return;
      const saved = clear ? '' : submitted;
      setState(prev => ({
        ...prev,
        saved,
        text: prev.text === submitted ? saved : prev.text,
        saving: false,
      }));
      toast.success(clear ? 'Memory cleared' : 'Memory saved');
    } catch (error) {
      if (pending.current !== operation) return;
      setState(prev => ({ ...prev, saving: false }));
      toast.error(error.message || (clear ? 'Could not clear memory' : 'Could not save memory'));
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }

  const dirty = state.text !== null && state.text !== state.saved;

  function reload() {
    if (dirty && !window.confirm('Discard unsaved memory edits and reload from disk?')) return;
    // Only discard the draft that was present when Reload was clicked.
    return load(state.text);
  }

  return {
    text: state.text ?? '',
    saved: state.saved,
    dirty,
    loading: state.loading,
    saving: state.saving,
    edit: text => setState(prev => ({ ...prev, text })),
    load,
    reload,
    save: () => write(false),
    clear: () => write(true),
  };
}
