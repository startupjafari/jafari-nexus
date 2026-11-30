import { create } from 'zustand';

export type View = 'terminals' | 'connections' | 'settings' | 'diagnostics';

interface UiState {
  view: View;
  setView: (view: View) => void;
}

export const useUi = create<UiState>((set) => ({
  view: 'terminals',
  setView: (view) => set({ view }),
}));
