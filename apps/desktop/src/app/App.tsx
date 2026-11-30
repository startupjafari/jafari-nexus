import { useEffect } from 'react';

import { Toasts } from '../components/Toasts';
import { ConnectionsView } from '../features/connections/ConnectionsView';
import { DiagnosticsView } from '../features/diagnostics/DiagnosticsView';
import { SettingsView } from '../features/settings/SettingsView';
import { onCoreEvent } from '../ipc/events';
import { describeError } from '../ipc/errors';
import { AppShell } from '../layouts/AppShell';
import { useGroups } from '../stores/groups';
import { useSettings } from '../stores/settings';
import { toast } from '../stores/toasts';
import { useUi } from '../stores/ui';
import { applyTheme } from './theme';

export function App() {
  const view = useUi((s) => s.view);
  const theme = useSettings((s) => s.settings?.theme ?? 'dark');

  useEffect(() => applyTheme(theme), [theme]);

  useEffect(() => {
    const fail = (e: unknown) => toast.error(describeError(e));
    useSettings.getState().load().catch(fail);
    useGroups.getState().load().catch(fail);
    // Another window or the CLI may change data: refresh on core events.
    const unlisten = onCoreEvent((event) => {
      switch (event.type) {
        case 'groupsChanged':
          useGroups.getState().load().catch(fail);
          break;
        case 'settingsChanged':
          useSettings.getState().load().catch(fail);
          break;
      }
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  return (
    <AppShell>
      {view === 'connections' && <ConnectionsView />}
      {view === 'diagnostics' && <DiagnosticsView />}
      {view === 'settings' && <SettingsView />}
      <Toasts />
    </AppShell>
  );
}
