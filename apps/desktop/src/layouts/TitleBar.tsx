import type { MouseEvent, ReactNode } from 'react';

import { openContextMenuFromPointer } from '../app/contextMenu';
import type { Os } from '../app/platform';
import { CaptionButtons } from './CaptionButtons';
import {
  dragRegion,
  isDragTarget,
  titleBarHeight,
  TitleBarDrag,
  windowMenu,
  type TitleBarPlan,
  type WindowFrame,
} from './windowChrome';

/**
 * Right click on an empty part of the title bar: the window menu the system
 * would show there (Windows, Linux). macOS title bars have none.
 */
function windowMenuHandler(os: Os, drag: boolean, frame: WindowFrame) {
  return (e: MouseEvent) => {
    if (os === 'macos' || !drag || !isDragTarget(e.target)) return;
    openContextMenuFromPointer(e, () => windowMenu(frame.maximized));
  };
}

/**
 * The integrated title bar (ADR-0019): the session tabs (`children`) in the
 * row at the top of the window, with room for macOS's traffic lights or the
 * app's own window buttons. Every empty part of it — the padding, the space
 * after the last tab, a guaranteed 40 px before the buttons — drags the
 * window, and a double click there maximizes it (macOS: zooms); tabs and
 * buttons are never drag regions, so a tab still drags out to a window of
 * its own and reorders.
 */
export function TitleBar({
  os,
  plan,
  frame,
  children,
}: {
  os: Os;
  plan: TitleBarPlan;
  frame: WindowFrame;
  children: ReactNode;
}) {
  const drag = dragRegion(plan.drag);
  return (
    <div
      data-slot="title-bar"
      className="flex shrink-0 items-stretch border-b border-border bg-sidebar select-none"
      style={{ height: titleBarHeight(os) }}
      onContextMenu={windowMenuHandler(os, plan.drag, frame)}
      {...drag}
    >
      {plan.inset > 0 && (
        <div
          aria-hidden
          data-slot="title-bar-inset"
          className="shrink-0"
          style={{ width: plan.inset }}
          {...drag}
        />
      )}
      <CaptionButtons os={os} controls={plan.start} frame={frame} side="start" />
      <div className="flex min-w-0 flex-1 items-stretch" {...drag}>
        <TitleBarDrag.Provider value={plan.drag}>{children}</TitleBarDrag.Provider>
      </div>
      <div aria-hidden className="w-10 shrink-0" {...drag} />
      <CaptionButtons os={os} controls={plan.end} frame={frame} side="end" />
    </div>
  );
}

/**
 * The top of the full sidebar while the title bar runs beside it: as tall
 * as the title row, empty but for what sits at the window's top left —
 * macOS's traffic lights over it, or the buttons a Linux desktop puts on the
 * left — and draggable like the title bar.
 */
export function SidebarTitleBand({
  os,
  band,
  drag,
  frame,
}: {
  os: Os;
  band: NonNullable<TitleBarPlan['band']>;
  drag: boolean;
  frame: WindowFrame;
}) {
  const region = dragRegion(drag);
  return (
    <div
      data-slot="sidebar-title-band"
      className="flex shrink-0 items-stretch select-none"
      style={{ height: titleBarHeight(os) }}
      onContextMenu={windowMenuHandler(os, drag, frame)}
      {...region}
    >
      {band.inset > 0 && (
        <div aria-hidden className="shrink-0" style={{ width: band.inset }} {...region} />
      )}
      <CaptionButtons os={os} controls={band.controls} frame={frame} side="start" />
    </div>
  );
}
