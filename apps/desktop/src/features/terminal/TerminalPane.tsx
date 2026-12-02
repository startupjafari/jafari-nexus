import { useEffect, useRef } from 'react';

import { api } from '../../ipc/api';
import { getTerm, mountTerm, unmountTerm } from './registry';

/** Hosts one session's xterm instance and keeps the PTY size in sync. */
export function TerminalPane({ sessionId, focused }: { sessionId: string; focused: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = ref.current;
    const handle = getTerm(sessionId);
    if (!container || !handle) return;
    mountTerm(handle, container);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = '';
    const sync = () => {
      const size = handle.fit();
      if (!size) return;
      const key = `${size.cols}x${size.rows}`;
      if (key === last) return;
      last = key;
      // Debounced: a window drag fires dozens of resize events.
      clearTimeout(timer);
      timer = setTimeout(() => {
        api.sessionResize(sessionId, size.cols, size.rows).catch(() => {});
      }, 60);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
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
