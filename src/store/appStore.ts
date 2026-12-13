import { create } from 'zustand';

export type AppStatus = 'ready' | 'syncing';

interface AppState {
  appName: string;
  status: AppStatus;
  setStatus: (status: AppStatus) => void;
}

export const useAppStore = create<AppState>((set) => ({
  appName: 'xTracker',
  status: 'ready',
  setStatus: (status) => set({ status }),
}));
