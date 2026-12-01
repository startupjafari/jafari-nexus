import { toggleLogging } from '../features/terminal/logging';
import { getTerm } from '../features/terminal/registry';
import { useBroadcast } from '../stores/broadcast';
import { activeSessionId, useLayout } from '../stores/layout';
import { pasteInto } from '../stores/sessions';
import { toast } from '../stores/toasts';
import { useUi } from '../stores/ui';
import type { AppAction } from './shortcuts';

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
    case 'paste': {
      const sid = activeSessionId();
      if (!sid) return;
      let text: string;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        toast.info('Буфер обмена недоступен для чтения — используйте Shift+Insert');
        return;
      }
      if (text) pasteInto(sid, text);
      return;
    }
  }
}
