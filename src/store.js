import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { idbStorage } from './lib/idbStorage';

// Last data from the server, kept on this device so the dashboard still shows everything offline.
export const useStore = create(persist((set) => ({
  devices: [],
  loadedAt: null,
  history: {},            // deviceId → { range, points, at }
  selected: null,
  setDevices: (devices) => set({ devices, loadedAt: new Date().toISOString() }),
  setHistory: (id, range, points) => set((s) => ({ history: { ...s.history, [id]: { range, points, at: new Date().toISOString() } } })),
  select: (selected) => set({ selected }),
  reset: () => set({ devices: [], loadedAt: null, history: {}, selected: null }),
}), { name: 'tracklock-live', storage: createJSONStorage(() => idbStorage) }));
