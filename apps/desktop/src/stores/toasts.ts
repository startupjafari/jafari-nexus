import { toast as sonner } from 'sonner';
import { create } from 'zustand';

export type ToastKind = 'info' | 'success' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

interface ToastState {
  toasts: Toast[];
  push: (kind: ToastKind, text: string) => void;
  dismiss: (id: number) => void;
}

let nextId = 1;
const LIFETIME_MS = 5000;
const MAX_VISIBLE = 4;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (kind, text) => {
    const id = nextId++;
    // Shown by StudentHub's Toaster (sonner); the store keeps the recent list for tests
    // and for anything that wants to read what was announced.
    sonner[kind](text, { duration: kind === 'error' ? LIFETIME_MS * 2 : LIFETIME_MS });
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }].slice(-MAX_VISIBLE) }));
    setTimeout(() => get().dismiss(id), kind === 'error' ? LIFETIME_MS * 2 : LIFETIME_MS);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (text: string) => useToasts.getState().push('info', text),
  success: (text: string) => useToasts.getState().push('success', text),
  error: (text: string) => useToasts.getState().push('error', text),
};
