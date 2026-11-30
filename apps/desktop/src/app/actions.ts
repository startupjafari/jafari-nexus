import { getTerm } from '../features/terminal/registry';
import { pasteInto, useSessions } from '../stores/sessions';
import { toast } from '../stores/toasts';
import { useUi } from '../stores/ui';
import type { AppAction } from './shortcuts';

/** Executes an application action (from a shortcut; later the Command Palette). */
export async function runAction(action: AppAction): Promise<void> {
  const sessions = useSessions.getState();
  const active = sessions.activeId;
  switch (action.type) {
    case 'nav':
      useUi.getState().setView(action.view);
      return;
    case 'newTerminal':
      useUi.getState().setView('terminals');
      await sessions.openLocal();
      return;
    case 'closeTab':
      if (active && useUi.getState().view === 'terminals') await sessions.close(active);
      return;
    case 'nextTab':
      sessions.cycle(1);
      return;
    case 'prevTab':
      sessions.cycle(-1);
      return;
    case 'copy': {
      const sel = active ? getTerm(active)?.term.getSelection() : '';
      if (!sel) return;
      try {
        await navigator.clipboard.writeText(sel);
      } catch {
        toast.error('Нет доступа к буферу обмена');
      }
      return;
    }
    case 'paste': {
      if (!active) return;
      let text: string;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        toast.info('Буфер обмена недоступен для чтения — используйте Shift+Insert');
        return;
      }
      if (text) pasteInto(active, text);
      return;
    }
  }
}
