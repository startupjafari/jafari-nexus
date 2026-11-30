import { create } from 'zustand';

export type View = 'connections' | 'settings' | 'diagnostics';

interface UiState {
  view: View;
  setView: (view: View) => void;
}

export const useUi = create<UiState>((set) => ({
  view: 'connections',
  setView: (view) => set({ view }),
}));
