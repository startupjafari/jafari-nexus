import { toggleLogging } from '../features/terminal/logging';
import { getTerm } from '../features/terminal/registry';
import { describeError } from '../ipc/errors';
import { useBroadcast } from '../stores/broadcast';
import { activeSessionId, useLayout } from '../stores/layout';
import { pasteInto } from '../stores/sessions';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/toasts';
import { useUi } from '../stores/ui';
import { isMac } from './platform';
import type { AppAction } from './shortcuts';

/** Terminal font size bounds, as the core validates them (`terminal.fontSize`). */
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;
export const FONT_SIZE_DEFAULT = 13;

export function zoomedFontSize(current: number, delta: 1 | -1 | 0): number {
  if (delta === 0) return FONT_SIZE_DEFAULT;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(current) + delta));
}

// One save at a time: a held ⌘= / Ctrl+= steps from the saved size each time.
let zoomQueue: Promise<void> = Promise.resolve();

function zoomFont(delta: 1 | -1 | 0): Promise<void> {
  zoomQueue = zoomQueue.then(async () => {
    const settings = useSettings.getState().settings;
    if (!settings) return;
    const fontSize = zoomedFontSize(settings.terminal.fontSize, delta);
    if (fontSize === settings.terminal.fontSize) return;
    try {
      // Open terminals follow the saved settings (App's live-apply effect).
      await useSettings.getState().save({ terminal: { ...settings.terminal, fontSize } });
    } catch (e) {
      toast.error(describeError(e));
    }
  });
  return zoomQueue;
}

/** Executes an application action (from a shortcut or the Command Palette). */
export async function runAction(action: AppAction): Promise<void> {
  const layout = useLayout.getState();
  const inTerminals = useUi.getState().view === 'terminals';
  switch (action.type) {
    case 'nav':
      useUi.getState().setView(action.view);
      return;
    case 'newTerminal':
      useUi.getState().setView('terminals');
      await layout.newTab({ type: 'local', shellId: null });
      return;
    case 'closePane': {
      const tab = layout.layout.tabs.find((t) => t.id === layout.layout.activeTab);
      if (inTerminals && tab) await layout.closePane(tab.activePane);
      return;
    }
    case 'nextTab':
      layout.cycleTab(1);
      return;
    case 'prevTab':
      layout.cycleTab(-1);
      return;
    case 'gotoTab':
      layout.gotoTab(action.index);
      return;
    case 'moveTab':
      layout.moveActiveTab(action.delta);
      return;
    case 'renameTab':
      useUi.getState().requestRename();
      return;
    case 'split':
      if (inTerminals) await layout.split(action.direction);
      return;
    case 'focusPane':
      if (inTerminals) layout.focusDirection(action.dir);
      return;
    case 'resizePane':
      if (inTerminals) layout.resizeActive(action.delta);
      return;
    case 'saveWorkspace':
      useUi.getState().setView('terminals');
      useUi.getState().requestSaveWorkspace();
      return;
    case 'copy': {
      const sid = activeSessionId();
      const sel = sid ? getTerm(sid)?.term.getSelection() : '';
      if (!sel) return;
      try {
        await navigator.clipboard.writeText(sel);
      } catch {
        toast.error('Нет доступа к буферу обмена');
      }
      return;
    }
    case 'palette':
      useUi.getState().setPalette(true);
      return;
    case 'create':
      useUi.getState().requestCreate(action.what);
      return;
    case 'search': {
      const sid = activeSessionId();
      if (!sid) return toast.info('Нет открытого терминала');
      useUi.getState().setView('terminals');
      useUi.getState().setSearch(sid);
      return;
    }
    case 'snippetPicker':
      useUi.getState().setSnippetPicker(true);
      return;
    case 'broadcast':
      useUi.getState().setView('terminals');
      useBroadcast.getState().setPicking(true);
      return;
    case 'toggleLogging': {
      const sid = activeSessionId();
      if (!sid) return toast.info('Нет открытого терминала');
      toggleLogging(sid);
      return;
    }
    case 'history':
      useUi.getState().openConnections('history');
      return;
    case 'settings':
      useUi.getState().setView('settings');
      return;
    case 'fontZoom':
      return zoomFont(action.delta);
    case 'paste': {
      const sid = activeSessionId();
      if (!sid) return;
      let text: string;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        toast.info(
          isMac
            ? 'Буфер обмена недоступен для чтения — вставьте через меню (Edit → Paste)'
            : 'Буфер обмена недоступен для чтения — используйте Shift+Insert',
        );
        return;
      }
      if (text) pasteInto(sid, text);
      return;
    }
  }
}
