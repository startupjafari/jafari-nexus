import {
  ArrowLeftRight,
  History,
  Network,
  PanelLeftOpen,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';

import { ariaChord, formatChord, isMac } from '../../app/platform';
import { chordFor, sectionActionId, SECTIONS, useBindings, VIEW_LABELS } from '../../app/shortcuts';
import { MainMenu } from '../../components/MainMenu';
import { cn } from '../../shared/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../shared/ui/tooltip';
import { useUi, type View } from '../../stores/ui';

const ICON: Partial<Record<View, LucideIcon>> = {
  terminals: SquareTerminal,
  servers: Network,
  tunnels: ArrowLeftRight,
  history: History,
};

const RAIL_LABEL: Partial<Record<View, string>> = {
  servers: 'Все серверы',
  history: 'История',
};

/**
 * The sidebar folded to icons (NavigationView's compact mode): the sections,
 * the «≡» menu on Windows/Linux and a button that brings the sidebar back —
 * over the content on a narrow window, in place otherwise.
 */
export function Rail() {
  const view = useUi((s) => s.view);
  useBindings();
  const show = chordFor('toggleSidebar');
  const showLabel = 'Показать боковую панель';

  const button = (
    key: string,
    label: string,
    chord: string | null,
    Icon: LucideIcon,
    onClick: () => void,
    active = false,
  ) => (
    <Tooltip key={key}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-keyshortcuts={chord ? ariaChord(chord) : undefined}
          aria-current={active ? 'page' : undefined}
          onClick={onClick}
          className={cn(
            'flex size-(--control-lg) shrink-0 items-center justify-center rounded-md transition-colors',
            active
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">
        {label}
        {chord && ` · ${formatChord(chord)}`}
      </TooltipContent>
    </Tooltip>
  );

  return (
    <nav aria-label="Разделы" className="flex h-full flex-col items-center gap-0.5 py-1.5">
      <div className="flex h-(--control-lg) shrink-0 items-center justify-center">
        {isMac ? (
          <img src="/icon.png" alt="" className="size-5" draggable={false} />
        ) : (
          <MainMenu side="right" />
        )}
      </div>
      <div className="my-1 h-px w-6 shrink-0 bg-border" aria-hidden />
      {SECTIONS.map((v) => {
        const Icon = ICON[v];
        if (!Icon) return null;
        return button(
          v,
          RAIL_LABEL[v] ?? VIEW_LABELS[v],
          chordFor(sectionActionId(v)),
          Icon,
          () => useUi.getState().setView(v),
          view === v,
        );
      })}
      <div className="flex-1" />
      {button('show', showLabel, show, PanelLeftOpen, () => useUi.getState().toggleSidebar())}
    </nav>
  );
}
