import { useState } from 'react';

import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextInput } from '../../components/Field';
import { formatMode, parseMode } from './format';

export function NameDialog({
  open,
  title,
  initial = '',
  submit,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  initial?: string;
  submit: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  return (
    <Dialog open={open} title={title} onClose={onClose} width={420}>
      {open && (
        <NameForm initial={initial} submit={submit} onCancel={onClose} onSubmit={onSubmit} />
      )}
    </Dialog>
  );
}

function NameForm({
  initial,
  submit,
  onCancel,
  onSubmit,
}: {
  initial: string;
  submit: string;
  onCancel: () => void;
  onSubmit: (n: string) => void;
}) {
  const [name, setName] = useState(initial);
  const bad = !name.trim() || /[/\\\0]/.test(name) || name === '.' || name === '..';
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!bad) onSubmit(name.trim());
      }}
    >
      <Field
        label="Имя"
        error={name && bad ? 'Имя не может содержать / или \\ и не может быть . или ..' : null}
      >
        {(id) => (
          <TextInput
            id={id}
            value={name}
            maxLength={255}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Отмена</Button>
        <Button type="submit" variant="primary" disabled={bad}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

const WHO = ['Владелец', 'Группа', 'Остальные'];
const WHAT = ['чтение', 'запись', 'выполнение'];

export function ChmodDialog({
  open,
  name,
  mode,
  onClose,
  onSubmit,
}: {
  open: boolean;
  name: string;
  mode: number;
  onClose: () => void;
  onSubmit: (mode: number) => void;
}) {
  return (
    <Dialog open={open} title={`Права: ${name}`} onClose={onClose} width={420}>
      {open && <ChmodForm initial={mode} onCancel={onClose} onSubmit={onSubmit} />}
    </Dialog>
  );
}

function ChmodForm({
  initial,
  onCancel,
  onSubmit,
}: {
  initial: number;
  onCancel: () => void;
  onSubmit: (m: number) => void;
}) {
  const [text, setText] = useState(initial.toString(8).padStart(3, '0'));
  const mode = parseMode(text);
  const setBit = (bit: number, on: boolean) => {
    const m = mode ?? 0;
    setText((on ? m | bit : m & ~bit).toString(8).padStart(3, '0'));
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (mode !== null) onSubmit(mode);
      }}
    >
      <Field
        label="Восьмеричный режим или rwxr-xr-x"
        error={mode === null ? 'Например 755 или rwxr-xr-x' : null}
      >
        {(id) => (
          <TextInput
            id={id}
            className="font-mono"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        )}
      </Field>
      <table className="text-[13px]">
        <tbody>
          {WHO.map((who, wi) => (
            <tr key={who}>
              <td className="pr-3 text-muted">{who}</td>
              {WHAT.map((what, i) => {
                const bit = 1 << (8 - (wi * 3 + i));
                return (
                  <td key={what} className="pr-3">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        aria-label={`${who}: ${what}`}
                        checked={mode !== null && (mode & bit) !== 0}
                        onChange={(e) => setBit(bit, e.target.checked)}
                        className="accent-[var(--nx-accent)]"
                      />
                      {what}
                    </label>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="font-mono text-xs text-muted">{mode !== null ? formatMode(mode) : '—'}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Отмена</Button>
        <Button type="submit" variant="primary" disabled={mode === null}>
          Применить
        </Button>
      </div>
    </form>
  );
}
