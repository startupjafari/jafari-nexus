import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';

import { Button, IconButton } from '../../components/Button';
import { formatChord, isMac } from '../../app/platform';
import {
  ACTIONS,
  chordOf,
  chordsOf,
  conflictFor,
  isRebound,
  validateChord,
  type ActionDef,
} from '../../app/shortcuts';
import { takeHotkeysReveal, useShortcuts } from '../shortcuts/store';
import { Section } from './SettingsView';

/** List and rebind every shortcut; conflicts and shell-reserved keys are refused. */
export function HotkeysSection({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const [capturing, setCapturing] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  // Keyboard users stay on the row they just changed.
  const refocus = (id: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-rebind="${CSS.escape(id)}"]`)?.focus(),
    );
  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  // From `value` itself, so the list is right before the app re-reads settings.
  // A binding saved on another OS is ignored there (the default applies).

  const assign = (a: ActionDef, chord: string | null) => {
    const next = { ...value };
    if (chord === a.chord) delete next[a.id];
    else next[a.id] = chord ?? 'none';
    onChange(next);
  };

  // «Изменить сочетания…» (Help → Сочетания клавиш): this section in view and
  // its first row focused, whether Settings were open or are only now loaded.
  const anchor = useRef<HTMLDivElement>(null);
  const reveal = useShortcuts((s) => s.revealHotkeys);
  useEffect(() => {
    if (!reveal || !takeHotkeysReveal()) return;
    const el = anchor.current;
    el?.scrollIntoView({ block: 'start' });
    el?.querySelector<HTMLElement>('[data-rebind]')?.focus({ preventScroll: true });
  }, [reveal]);

  return (
    // Stable anchor: `#hotkeys` / `[data-section="hotkeys"]`.
    <div ref={anchor} id="hotkeys" data-section="hotkeys" className="scroll-mt-6">
      <Section
        title="Горячие клавиши"
        subtitle="Любое действие можно переназначить; конфликты подсвечиваются"
      >
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <p className="text-xs text-muted-foreground">
            {isMac
              ? 'Нажмите «Изменить», затем сочетание. Лучше всего с ⌘: он никогда не уходит в терминал. Без ⌘ нужен ⌃⇧, ⌃⌥ или ⌥ (не с буквой).'
              : 'Нажмите «Изменить», затем сочетание. Нужен Ctrl+Shift, Ctrl+Alt или Alt (не с буквой) — остальное нужно терминалу.'}
          </p>
          <Button size="sm" disabled={Object.keys(value).length === 0} onClick={() => onChange({})}>
            Сбросить все
          </Button>
        </div>
        {groups.map((g) => (
          <div key={g} className="px-4 py-3">
            <p className="mb-1.5 text-xs font-semibold text-muted-foreground">{g}</p>
            <ul className="flex flex-col" aria-label={g}>
              {ACTIONS.filter((a) => a.group === g).map((a) => {
                const chords = chordsOf(a, value);
                const custom = isRebound(a, value);
                return (
                  <li
                    key={a.id}
                    aria-label={a.label}
                    className="-mx-2 flex flex-wrap items-center gap-2 rounded-lg px-2 py-1 text-sm transition-colors hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1 truncate">{a.label}</span>
                    {capturing === a.id ? (
                      <input
                        autoFocus
                        readOnly
                        aria-label={`Новое сочетание для «${a.label}»`}
                        placeholder="Нажмите сочетание… (Esc — отмена)"
                        // Desktop focus: the field's own 2 px ring (styles/desktop.css), no halo.
                        className="h-(--control-md) w-60 rounded-md border border-ring bg-background px-2 text-xs dark:bg-input/30"
                        onBlur={() => setCapturing(null)}
                        onKeyDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (
                            e.key === 'Escape' &&
                            !e.ctrlKey &&
                            !e.altKey &&
                            !e.shiftKey &&
                            !e.metaKey
                          )
                            return setCapturing(null);
                          const c = chordOf(e);
                          if (!c) return;
                          const bad = validateChord(c);
                          const owner = conflictFor(a.id, c, value);
                          const shown = formatChord(c);
                          if (bad) return setError({ id: a.id, text: `${shown}: ${bad}` });
                          if (owner)
                            return setError({
                              id: a.id,
                              text: `${shown} уже занято: «${owner.label}»`,
                            });
                          setError(null);
                          setCapturing(null);
                          assign(a, c);
                          refocus(a.id);
                        }}
                      />
                    ) : (
                      <span className="flex flex-wrap items-center gap-1">
                        {(chords.length ? chords.map((c) => formatChord(c)) : ['не назначено']).map(
                          (text) => (
                            <kbd
                              key={text}
                              className={`rounded-md px-1.5 py-0.5 font-sans text-xs font-medium ring-1 ${custom ? 'bg-primary/10 text-primary ring-primary/30' : 'bg-muted text-muted-foreground ring-foreground/10'}`}
                            >
                              {text}
                            </kbd>
                          ),
                        )}
                      </span>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      data-rebind={a.id}
                      onClick={() => {
                        setError(null);
                        setCapturing(a.id);
                      }}
                    >
                      Изменить
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={chords.length === 0}
                      onClick={() => assign(a, null)}
                    >
                      Убрать
                    </Button>
                    <IconButton
                      label={`Вернуть по умолчанию: ${a.label}`}
                      icon={<RotateCcw size={12} />}
                      disabled={!custom}
                      onClick={() => {
                        const next = { ...value };
                        delete next[a.id];
                        onChange(next);
                      }}
                    />
                    {error?.id === a.id && (
                      <p role="alert" className="basis-full text-xs text-destructive">
                        {error.text}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </Section>
    </div>
  );
}
