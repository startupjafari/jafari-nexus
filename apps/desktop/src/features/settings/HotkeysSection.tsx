import { useState } from 'react';
import { RotateCcw } from 'lucide-react';

import { Button, IconButton } from '../../components/Button';
import { ACTIONS, chordOf, validateChord, type ActionDef } from '../../app/shortcuts';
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
  const chordFor = (a: ActionDef) => {
    const c = value[a.id] ?? a.chord;
    return c === 'none' ? null : c;
  };
  const conflictFor = (id: string, chord: string) =>
    ACTIONS.find((o) => o.id !== id && chordFor(o) === chord) ?? null;

  const assign = (a: ActionDef, chord: string | null) => {
    const next = { ...value };
    if (chord === a.chord) delete next[a.id];
    else next[a.id] = chord ?? 'none';
    onChange(next);
  };

  return (
    <Section
      title="Горячие клавиши"
      subtitle="Любое действие можно переназначить; конфликты подсвечиваются"
    >
      <div className="flex items-center justify-between gap-4 px-5 py-3">
        <p className="text-xs text-muted-foreground">
          Нажмите «Изменить», затем сочетание. Нужен Ctrl+Shift, Ctrl+Alt или Alt (не с буквой) —
          остальное нужно терминалу.
        </p>
        <Button size="sm" disabled={Object.keys(value).length === 0} onClick={() => onChange({})}>
          Сбросить все
        </Button>
      </div>
      {groups.map((g) => (
        <div key={g} className="px-5 py-3">
          <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground/70 uppercase">
            {g}
          </p>
          <ul className="flex flex-col" aria-label={g}>
            {ACTIONS.filter((a) => a.group === g).map((a) => {
              const chord = chordFor(a);
              const custom = a.id in value;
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
                      className="h-8 w-60 rounded-lg border border-ring bg-background px-2.5 text-xs ring-4 ring-ring/15 outline-none dark:bg-input/30"
                      onBlur={() => setCapturing(null)}
                      onKeyDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey)
                          return setCapturing(null);
                        const c = chordOf(e);
                        if (!c) return;
                        const bad = validateChord(c);
                        const owner = conflictFor(a.id, c);
                        if (bad) return setError({ id: a.id, text: `${c}: ${bad}` });
                        if (owner)
                          return setError({ id: a.id, text: `${c} уже занято: «${owner.label}»` });
                        setError(null);
                        setCapturing(null);
                        assign(a, c);
                        refocus(a.id);
                      }}
                    />
                  ) : (
                    <kbd
                      className={`rounded-md px-2 py-0.5 font-sans text-[11px] font-medium ring-1 ${custom ? 'bg-primary/10 text-primary ring-primary/30' : 'bg-muted text-muted-foreground ring-foreground/10'}`}
                    >
                      {chord ?? 'не назначено'}
                    </kbd>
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
                    disabled={!chord}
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
  );
}
