import { useEffect, useRef } from 'react';

import { getTerm, mountTerm, unmountTerm } from './registry';

/**
 * Hosts one session's xterm instance. Every size change of the pane (window,
 * sidebar, splitter, banner, a hidden tab or view shown again) refits the grid;
 * the PTY follows once the size settles (`fit.ts`).
 */
export function TerminalPane({ sessionId, focused }: { sessionId: string; focused: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = ref.current;
    const handle = getTerm(sessionId);
    if (!container || !handle) return;
    mountTerm(handle, container);
    handle.fit();
    // Also fires once right after `observe` — and on 0×0 while hidden, which
    // `fit` ignores.
    const observer = new ResizeObserver(() => handle.fit());
    observer.observe(container);
    return () => {
      observer.disconnect();
      // A PTY resize still pending goes out: the size was right while shown.
      unmountTerm(handle);
    };
  }, [sessionId]);

  useEffect(() => {
    if (focused) getTerm(sessionId)?.term.focus();
  }, [focused, sessionId]);

  // The content padding sits on this container, outside the xterm host: the fit
  // addon measures the host (its parent's content box), so cols/rows still fill it
  // exactly. `bg-terminal` is the xterm theme background (`--terminal-bg`, theme.ts):
  // the padding reads as part of the terminal, with no frame of another colour.
  return (
    <div
      ref={ref}
      className="nx-terminal h-full w-full overflow-hidden bg-terminal p-(--content-pad)"
      data-testid={`terminal-${sessionId}`}
    />
  );
}
