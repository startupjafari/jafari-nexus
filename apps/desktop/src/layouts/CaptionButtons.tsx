import type { ReactNode } from 'react';
import type { WindowControl } from '@jafari-terminal/shared-types';

import type { Os } from '../app/platform';
import { cn } from '../shared/lib/utils';
import { captionLabel, windowActions, type WindowFrame } from './windowChrome';

/**
 * The window buttons of the integrated title bar (ADR-0019) on Windows and
 * Linux; macOS keeps its own traffic lights and gets nothing here.
 *
 * - Windows (Title bar guidelines): as tall as the row and 48 px wide — the
 *   guidelines' 46 px rounded onto the app's 4 px grid (ADR-0020),
 *   Segoe-style 10 px glyphs; a subtle fill on hover, close turns #C42B1C
 *   with a white glyph; glyphs dim while the window is inactive.
 * - Linux (GNOME header bars, libadwaita): round 24 px buttons with a faint
 *   fill, in the order and on the side the desktop's button-layout asks;
 *   each in a 32 px zone, the group 4 px from the window's edge
 *   (`ADWAITA_BUTTON_WIDTH`, `ADWAITA_EDGE`).
 *
 * They are for the pointer: not Tab stops (the keyboard has Alt+F4, Super+↑,
 * the system's window menu), and a press keeps the focus where it was — in
 * the terminal — instead of taking it. Each has its name for screen readers
 * and as a tooltip.
 */
export function CaptionButtons({
  os,
  controls,
  frame,
  side,
}: {
  os: Os;
  controls: readonly WindowControl[];
  frame: Pick<WindowFrame, 'maximized' | 'focused'>;
  /** Linux: which edge of the row they sit at (the outer margin goes there). */
  side: 'start' | 'end';
}) {
  if (os === 'macos' || controls.length === 0) return null;
  const buttons = controls.map((control) => {
    const label = captionLabel(control, os, frame.maximized);
    const run =
      control === 'minimize'
        ? windowActions.minimize
        : control === 'maximize'
          ? windowActions.toggleMaximize
          : windowActions.close;
    const common = {
      type: 'button' as const,
      tabIndex: -1,
      'aria-label': label,
      title: label,
      'data-control': control,
      onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
      onClick: () => void run(),
    };
    return os === 'windows' ? (
      <button
        key={control}
        {...common}
        className={cn(
          'flex h-full w-12 shrink-0 items-center justify-center transition-colors',
          frame.focused ? 'text-foreground' : 'text-foreground/40 hover:text-foreground',
          control === 'close'
            ? 'hover:bg-[#c42b1c] hover:text-white active:bg-[#c42b1c]/90 active:text-white/70'
            : 'hover:bg-foreground/6 active:bg-foreground/4 active:text-foreground/70',
        )}
      >
        <WindowsGlyph control={control} maximized={frame.maximized} />
      </button>
    ) : (
      <button
        key={control}
        {...common}
        className="group flex h-full w-8 shrink-0 items-center justify-center"
      >
        <span
          className={cn(
            'flex size-6 items-center justify-center rounded-full bg-foreground/10 transition-colors group-hover:bg-foreground/15 group-active:bg-foreground/30',
            frame.focused ? 'text-foreground' : 'text-foreground/50 group-hover:text-foreground',
          )}
        >
          <AdwaitaGlyph control={control} maximized={frame.maximized} />
        </span>
      </button>
    );
  });
  return (
    <div
      role="group"
      aria-label="Кнопки окна"
      data-side={side}
      className={cn(
        'flex h-full shrink-0 items-center',
        os === 'linux' && (side === 'start' ? 'pl-1' : 'pr-1'),
      )}
    >
      {buttons}
    </div>
  );
}

function Svg({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
    >
      {children}
    </svg>
  );
}

/** Segoe Fluent's ChromeMinimize / Maximize / Restore / Close, 10 px, 1 px strokes. */
function WindowsGlyph({ control, maximized }: { control: WindowControl; maximized: boolean }) {
  switch (control) {
    case 'minimize':
      return (
        <Svg size={10}>
          <path d="M0 5.5h10" shapeRendering="crispEdges" />
        </Svg>
      );
    case 'maximize':
      return maximized ? (
        <Svg size={10}>
          <rect x="0.5" y="2.5" width="7" height="7" shapeRendering="crispEdges" />
          <path d="M2.5 2.5v-2h7v7h-2" shapeRendering="crispEdges" />
        </Svg>
      ) : (
        <Svg size={10}>
          <rect x="0.5" y="0.5" width="9" height="9" shapeRendering="crispEdges" />
        </Svg>
      );
    case 'close':
      return (
        <Svg size={10}>
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </Svg>
      );
  }
}

/** Adwaita's window-*-symbolic icons, 16 px. */
function AdwaitaGlyph({ control, maximized }: { control: WindowControl; maximized: boolean }) {
  const stroke = { strokeWidth: 1.5, strokeLinecap: 'round' as const };
  switch (control) {
    case 'minimize':
      return (
        <Svg size={16}>
          <path d="M5 10.5h6" {...stroke} />
        </Svg>
      );
    case 'maximize':
      return maximized ? (
        <Svg size={16}>
          <rect x="4.75" y="6.25" width="5" height="5" rx="1" {...stroke} />
          <path d="M6.75 4.25h4a1 1 0 0 1 1 1v4" {...stroke} />
        </Svg>
      ) : (
        <Svg size={16}>
          <rect x="4.75" y="4.75" width="6.5" height="6.5" rx="1" {...stroke} />
        </Svg>
      );
    case 'close':
      return (
        <Svg size={16}>
          <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" {...stroke} />
        </Svg>
      );
  }
}
