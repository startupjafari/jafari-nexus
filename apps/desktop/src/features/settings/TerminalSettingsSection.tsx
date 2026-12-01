import { useEffect, useState } from 'react';
import type { ShellSpec, TerminalRenderer, TerminalSettings } from '@jafari-nexus/shared-types';

import { TextInput } from '../../components/Field';
import { ToggleSwitch } from '../../shared/ui/toggle-switch';
import { api } from '../../ipc/api';
import { softwareGl } from '../terminal/registry';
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
  useEffect(() => {
    api.shellsList().then(setShells, () => setShells([]));
  }, []);

  return (
    <Section title="Терминал">
      <Row label="Shell по умолчанию" hint="Для новых локальных терминалов">
        <Choice
          label="Shell по умолчанию"
          className="min-w-56"
          value={value.defaultShell}
          onChange={(defaultShell) => onChange({ defaultShell })}
          options={[
            { value: '', label: `Системный (${shells[0]?.name ?? '—'})` },
            ...shells.map((s) => ({ value: s.id, label: `${s.name} — ${s.program}` })),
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
          className="w-64"
          value={fontFamily}
          placeholder="JetBrains Mono, monospace"
          onChange={(e) => setFontFamily(e.target.value)}
          onBlur={() => fontFamily !== value.fontFamily && onChange({ fontFamily })}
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
      <Row
        label="Отрисовка"
        hint={`Авто: WebGL, если есть видеоускорение (сейчас: ${softwareGl() ? 'программный GL — DOM' : 'WebGL'})`}
      >
        <Choice<TerminalRenderer>
          label="Отрисовка"
          className="min-w-40"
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
  return (
    <TextInput
      aria-label={label}
      type="number"
      className="w-28 text-right"
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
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
