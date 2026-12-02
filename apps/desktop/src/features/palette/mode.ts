import { create } from 'zustand';

import { useUi } from '../../stores/ui';

/**
 * What the Command Palette lists: everything, or one kind of thing for a menu
 * command that means «pick one» (File → Подключиться…, Открыть workspace…).
 */
export type PaletteMode = 'all' | 'connect' | 'workspaces';

export const usePaletteMode = create<{ mode: PaletteMode }>(() => ({ mode: 'all' }));

/** Opens the palette in `mode`; it is back to `all` once closed. */
export function openPalette(mode: PaletteMode = 'all') {
  usePaletteMode.setState({ mode });
  useUi.getState().setPalette(true);
}
