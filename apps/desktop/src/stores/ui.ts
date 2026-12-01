import { create } from 'zustand';

export type View = 'terminals' | 'connections' | 'files' | 'snippets' | 'settings' | 'diagnostics';

interface UiState {
  view: View;
  setView: (view: View) => void;
  /** Bumped to ask the tab bar to start renaming the active tab. */
  renameRequest: number;
  requestRename: () => void;
  /** Bumped to open the "save workspace" dialog. */
  saveWorkspaceRequest: number;
  requestSaveWorkspace: () => void;
  /** Tab to show when Connections opens (e.g. history from the palette). */
  connectionsTab: string;
  openConnections: (tab: string) => void;
  /** Overlays. */
  palette: boolean;
  setPalette: (open: boolean) => void;
  /** Session whose search bar is open. */
  search: string | null;
  setSearch: (sessionId: string | null) => void;
  /** Snippet picker (insert into the active terminal). */
  snippetPicker: boolean;
  setSnippetPicker: (open: boolean) => void;
}

export const useUi = create<UiState>((set) => ({
  view: 'terminals',
  setView: (view) => set({ view }),
  renameRequest: 0,
  requestRename: () => set((s) => ({ renameRequest: s.renameRequest + 1 })),
  saveWorkspaceRequest: 0,
  requestSaveWorkspace: () => set((s) => ({ saveWorkspaceRequest: s.saveWorkspaceRequest + 1 })),
  connectionsTab: 'servers',
  openConnections: (tab) => set({ view: 'connections', connectionsTab: tab }),
  palette: false,
  setPalette: (palette) => set({ palette }),
  search: null,
  setSearch: (search) => set({ search }),
  snippetPicker: false,
  setSnippetPicker: (snippetPicker) => set({ snippetPicker }),
}));
