import { useEffect } from 'react';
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
  /** "Create …" asked from the palette; the owning screen opens its dialog. */
  pendingCreate: CreateKind | null;
  requestCreate: (kind: CreateKind) => void;
}

export type CreateKind = 'server' | 'tunnel' | 'snippet' | 'group';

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
  pendingCreate: null,
  requestCreate: (kind) =>
    set({
      pendingCreate: kind,
      ...(kind === 'snippet'
        ? { view: 'snippets' as View }
        : { view: 'connections' as View, connectionsTab: CREATE_TAB[kind] }),
    }),
}));

const CREATE_TAB: Record<Exclude<CreateKind, 'snippet'>, string> = {
  server: 'servers',
  tunnel: 'tunnels',
  group: 'groups',
};

/** Opens a screen's "new …" dialog when the palette asks for it (now or on mount). */
export function useCreateRequest(kind: CreateKind, open: () => void) {
  useEffect(() => {
    const take = () => {
      if (useUi.getState().pendingCreate !== kind) return;
      useUi.setState({ pendingCreate: null });
      open();
    };
    take();
    return useUi.subscribe(take);
    // `open` is a state setter wrapper; the request is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
}
