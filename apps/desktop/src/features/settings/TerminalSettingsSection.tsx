import { Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ShellSpec, TerminalRenderer, TerminalSettings } from '@jafari-terminal/shared-types';

import { TextInput } from '../../components/Field';
import { ToggleSwitch } from '../../shared/ui/toggle-switch';
import { api } from '../../ipc/api';
import { Row, Section } from './SettingsView';
import { Choice } from '../../components/Choice';

export const SCROLLBACK_MIN = 100;
export const SCROLLBACK_MAX = 100_000;

export function TerminalSettingsSection({
  value,
  onChange,
}: {
  value: TerminalSettings;
  onChange: (patch: Partial<TerminalSettings>) => void;
}) {
  const [shells, setShells] = useState<ShellSpec[]>([]);
  const [fontFamily, setFontFamily] = useState(value.fontFamily);
  // Saved from elsewhere (the other window, a reload): the field shows it.
  const [savedFont, setSavedFont] = useState(value.fontFamily);
  if (savedFont !== value.fontFamily) {
    setSavedFont(value.fontFamily);
    setFontFamily(value.fontFamily);
  }
  const commitFont = () => fontFamily !== value.fontFamily && onChange({ fontFamily });
  // Whether «Авто» means WebGL here: the core knows if GL is software (the
  // WebView masks the GPU). Asked here rather than from the terminal
  // registry, so the Settings window does not load the terminal.
  const [softwareGl, setSoftwareGl] = useState<boolean | null>(null);
  useEffect(() => {
    api.shellsList().then(setShells, () => setShells([]));
    api.appInfo().then(
      (info) => setSoftwareGl(info.softwareGl),
      () => setSoftwareGl(null),
    );
  }, []);
  const glNow =
    softwareGl === null ? '' : softwareGl ? ' (сейчас: программный GL — DOM)' : ' (сейчас: WebGL)';
  // A saved shell that is gone (uninstalled, another machine): shown as such,
  // so the field is not blank and the user can pick another.
  const missingShell =
    value.defaultShell !== '' &&
    shells.length > 0 &&
    !shells.some((s) => s.id === value.defaultShell);

  return (
    <Section title="Терминал" subtitle="Шрифт, прокрутка, отрисовка и вставка">
      <Row
        label="Shell по умолчанию"
        hint={
          missingShell
            ? `«${value.defaultShell}» не найден — новые терминалы не откроются, выберите другой`
            : 'Для новых локальных терминалов'
        }
      >
        <Choice
          label="Shell по умолчанию"
          // Fixed: a long program path is cut, not the row widened.
          className="w-56 max-w-full"
          value={value.defaultShell}
          onChange={(defaultShell) => onChange({ defaultShell })}
          options={[
            { value: '', label: `Системный (${shells[0]?.name ?? '—'})` },
            ...shells.map((s) => ({ value: s.id, label: `${s.name} — ${s.program}` })),
            ...(missingShell
              ? [{ value: value.defaultShell, label: `${value.defaultShell} (не найден)` }]
              : []),
          ]}
        />
      </Row>
      <Row label="Размер шрифта">
        <NumberInput
          label="Размер шрифта"
          value={value.fontSize}
          min={8}
          max={32}
          onCommit={(fontSize) => onChange({ fontSize })}
        />
      </Row>
      <Row label="Шрифт" hint="CSS font-family; пусто — встроенный моноширинный набор">
        <TextInput
          aria-label="Шрифт"
          className="w-56 max-w-full"
          value={fontFamily}
          placeholder="JetBrains Mono, monospace"
          onChange={(e) => setFontFamily(e.target.value)}
          onBlur={commitFont}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitFont();
          }}
        />
      </Row>
      <Row
        label="Строк прокрутки"
        hint={`${SCROLLBACK_MIN}–${SCROLLBACK_MAX}; память растёт с каждой вкладкой`}
      >
        <NumberInput
          label="Строк прокрутки"
          value={value.scrollback}
          min={SCROLLBACK_MIN}
          max={SCROLLBACK_MAX}
          step={1000}
          onCommit={(scrollback) => onChange({ scrollback })}
        />
      </Row>
      <Row label="Отрисовка" hint={`Авто: WebGL, если есть видеоускорение${glNow}`}>
        <Choice<TerminalRenderer>
          label="Отрисовка"
          className="w-40"
          value={value.renderer}
          onChange={(renderer) => onChange({ renderer })}
          options={[
            { value: 'auto', label: 'Авто' },
            { value: 'webgl', label: 'WebGL' },
            { value: 'dom', label: 'DOM' },
          ]}
        />
      </Row>
      <Toggle
        label="Мигающий курсор"
        checked={value.cursorBlink}
        onChange={(cursorBlink) => onChange({ cursorBlink })}
      />
      <Toggle
        label="Копировать при выделении"
        checked={value.copyOnSelect}
        onChange={(copyOnSelect) => onChange({ copyOnSelect })}
      />
      <Toggle
        label="Подтверждать многострочную вставку"
        hint="Перевод строки во вставке выполняет команду сразу"
        checked={value.confirmMultilinePaste}
        onChange={(confirmMultilinePaste) => onChange({ confirmMultilinePaste })}
      />
    </Section>
  );
}

export function NumberInput({
  label,
  value,
  min,
  max,
  step = 1,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onCommit: (v: number) => void;
}) {
  // null = show the stored value; a string = the user is editing.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const n = Math.round(Number(draft));
    setDraft(null);
    if (!Number.isFinite(n) || draft.trim() === '') return;
    const clamped = Math.min(max, Math.max(min, n));
    if (clamped !== value) onCommit(clamped);
  };
  const shown = draft ?? String(value);
  const stepBy = (dir: 1 | -1) => {
    const base = Number(draft ?? value);
    const next = Math.min(max, Math.max(min, (Number.isFinite(base) ? base : value) + dir * step));
    setDraft(null);
    if (next !== value) onCommit(next);
  };
  return (
    // A form field's height (`--h-md`); focus is one 2 px ring around the
    // whole stepper (its input draws none), as the desktop fields have.
    <div className="flex h-(--h-md) shrink-0 items-center rounded-lg border border-input bg-background transition-colors focus-within:border-ring focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-ring hover:border-ring/50 dark:bg-input/30">
      <button
        type="button"
        tabIndex={-1}
        aria-label={`${label}: меньше`}
        disabled={value <= min}
        onClick={() => stepBy(-1)}
        className="flex h-full w-8 items-center justify-center rounded-l-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
      >
        <Minus size={16} />
      </button>
      <input
        aria-label={label}
        inputMode="numeric"
        className="h-full w-16 bg-transparent text-center text-sm tabular-nums outline-none"
        value={shown}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            stepBy(1);
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            stepBy(-1);
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`${label}: больше`}
        disabled={value >= max}
        onClick={() => stepBy(1)}
        className="flex h-full w-8 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Row label={label} hint={hint}>
      <ToggleSwitch label={label} checked={checked} onChange={onChange} />
    </Row>
  );
}
