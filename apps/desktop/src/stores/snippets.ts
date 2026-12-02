import { create } from 'zustand';
import type { Snippet } from '@jafari-terminal/shared-types';

import { api } from '../ipc/api';

interface SnippetsState {
  snippets: Snippet[];
  loaded: boolean;
  load: () => Promise<void>;
}

export const useSnippets = create<SnippetsState>((set) => ({
  snippets: [],
  loaded: false,
  load: async () => set({ snippets: await api.snippetsList(), loaded: true }),
}));
