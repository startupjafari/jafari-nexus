import { useEffect } from 'react';

import { Toasts } from '../components/Toasts';
import { DiagnosticsContent } from '../features/diagnostics/DiagnosticsView';
import { onCoreEvent } from '../ipc/events';
import { describeError } from '../ipc/errors';
import { useProfiles } from '../stores/profiles';
import { toast } from '../stores/toasts';
import { useAuxWindowShell } from './auxShell';

/**
 * The Diagnostics window (Справка → Диагностика…): the build and its data
 * paths, a connection check of a saved server, the support report saved
 * where the user picks (native folder dialog), and in dev builds the IPC
 * benchmarks. Follows the theme and density like the main window.
 */
export function DiagnosticsWindow() {
  useAuxWindowShell();

  // The server list for the check follows edits made in the main window.
  useEffect(() => {
    const stop = onCoreEvent((event) => {
      if (event.type === 'profilesChanged')
        useProfiles
          .getState()
          .load()
          .catch((e) => toast.error(describeError(e)));
    });
    return () => {
      void stop.then((f) => f()).catch(() => {});
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-background">
      <main className="min-h-0 flex-1 overflow-auto">
        <DiagnosticsContent />
      </main>
      <Toasts />
    </div>
  );
}
