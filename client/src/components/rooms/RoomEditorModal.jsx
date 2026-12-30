import { useState, useEffect } from 'react';
import { Hash, Check } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Input, Textarea } from '../ui/Input';
import { Button } from '../ui/Button';
import { AgentAvatar } from '../agents/AgentAvatar';
import { useAgentStore } from '../../stores/agentStore';
import { useRoomStore } from '../../stores/roomStore';
import { toast } from '../../stores/toastStore';
import { cn } from '../../lib/utils';

export function RoomEditorModal({ open, onClose, room = null, onSaved }) {
  const { agents, fetchAgents } = useAgentStore();
  const { createRoom, updateRoom } = useRoomStore();

  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [memberIds, setMemberIds] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (agents.length === 0) fetchAgents();
    if (room) {
      setName(room.name || '');
      setTopic(room.topic || '');
      setMemberIds(Array.isArray(room.member_ids) ? room.member_ids : (room.members || []).map(m => m.id));
    } else {
      setName('');
      setTopic('');
      // Default to selecting up to 3 coworkers with models so creating a room is 1 click away.
      setMemberIds(agents.filter(a => a.model).slice(0, 3).map(a => a.id));
    }
  }, [open, room, agents, fetchAgents]);

  const toggleMember = (id) => {
    setMemberIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanName = name.trim().replace(/^#+/, '').trim();
    if (!cleanName) {
      toast.error('Give this room a name');
      return;
    }
    setSaving(true);
    try {
      const payload = { name: cleanName, topic: topic.trim(), member_ids: memberIds };
      const saved = room ? await updateRoom(room.id, payload) : await createRoom(payload);
      toast.success(room ? `Updated #${saved.name}` : `Created #${saved.name}`);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      toast.error(err.message || 'Could not save room');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={room ? `Edit #${room.name}` : 'New Room'} size="md">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <Input
          label="Room name"
          placeholder="engineering, product-launch, research…"
          value={name}
          onChange={e => setName(e.target.value)}
          required
        />

        <Textarea
          label="Topic (optional)"
          placeholder="What this group of coworkers collaborates on…"
          rows={2}
          value={topic}
          onChange={e => setTopic(e.target.value)}
        />

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-gray-300">
              Coworkers in this room ({memberIds.length} selected)
            </span>
            {agents.length > 0 && (
              <button
                type="button"
                onClick={() => setMemberIds(memberIds.length === agents.length ? [] : agents.map(a => a.id))}
                className="text-xs text-blue-400 hover:text-blue-300"
              >
                {memberIds.length === agents.length ? 'Clear all' : 'Select all'}
              </button>
            )}
          </div>

          {agents.length === 0 ? (
            <p className="text-xs text-gray-500 rounded-xl border border-[var(--hive-border)] p-3">
              No coworkers created yet. You can still create the room and invite coworkers later.
            </p>
          ) : (
            <div className="max-h-60 overflow-y-auto flex flex-col gap-1.5 pr-1">
              {agents.map(agent => {
                const selected = memberIds.includes(agent.id);
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => toggleMember(agent.id)}
                    className={cn(
                      'flex items-center gap-3 px-3 py-2 rounded-xl border text-left transition-colors',
                      selected
                        ? 'bg-[var(--hive-surface-hover)] border-[var(--accent)] text-gray-100'
                        : 'bg-[var(--hive-surface)] border-[var(--hive-border)] text-gray-300 hover:border-[var(--hive-border-strong)]',
                    )}
                  >
                    <AgentAvatar name={agent.name} color={agent.avatar_color} size={28} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{agent.name}</p>
                      <p className="text-xs text-gray-500 truncate">
                        {[agent.persona_role, agent.model].filter(Boolean).join(' · ') || 'No model assigned'}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 transition-colors',
                        selected
                          ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                          : 'border-[var(--hive-border-strong)]',
                      )}
                    >
                      {selected && <Check size={12} />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--hive-border)]">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving || !name.trim()}>
            <Hash size={14} /> {saving ? 'Saving…' : room ? 'Save Room' : 'Create Room'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
