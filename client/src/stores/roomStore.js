import { create } from 'zustand';
import { api } from '../lib/api';

export const useRoomStore = create((set) => ({
  rooms: [],
  loading: false,
  error: null,

  fetchRooms: async () => {
    set({ loading: true, error: null });
    try {
      const rooms = await api.getRooms();
      set({ rooms: Array.isArray(rooms) ? rooms : [], loading: false });
    } catch (e) {
      set({ error: e.message, loading: false });
    }
  },

  createRoom: async (data) => {
    const room = await api.createRoom(data);
    set(s => ({ rooms: [room, ...s.rooms.filter(r => r.id !== room.id)] }));
    return room;
  },

  updateRoom: async (id, data) => {
    const room = await api.updateRoom(id, data);
    set(s => ({ rooms: s.rooms.map(r => (r.id === id ? room : r)) }));
    return room;
  },

  deleteRoom: async (id) => {
    await api.deleteRoom(id);
    set(s => ({ rooms: s.rooms.filter(r => r.id !== id) }));
  },
}));
