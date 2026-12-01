import { create } from 'zustand';

export type View = 'terminals' | 'connections' | 'files' | 'settings' | 'diagnostics';

interface UiState {
  view: View;
  setView: (view: View) => void;
  /** Bumped to ask the tab bar to start renaming the active tab. */
  renameRequest: number;
  requestRename: () => void;
  /** Bumped to open the "save workspace" dialog. */
  saveWorkspaceRequest: number;
  requestSaveWorkspace: () => void;
}

export const useUi = create<UiState>((set) => ({
  view: 'terminals',
  setView: (view) => set({ view }),
  renameRequest: 0,
  requestRename: () => set((s) => ({ renameRequest: s.renameRequest + 1 })),
  saveWorkspaceRequest: 0,
  requestSaveWorkspace: () => set((s) => ({ saveWorkspaceRequest: s.saveWorkspaceRequest + 1 })),
}));
